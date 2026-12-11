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
 * - The sandbox runtime is loaded lazily and initialized only once a server is
 *   actually sandboxed, so users who never sandbox pay no cost (no proxy, no
 *   bubblewrap). `probeAvailability()` checks platform/dependencies without
 *   initializing, so the GUI can report availability cheaply.
 * - "Secure defaults" = filesystem isolation only: deny reads of common
 *   credential locations and confine writes to a temp dir. Network is left
 *   unrestricted so sandboxed servers keep their outbound access; per-server
 *   network allowlists are not part of the defaults.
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

/** Build the secure-default sandbox config. Network is intentionally left
 *  unrestricted (no allowedDomains/deniedDomains). `initialize()` does not
 *  validate against the schema, so the partial network object is safe. */
export function buildSecureDefaultConfig(): SandboxRuntimeConfig {
  const home = homedir();
  const config = {
    // No allowedDomains/deniedDomains => network left unrestricted. The schema
    // types require those keys, but initialize() does not validate, so the
    // intentionally-partial object is safe at runtime (hence the double cast).
    network: {},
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

let manager: ISandboxManager | undefined;
let loadPromise: Promise<ISandboxManager | undefined> | undefined;
let initPromise: Promise<void> | undefined;
let initialized = false;
let status: McpSandboxStatus = { available: false };
const wraps = new Map<string, WrappedCommand>();
const originals = new Map<string, string[]>();

async function loadManager(): Promise<ISandboxManager | undefined> {
  if (manager) return manager;
  if (!loadPromise) {
    loadPromise = import("@bramvanoploo/sandbox-runtime").then(
      (mod) => mod.createSandboxManager(),
      () => undefined,
    );
  }
  manager = await loadPromise;
  return manager;
}

/** Check platform + dependencies without initializing (no proxy is started). */
export async function probeAvailability(): Promise<McpSandboxStatus> {
  const m = await loadManager();
  if (!m) {
    status = { available: false, warning: "MCP sandboxing is unavailable (sandbox runtime failed to load)." };
    return status;
  }
  if (!m.isSupportedPlatform()) {
    status = { available: false, warning: "MCP sandboxing requires macOS or Linux." };
    return status;
  }
  const deps = m.checkDependencies();
  if (deps.errors.length > 0) {
    status = { available: false, warning: `MCP sandboxing unavailable: ${deps.errors.join(", ")}` };
    return status;
  }
  status = { available: true };
  return status;
}

async function ensureInitialized(): Promise<boolean> {
  const m = await loadManager();
  if (!m) return false;
  if (initialized) return true;
  if (!initPromise) {
    initPromise = m
      .initialize(buildSecureDefaultConfig())
      .then(() => {
        initialized = true;
        status = { available: true };
      })
      .catch((error: unknown) => {
        status = { available: false, warning: `MCP sandbox failed to start: ${errorMessage(error)}` };
      });
  }
  await initPromise;
  return initialized;
}

/**
 * Compute (and cache) the sandbox-wrapped spawn argv for a local server.
 * Captures the original command on first sight so it can be restored when the
 * server is unsandboxed. Returns undefined when sandboxing is unavailable.
 */
export async function prepareServer(
  name: string,
  command: readonly string[],
  cwd?: string,
): Promise<WrappedCommand | undefined> {
  if (!Array.isArray(command) || command.length === 0) return undefined;
  if (!originals.has(name)) originals.set(name, [...command]);
  if (!(await ensureInitialized())) return undefined;
  const m = manager;
  if (!m) return undefined;
  try {
    const result = await m.wrapWithSandboxArgv(shellJoin(command), "/bin/bash", undefined, undefined, cwd);
    const wrapped: WrappedCommand = { argv: result.argv, env: result.env };
    wraps.set(name, wrapped);
    return wrapped;
  } catch {
    return undefined;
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

/** Tear down the sandbox session (dispose / tests). */
export async function resetSandbox(): Promise<void> {
  const m = manager;
  manager = undefined;
  loadPromise = undefined;
  initPromise = undefined;
  initialized = false;
  status = { available: false };
  wraps.clear();
  originals.clear();
  if (m) {
    try {
      await m.reset();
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
  initialized = true;
  status = { available: true };
}

export function __resetForTest(): void {
  manager = undefined;
  loadPromise = undefined;
  initPromise = undefined;
  initialized = false;
  status = { available: false };
  wraps.clear();
  originals.clear();
}