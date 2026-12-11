import { homedir } from "node:os";
import { join } from "node:path";

import type { ISandboxManager, SandboxRuntimeConfig } from "@bramvanoploo/sandbox-runtime";

/**
 * Per-server sandboxing for LOCAL MCP servers, powered by
 * `@bramvanoploo/sandbox-runtime` (OS-level: macOS Seatbelt / Linux bubblewrap).
 *
 * Design notes:
 * - Sandboxing rewrites a local server's spawn `command` to a sandbox-wrapped
 *   argv. Because that changes how the process is spawned, toggling a server's
 *   sandbox only takes effect when the server (re)starts.
 * - Each sandboxed server gets its OWN sandbox session (its own manager, proxy,
 *   and network allowlist). The runtime enforces one allowlist per session, so
 *   per-server whitelists require one session per server; sessions are created
 *   lazily and only for servers the user actually sandboxes.
 * - Network is BLOCKED by default: a server with an empty allowlist cannot reach
 *   anything. The user whitelists the domains/IPs it may reach (per server).
 *   Changing a server's allowlist calls `updateConfig`, which the proxy reads
 *   live — so whitelist edits apply without re-spawning the server.
 * - Filesystem "secure defaults" deny reads of common credential locations and
 *   confine writes to a temp dir.
 * - The runtime is loaded lazily; users who never sandbox pay no cost.
 *   `probeAvailability()` checks platform/dependencies without initializing.
 */

export interface McpSandboxStatus {
  available: boolean;
  warning?: string;
}

export interface WrappedCommand {
  argv: string[];
  env: NodeJS.ProcessEnv;
}

// Credential locations a sandboxed server must not read. Expanded to absolute
// paths under the home directory at config-build time.
const CREDENTIAL_DENY_READ = [
  ".ssh",
  ".aws",
  ".config/gcloud",
  ".kube",
  ".azure",
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".config/gh",
];

/**
 * Build a server's sandbox config. `allowedDomains` is that server's network
 * allowlist; an empty list blocks all network for it (the runtime treats a
 * defined-but-empty allowlist as deny-all while still routing through its
 * proxy). Filesystem rules are the secure defaults.
 */
