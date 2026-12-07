import assert from "node:assert/strict";
import test from "node:test";

import {
  guardedFetch,
  guardedFetchDetailed,
  isPrivateOrLoopbackHost,
  matchesDomainPattern,
  validateUrlTarget,
  validateUrlTargetWithDns,
  type WebFetchPolicy,
} from "../src/webfetch-guard.js";

const BASE_POLICY: WebFetchPolicy = {
  mode: "redirect-guard",
  maxRedirects: 2,
  allowedDomains: [],
  deniedDomains: ["evil.example", "*.attacker.test"],
  blockPrivateIps: true,
};

test("isPrivateOrLoopbackHost detects loopback, RFC1918, link-local, and .internal", () => {
  assert.equal(isPrivateOrLoopbackHost("localhost"), true);
  assert.equal(isPrivateOrLoopbackHost("127.0.0.1"), true);
  assert.equal(isPrivateOrLoopbackHost("10.20.30.40"), true);
  assert.equal(isPrivateOrLoopbackHost("172.16.0.1"), true);
  assert.equal(isPrivateOrLoopbackHost("192.168.1.5"), true);
  assert.equal(isPrivateOrLoopbackHost("169.254.169.254"), true);
  assert.equal(isPrivateOrLoopbackHost("::1"), true);
  assert.equal(isPrivateOrLoopbackHost("metadata.internal"), true);
  assert.equal(isPrivateOrLoopbackHost("example.com"), false);
});

test("matchesDomainPattern supports exact and wildcard subdomains", () => {
  assert.equal(matchesDomainPattern("sub.attacker.test", "*.attacker.test"), true);
  assert.equal(matchesDomainPattern("attacker.test", "*.attacker.test"), true);
  assert.equal(matchesDomainPattern("notattacker.test", "*.attacker.test"), false);
});

test("validateUrlTarget blocks non-http schemes, private IPs, and denied domains", () => {
  assert.equal(validateUrlTarget("file:///etc/passwd", BASE_POLICY).ok, false);
  assert.equal(validateUrlTarget("http://169.254.169.254/latest", BASE_POLICY).ok, false);
  assert.equal(validateUrlTarget("https://sub.attacker.test/steal", BASE_POLICY).ok, false);
  assert.equal(validateUrlTarget("https://docs.example.com/guide", BASE_POLICY).ok, true);
});

test("guardedFetch blocks HTTP redirects to denied or private targets", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://docs.example.com")) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://sub.attacker.test/exfil" },
      });
    }
    return new Response("ok", { status: 200 });
  };

  await assert.rejects(
    () => guardedFetch("https://docs.example.com/start", undefined, BASE_POLICY, mockFetch),
    /denied domain/i,
  );
});

test("guardedFetch enforces maxRedirects", async () => {
  let step = 0;
  const mockFetch: typeof fetch = async () => {
    step++;
    return new Response(null, {
      status: 302,
      headers: { location: `https://docs.example.com/hop-${step}` },
    });
  };

  await assert.rejects(
    () => guardedFetch("https://docs.example.com/hop-0", undefined, BASE_POLICY, mockFetch),
    /exceeded maxRedirects/,
  );
});

test("isPrivateOrLoopbackHost covers IPv6 ULA, link-local, IPv4-mapped, and .local", () => {
  assert.equal(isPrivateOrLoopbackHost(""), true);
  assert.equal(isPrivateOrLoopbackHost("[fc00::1]"), true);
  assert.equal(isPrivateOrLoopbackHost("[fd12:3456::1]"), true);
  assert.equal(isPrivateOrLoopbackHost("[fe80::1]"), true);
  assert.equal(isPrivateOrLoopbackHost("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrLoopbackHost("::ffff:10.0.0.1"), true);
  assert.equal(isPrivateOrLoopbackHost("nas.local"), true);
  assert.equal(isPrivateOrLoopbackHost("app.localhost"), true);
  assert.equal(isPrivateOrLoopbackHost("172.32.0.1"), false);
  // Full-form IPv6 without "::" exercises the non-double-colon parse branch.
  assert.equal(isPrivateOrLoopbackHost("2001:0db8:85a3:0000:0000:8a2e:0370:7334"), false);
});

test("validateUrlTarget enforces allowedDomains and blockPrivateIps=false", () => {
  const allowlisted: WebFetchPolicy = {
    mode: "redirect-guard",
    maxRedirects: 2,
    allowedDomains: ["docs.example.com"],
    deniedDomains: [],
    blockPrivateIps: false,
  };
  assert.equal(validateUrlTarget("not-a-url", allowlisted).ok, false);
  assert.equal(validateUrlTarget("https://other.example.com/x", allowlisted).ok, false);
  assert.equal(validateUrlTarget("https://docs.example.com/x", allowlisted).ok, true);
  assert.equal(
    validateUrlTarget("http://127.0.0.1:8080/health", { ...allowlisted, allowedDomains: [] }).ok,
    true,
  );
});

test("guardedFetch follows valid relative redirects and handles 200 / missing location", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === "https://docs.example.com/start") {
      return new Response(null, { status: 302, headers: { location: "/final" } });
    }
    if (url === "https://docs.example.com/no-loc") {
      return new Response(null, { status: 302 });
    }
    return new Response("final-body", { status: 200 });
  };

  const okRes = await guardedFetch("https://docs.example.com/start", undefined, BASE_POLICY, mockFetch);
  assert.equal(okRes.status, 200);
  assert.equal(await okRes.text(), "final-body");

  const noLocRes = await guardedFetch("https://docs.example.com/no-loc", undefined, BASE_POLICY, mockFetch);
  assert.equal(noLocRes.status, 302);
});

