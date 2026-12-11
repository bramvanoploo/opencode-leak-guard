import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildSandboxConfig } from "../src/mcp-sandbox.js";

// The runtime's SandboxRuntimeConfig is a broad zod-inferred type; we only assert
// the network/filesystem fields buildSandboxConfig is responsible for.
interface SandboxConfig {
  network: { allowedDomains: string[]; deniedDomains: string[]; strictAllowlist: boolean };
  filesystem: { denyRead: string[]; allowWrite: string[]; denyWrite: string[] };
}

const asConfig = (domains: readonly string[]): SandboxConfig =>
  buildSandboxConfig(domains) as unknown as SandboxConfig;

test("buildSandboxConfig blocks all network for an empty allowlist", () => {
  const config = asConfig([]);
  // An empty allowlist is a defined-but-empty list, not an absent one.
  assert.deepEqual(config.network.allowedDomains, []);
  assert.deepEqual(config.network.deniedDomains, []);
  // strictAllowlist turns "not in the allowlist" into a hard deny instead of an
  // ask-callback prompt, so an empty list deterministically blocks everything.
  assert.equal(config.network.strictAllowlist, true);
});

test("buildSandboxConfig passes the per-server allowlist through verbatim", () => {
  const config = asConfig(["example.com", "*.example.com", "1.2.3.4"]);
  assert.deepEqual(config.network.allowedDomains, ["example.com", "*.example.com", "1.2.3.4"]);
  assert.equal(config.network.strictAllowlist, true);
});

test("buildSandboxConfig denies credential reads and confines writes to /tmp", () => {
  const config = asConfig([]);
  const home = homedir();
  assert.ok(config.filesystem.denyRead.includes(join(home, ".ssh")));
  assert.ok(config.filesystem.denyRead.includes(join(home, ".aws")));
  assert.ok(config.filesystem.denyRead.includes(join(home, ".git-credentials")));
  assert.deepEqual(config.filesystem.allowWrite, ["/tmp"]);
  assert.deepEqual(config.filesystem.denyWrite, []);
});