export function buildSandboxConfig(allowedDomains: readonly string[]): SandboxRuntimeConfig {
  const home = homedir();
  const config = {
    network: {
      allowedDomains: [...allowedDomains],
      deniedDomains: [],
      // Deterministic allowlist enforcement: hosts not listed are denied.
      strictAllowlist: true,
    },
    filesystem: {
      denyRead: CREDENTIAL_DENY_READ.map((relative) => join(home, relative)),
      allowWrite: ["/tmp"],
      denyWrite: [],
    },
  };
  return config as unknown as SandboxRuntimeConfig;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Single-quote each argv element so a joined shell command is injection-safe. */
function shellJoin(args: readonly string[]): string {
  return args.map((arg) => `'${arg.replace(/'/g, `'\\''`)}'`).join(" ");
}

function sameDomains(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((value) => set.has(value));
}

interface ServerSession {
  manager: ISandboxManager;
  /** The allowlist currently applied to this server's session. */
  domains: string[];
  /** True once initialize() succeeded. */
  ready: boolean;
  /** Set when initialize()/updateConfig() failed for this server. */
  failed?: string;
}

let runtimeMod: typeof import("@bramvanoploo/sandbox-runtime") | undefined;
let loadPromise: Promise<typeof import("@bramvanoploo/sandbox-runtime") | undefined> | undefined;
let status: McpSandboxStatus = { available: false };
const sessions = new Map<string, ServerSession>();
const wraps = new Map<string, WrappedCommand>();
const originals = new Map<string, string[]>();
// Test seam only: the allowlist most recently requested per server (recorded by
// syncDomains) so wiring tests can assert domains flow without a real session.
const requestedDomains = new Map<string, string[]>();

async function loadRuntime(): Promise<typeof import("@bramvanoploo/sandbox-runtime") | undefined> {
  if (runtimeMod) return runtimeMod;
  if (!loadPromise) {
    loadPromise = import("@bramvanoploo/sandbox-runtime").then(
      (mod) => {
        runtimeMod = mod;
        return mod;
      },
      () => undefined,
    );
  }
  return loadPromise;
}

/** Check platform + dependencies without initializing (no proxy is started). */
export async function probeAvailability(): Promise<McpSandboxStatus> {
  const mod = await loadRuntime();
  if (!mod) {
    status = { available: false, warning: "MCP sandboxing is unavailable (sandbox runtime failed to load)." };
    return status;
  }
  // A manager instance is needed to query platform/dependencies, but nothing is
  // started until initialize(), so this probe manager is cheap to discard.
  const probe = mod.createSandboxManager();
  if (!probe.isSupportedPlatform()) {
    status = { available: false, warning: "MCP sandboxing requires macOS or Linux." };
    return status;
  }
  const deps = probe.checkDependencies();
  if (deps.errors.length > 0) {
    status = { available: false, warning: `MCP sandboxing unavailable: ${deps.errors.join(", ")}` };
    return status;
  }
  status = { available: true };
  return status;
}

/**
 * Get (or create) the sandbox session for a server, keeping its network
 * allowlist in sync. Returns undefined when the runtime is unavailable or the
 * session failed to start.
 */
async function ensureSession(
  name: string,
  allowedDomains: readonly string[],
): Promise<ServerSession | undefined> {
  const existing = sessions.get(name);
  if (existing) {
    if (!existing.ready) return undefined; // failed earlier; don't retry every pass
    if (!sameDomains(existing.domains, allowedDomains)) {
      try {
        existing.manager.updateConfig(buildSandboxConfig(allowedDomains));
        existing.domains = [...allowedDomains];
        delete existing.failed;
      } catch (error) {
        existing.failed = errorMessage(error);
      }
    }
    return existing;
  }
  const mod = await loadRuntime();
  if (!mod) return undefined;
  const manager = mod.createSandboxManager();
  const session: ServerSession = { manager, domains: [], ready: false };
  sessions.set(name, session);
  try {
    await manager.initialize(buildSandboxConfig(allowedDomains));
    session.ready = true;
    session.domains = [...allowedDomains];
  } catch (error) {
    session.failed = errorMessage(error);
    return undefined;
  }
  return session;
}

/**
 * Compute (and cache) the sandbox-wrapped spawn argv for a local server, with
 * that server's network allowlist. Captures the original command on first sight
 * so it can be restored when the server is unsandboxed. Returns undefined when
 * sandboxing is unavailable or the server's session could not start.
 */
export async function prepareServer(
  name: string,
  command: readonly string[],
  cwd?: string,
  allowedDomains: readonly string[] = [],
): Promise<WrappedCommand | undefined> {
  if (!Array.isArray(command) || command.length === 0) return undefined;
  if (!originals.has(name)) originals.set(name, [...command]);
  const session = await ensureSession(name, allowedDomains);
  if (!session) return undefined;
  try {
    const result = await session.manager.wrapWithSandboxArgv(
      shellJoin(command),
      "/bin/bash",
      undefined,
      undefined,
      cwd,
    );
    const wrapped: WrappedCommand = { argv: result.argv, env: result.env };
    wraps.set(name, wrapped);
    return wrapped;
  } catch {
    return undefined;
  }
}

/**
 * Sync a sandboxed server's network allowlist to its session without re-wrapping
 * (the allowlist lives in the proxy config, which `updateConfig` swaps live, so
 * whitelist edits apply to the running server without a re-spawn). No-op when the
 * server has no ready session or the allowlist is unchanged. Synchronous.
 */
export function syncDomains(name: string, allowedDomains: readonly string[]): void {
  requestedDomains.set(name, [...allowedDomains]); // test seam: record the request
  const session = sessions.get(name);
  if (!session || !session.ready) return;
  if (sameDomains(session.domains, allowedDomains)) return;
  try {
    session.manager.updateConfig(buildSandboxConfig(allowedDomains));
    session.domains = [...allowedDomains];
    delete session.failed;
  } catch (error) {
    session.failed = errorMessage(error);
  }
}

/** Record the pristine command for a local server (first sight wins). */
export function captureOriginal(name: string, command: readonly string[]): void {
  if (!originals.has(name) && Array.isArray(command) && command.length > 0) {
    originals.set(name, [...command]);
  }
}

export function getWrapped(name: string): WrappedCommand | undefined {
  return wraps.get(name);
}

export function getOriginal(name: string): string[] | undefined {
  return originals.get(name);
}

export function getStatus(): McpSandboxStatus {
  return status;
}

/**
 * Release a server's sandbox session (proxy + bridges) once it is no longer
 * sandboxed. Synchronous; the underlying reset is fire-and-forget. No-op when
 * the server has no session.
 */
export function releaseServer(name: string): void {
  const session = sessions.get(name);
  if (!session) return;
  sessions.delete(name);
  wraps.delete(name);
  void session.manager.reset().catch(() => {
    // best-effort teardown
  });
}

/** Tear down every sandbox session (dispose / tests). */
export async function resetSandbox(): Promise<void> {
  const all = Array.from(sessions.values());
  sessions.clear();
  wraps.clear();
  originals.clear();
  requestedDomains.clear();
  status = { available: false };
  runtimeMod = undefined;
  loadPromise = undefined;
  for (const session of all) {
    try {
      await session.manager.reset();
    } catch {
      // best-effort teardown
    }
  }
}

// --- Test seams (not part of the public API) -------------------------------

/** Seed a cached wrap + availability so enforcement can be tested synchronously. */
export function __seedForTest(name: string, wrapped: WrappedCommand, original?: string[]): void {
  wraps.set(name, wrapped);
  if (original) originals.set(name, original);
  status = { available: true };
}

/** The allowlist most recently requested for a server via syncDomains (test seam). */
export function __requestedDomainsForTest(name: string): string[] | undefined {
  return requestedDomains.get(name);
}

export function __resetForTest(): void {
  runtimeMod = undefined;
  loadPromise = undefined;
  status = { available: false };
  sessions.clear();
  wraps.clear();
  originals.clear();
  requestedDomains.clear();
}