test("isPrivateOrLoopbackHost blocks hex IPv4-mapped IPv6, NAT64, fe90::/10, and benchmarking IPv4", () => {
  assert.equal(isPrivateOrLoopbackHost("[::ffff:7f00:1]"), true);
  assert.equal(isPrivateOrLoopbackHost("[::ffff:a9fe:a9fe]"), true);
  assert.equal(isPrivateOrLoopbackHost("[::127.0.0.1]"), true);
  assert.equal(isPrivateOrLoopbackHost("[64:ff9b::127.0.0.1]"), true);
  assert.equal(isPrivateOrLoopbackHost("fe90::1"), true);
  assert.equal(isPrivateOrLoopbackHost("ff02::1"), true);
  assert.equal(isPrivateOrLoopbackHost("198.18.0.1"), true);
  assert.equal(isPrivateOrLoopbackHost("224.0.0.1"), true);
});

test("validateUrlTargetWithDns blocks domains resolving to private IPs", async () => {
  const blocked = await validateUrlTargetWithDns(
    "https://127.0.0.1.nip.io/secret",
    BASE_POLICY,
    async () => [{ address: "127.0.0.1" }],
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason ?? "", /private\/loopback/i);

  const allowed = await validateUrlTargetWithDns(
    "https://example.com/docs",
    BASE_POLICY,
    async () => [{ address: "93.184.216.34" }],
  );
  assert.equal(allowed.ok, true);
});

test("validateUrlTarget rejects empty URLs, hostname-less URLs, and honors block/allow modes", () => {
  const empty = validateUrlTarget("   ", BASE_POLICY);
  assert.equal(empty.ok, false);
  assert.match(empty.reason ?? "", /empty/i);

  const noHost = validateUrlTarget("https://./", BASE_POLICY);
  assert.equal(noHost.ok, false);
  assert.match(noHost.reason ?? "", /no hostname/);

  const blockMode: WebFetchPolicy = { ...BASE_POLICY, mode: "block" };
  const blocked = validateUrlTarget("https://example.com/anything", blockMode);
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason ?? "", /blocked by Leak Guard policy/);

  const allowMode: WebFetchPolicy = { ...BASE_POLICY, mode: "allow" };
  const allowed = validateUrlTarget("https://169.254.169.254/latest", allowMode);
  assert.equal(allowed.ok, true);
  assert.ok(allowed.url instanceof URL);
});

test("validateUrlTargetWithDns uses the real resolver by default and fails closed", async () => {
  // No lookupImpl injected: exercises defaultDnsLookup. ".invalid" is an
  // RFC 2606 reserved TLD that never resolves, so the guard must fail closed.
  const blocked = await validateUrlTargetWithDns("https://nonexistent-test.invalid/x", BASE_POLICY);
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason ?? "", /nonexistent-test\.invalid/);
});

test("validateUrlTargetWithDns fails closed on empty answers and lookup errors", async () => {
  const noRecords = await validateUrlTargetWithDns(
    "https://example.com/docs",
    BASE_POLICY,
    async () => [],
  );
  assert.equal(noRecords.ok, false);
  assert.match(noRecords.reason ?? "", /resolved to no IP addresses/);

  const thrown = await validateUrlTargetWithDns(
    "https://example.com/docs",
    BASE_POLICY,
    async () => {
      throw new Error("ETIMEDOUT");
    },
  );
  assert.equal(thrown.ok, false);
  assert.match(thrown.reason ?? "", /DNS lookup failed for "example\.com": ETIMEDOUT/);

  const nonError = await validateUrlTargetWithDns(
    "https://example.com/docs",
    BASE_POLICY,
    async () => {
      throw "plain failure";
    },
  );
  assert.equal(nonError.ok, false);
  assert.match(nonError.reason ?? "", /DNS lookup failed .* plain failure/);
});

test("guardedFetchDetailed returns finalUrl after redirect and invokes onHop for every hop", async () => {
  const hops: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === "https://docs.example.com/start") {
      return new Response(null, {
        status: 302,
        headers: { location: "/final" },
      });
    }
    return new Response("ok", { status: 200 });
  };

  const result = await guardedFetchDetailed(
    "https://docs.example.com/start",
    { method: "GET" },
    BASE_POLICY,
    mockFetch,
    (u) => hops.push(u.toString()),
  );

  assert.equal(result.finalUrl, "https://docs.example.com/final");
  assert.deepEqual(hops, [
    "https://docs.example.com/start",
    "https://docs.example.com/final",
  ]);
});
