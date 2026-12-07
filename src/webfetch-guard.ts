import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface WebFetchPolicy {
  mode: "redirect-guard" | "block" | "allow";
  maxRedirects: number;
  allowedDomains: readonly string[];
  deniedDomains: readonly string[];
  blockPrivateIps: boolean;
}

export interface UrlValidationResult {
  ok: boolean;
  url?: URL;
  reason?: string;
}

export type DnsLookupFn = (hostname: string) => Promise<ReadonlyArray<{ address: string }>>;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function normalizeHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
}

function isPrivateOrLoopbackIpv4Parts(parts: readonly number[]): boolean {
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast (224.0.0.0/4) & reserved (240.0.0.0/4)
  return false;
}

function parseIpv6Hextets(rawHost: string): number[] | null {
  const host = rawHost.split("%")[0] ?? rawHost;
  const doubleColonParts = host.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = tok.split(".").map(Number);
        if (v4.length !== 4 || v4.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        const val = Number.parseInt(tok, 16);
        if (Number.isNaN(val) || val < 0 || val > 0xffff) return null;
        out.push(val);
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    return isPrivateOrLoopbackIpv4Parts(host.split(".").map(Number));
  }

  if (ipVersion === 6) {
    const g = parseIpv6Hextets(host);
    if (!g) return true;

    const firstSixZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    // :: and ::1
    if (firstSixZero && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
    // IPv4-compatible ::/96
    if (firstSixZero) {
      return isPrivateOrLoopbackIpv4Parts([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
    }
    // IPv4-mapped ::ffff:0:0/96 (handles both ::ffff:127.0.0.1 and ::ffff:7f00:1)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      return isPrivateOrLoopbackIpv4Parts([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
    }
    // NAT64 64:ff9b::/96
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isPrivateOrLoopbackIpv4Parts([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
    }
    // ULA fc00::/7, link-local fe80::/10, multicast ff00::/8
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    if ((g[0] & 0xff00) === 0xff00) return true;
    return false;
  }

  return false;
}

export function matchesDomainPattern(hostname: string, pattern: string): boolean {
  const host = normalizeHost(hostname);
  const pat = normalizeHost(pattern);
  if (!pat) return false;
  if (pat === "*") return true;
  if (pat.startsWith("*.")) {
    const suffix = pat.slice(2);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  return host === pat;
}

export function validateUrlTarget(rawUrl: string, policy: WebFetchPolicy): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "webfetch URL is empty." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: `webfetch URL "${trimmed}" could not be parsed.` };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: `webfetch URL scheme "${parsed.protocol}" is blocked (only http and https are allowed).`,
    };
  }

  const host = normalizeHost(parsed.hostname);
  if (!host) {
    return { ok: false, reason: `webfetch URL "${trimmed}" has no hostname.` };
  }

  if (policy.mode === "block") {
    return { ok: false, reason: "webfetch is blocked by Leak Guard policy." };
  }

  if (policy.mode === "allow") {
    return { ok: true, url: parsed };
  }

  if (policy.blockPrivateIps && isPrivateOrLoopbackHost(host)) {
    return {
      ok: false,
      reason: `webfetch target "${host}" is a private/loopback address and is blocked by Leak Guard.`,
    };
  }

  if (policy.deniedDomains.some((pat) => matchesDomainPattern(host, pat))) {
    return {
      ok: false,
      reason: `webfetch target "${host}" matches a denied domain rule.`,
    };
  }

  if (
    policy.allowedDomains.length > 0 &&
    !policy.allowedDomains.some((pat) => matchesDomainPattern(host, pat))
  ) {
    return {
      ok: false,
      reason: `webfetch target "${host}" is not in allowedDomains.`,
    };
  }

  return { ok: true, url: parsed };
}

const defaultDnsLookup: DnsLookupFn = (hostname) => dnsLookup(hostname, { all: true });

export async function validateUrlTargetWithDns(
  rawUrl: string,
  policy: WebFetchPolicy,
  lookupImpl: DnsLookupFn = defaultDnsLookup,
): Promise<UrlValidationResult> {
  const check = validateUrlTarget(rawUrl, policy);
  if (!check.ok || !check.url) return check;
  if (policy.mode !== "redirect-guard" || !policy.blockPrivateIps) return check;

  const host = normalizeHost(check.url.hostname);
  if (isIP(host) !== 0) return check;

  try {
    const records = await lookupImpl(host);
    if (records.length === 0) {
      return { ok: false, reason: `webfetch target "${host}" resolved to no IP addresses.` };
    }
    for (const rec of records) {
      if (isPrivateOrLoopbackHost(rec.address)) {
        return {
          ok: false,
          reason: `webfetch target "${host}" resolved to private/loopback IP (${rec.address}) and is blocked by Leak Guard.`,
        };
      }
    }
  } catch (error) {
    return {
      ok: false,
      reason: `webfetch DNS lookup failed for "${host}": ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return check;
}

export interface GuardedFetchResult {
  response: Response;
  finalUrl: string;
}

export async function guardedFetchDetailed(
  rawUrl: string,
  init: RequestInit | undefined,
  policy: WebFetchPolicy,
  fetchImpl: typeof fetch = fetch,
  onHop?: (url: URL) => void,
  lookupImpl?: DnsLookupFn,
): Promise<GuardedFetchResult> {
  let currentUrl = rawUrl;
  let hops = 0;
  const effectiveLookup = lookupImpl ?? (fetchImpl === fetch ? defaultDnsLookup : undefined);

  while (true) {
    const check = effectiveLookup
      ? await validateUrlTargetWithDns(currentUrl, policy, effectiveLookup)
      : validateUrlTarget(currentUrl, policy);
    if (!check.ok || !check.url) {
      throw new Error(`Leak Guard: ${check.reason ?? "webfetch URL blocked."}`);
    }
    onHop?.(check.url);

    const response = await fetchImpl(check.url.toString(), {
      ...init,
      redirect: "manual",
    });

    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: check.url.toString() };
    }

    const location = response.headers.get("location");
    try {
      await response.body?.cancel();
    } catch {
      // Ignore stream cancel errors on redirect responses.
    }
    if (!location) {
      return { response, finalUrl: check.url.toString() };
    }

    hops++;
    if (hops > policy.maxRedirects) {
      throw new Error(
        `Leak Guard: webfetch exceeded maxRedirects (${policy.maxRedirects}) while redirecting to "${location}".`,
      );
    }

    currentUrl = new URL(location, check.url).toString();
  }
}

export async function guardedFetch(
  rawUrl: string,
  init: RequestInit | undefined,
  policy: WebFetchPolicy,
  fetchImpl: typeof fetch = fetch,
  lookupImpl?: DnsLookupFn,
): Promise<Response> {
  const { response } = await guardedFetchDetailed(
    rawUrl,
    init,
    policy,
    fetchImpl,
    undefined,
    lookupImpl,
  );
  return response;
}
