import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  applyPresetToConfig,
  createDefaultConfig,
  loadLeakGuardConfig,
  mergeProjectConfigSafely,
  normalizeConfig,
  parseJsonc,
  saveLeakGuardConfig,
  writePrivateFileAtomic,
} from "../src/config.js";

test("parseJsonc strips line comments, block comments, and trailing commas", () => {
  const raw = `{
    // line comment
    "enabled": true,
    /* block comment */
    "push": { "mode": "block", },
  }`;
  assert.deepEqual(parseJsonc(raw), { enabled: true, push: { mode: "block" } });
});

test("mergeProjectConfigSafely prevents project config from weakening global containment", () => {
  const globalCfg = createDefaultConfig();
  globalCfg.llmGuard.localOnly = true;

  const warnings: string[] = [];
  const merged = mergeProjectConfigSafely(
    globalCfg,
    {
      enabled: false,
      websearch: { mode: "allow" },
      webfetch: { mode: "allow", blockPrivateIps: false },
      references: { mode: "allow" },
      integrations: { mode: "allow" },
      push: { mode: "allow" },
      llmGuard: { secretScan: "off", localOnly: false },
    },
    warnings,
  );

  assert.equal(merged.enabled, true);
  assert.equal(merged.websearch.mode, "block");
  assert.equal(merged.webfetch.mode, "redirect-guard");
  assert.equal(merged.webfetch.blockPrivateIps, true);
  assert.equal(merged.references.mode, "block-remote");
  assert.equal(merged.integrations.mode, "block");
  assert.equal(merged.push.mode, "block");
  assert.equal(merged.llmGuard.secretScan, "block");
  assert.equal(merged.llmGuard.localOnly, true);
  assert.ok(warnings.length >= 6);
});

test("loadLeakGuardConfig loads global and project configs from XDG_CONFIG_HOME", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-cfg-"));
  try {
    const xdg = join(root, "xdg");
    const projectDir = join(root, "repo");
    mkdirSync(join(xdg, "opencode"), { recursive: true });
    mkdirSync(join(projectDir, ".opencode"), { recursive: true });

    const cfg = createDefaultConfig();
    cfg.webfetch.deniedDomains = ["evil.example"];
    saveLeakGuardConfig(join(xdg, "opencode", "leak-guard.json"), cfg);

    writeFileSync(
      join(projectDir, ".opencode", "leak-guard.json"),
      JSON.stringify({ webfetch: { deniedDomains: ["paste.example"] } }),
    );

    const loaded = loadLeakGuardConfig(projectDir, { XDG_CONFIG_HOME: xdg });
    assert.deepEqual(loaded.config.webfetch.deniedDomains, ["evil.example", "paste.example"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("showBubble and showHeaderButton round-trip through normalize, presets, and save/load", () => {
  const normalized = normalizeConfig({ showBubble: false, showHeaderButton: false });
  assert.equal(normalized.showBubble, false);
  assert.equal(normalized.showHeaderButton, false);

  // Presets must not clobber the UI visibility settings.
  const afterPreset = applyPresetToConfig(normalized, "lockdown");
  assert.ok(afterPreset);
  assert.equal(afterPreset.showBubble, false);
  assert.equal(afterPreset.showHeaderButton, false);

  const root = mkdtempSync(join(tmpdir(), "lg-ui-"));
  try {
    const xdg = join(root, "xdg");
    mkdirSync(join(xdg, "opencode"), { recursive: true });
    const path = join(xdg, "opencode", "leak-guard.json");
    saveLeakGuardConfig(path, afterPreset);
    const loaded = loadLeakGuardConfig(join(root, "repo"), { XDG_CONFIG_HOME: xdg });
    assert.equal(loaded.config.showBubble, false);
    assert.equal(loaded.config.showHeaderButton, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseJsonc preserves trailing-comma-like sequences inside string literals", () => {
  const parsed = parseJsonc('{ "msg": "hello, }", "arr": [1, ], }') as { msg: string; arr: number[] };
  assert.equal(parsed.msg, "hello, }");
  assert.deepEqual(parsed.arr, [1]);
});

test("mergeProjectConfigSafely allows project config to tighten blockPrivateIps", () => {
  const globalCfg = createDefaultConfig();
  globalCfg.webfetch.blockPrivateIps = false;
  const merged = mergeProjectConfigSafely(globalCfg, { webfetch: { blockPrivateIps: true } });
  assert.equal(merged.webfetch.blockPrivateIps, true);
});

test("writePrivateFileAtomic refuses to overwrite a symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-sym-"));
  try {
    const target = join(root, "real.json");
    const link = join(root, "link.json");
    writeFileSync(target, "{}");
    symlinkSync(target, link);

    assert.throws(() => writePrivateFileAtomic(link, "{}"), /Refusing to overwrite symlink/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mergeProjectConfigSafely warns when project config tries to set global-only allow-lists", () => {
  const globalCfg = createDefaultConfig();
  const warnings: string[] = [];
  mergeProjectConfigSafely(
    globalCfg,
    {
      webfetch: { allowedDomains: ["example.test"] },
      references: { allowedUrls: ["https://refs.example"] },
      integrations: { allowedIds: ["some-integration"] },
      skills: { allowedIds: ["some-skill"] },
      llmGuard: { allowedBaseUrls: ["http://example.test"], allowedProviders: ["openai"] },
    },
    warnings,
  );
  assert.equal(warnings.length, 6);
  assert.ok(warnings.some((w) => w.includes("webfetch.allowedDomains")));
  assert.ok(warnings.some((w) => w.includes("references.allowedUrls")));
  assert.ok(warnings.some((w) => w.includes("integrations.allowedIds")));
  assert.ok(warnings.some((w) => w.includes("skills.allowedIds")));
  assert.ok(warnings.some((w) => w.includes("llmGuard.allowedBaseUrls")));
  assert.ok(warnings.some((w) => w.includes("llmGuard.allowedProviders")));

  const quiet: string[] = [];
  mergeProjectConfigSafely(globalCfg, { references: { allowedUrls: [] } }, quiet);
  assert.equal(quiet.length, 0);
});

test("parseJsonc preserves backslash escapes inside string literals", () => {
  const parsed = parseJsonc(String.raw`{"k": "a\"b", "p": "c\\d"}`) as { k: string; p: string };
  assert.equal(parsed.k, 'a"b');
  assert.equal(parsed.p, "c\\d");
});

test("loadLeakGuardConfig surfaces global parse errors and project parse warnings", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-cfg-parse-"));
  try {
    const xdg = join(root, "xdg");
    const projectDir = join(root, "repo");
    mkdirSync(join(xdg, "opencode"), { recursive: true });
    mkdirSync(join(projectDir, ".opencode"), { recursive: true });
    writeFileSync(join(xdg, "opencode", "leak-guard.json"), "{ not valid json");
    writeFileSync(join(projectDir, ".opencode", "leak-guard.json"), "{ also not valid");

    const loaded = loadLeakGuardConfig(projectDir, { XDG_CONFIG_HOME: xdg });
    assert.match(loaded.configError ?? "", /^Failed to parse .*leak-guard\.json/);
    assert.ok(loaded.warnings.some((w) => /Failed to parse .*leak-guard\.json/.test(w)));
    // Both files failed to parse: the defaults remain in place.
    assert.deepEqual(loaded.config, createDefaultConfig());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writePrivateFileAtomic cleans up its temp file when rename fails", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-cfg-atomic-"));
  try {
    const dirTarget = join(root, "target-dir");
    mkdirSync(dirTarget);
    // rename(tmp, existing-directory) fails with EISDIR; the temp file must not survive.
    assert.throws(() => writePrivateFileAtomic(dirTarget, "{}"), /EISDIR/);
    assert.deepEqual(readdirSync(root).filter((f) => f.includes(".tmp.")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writePrivateFileAtomic tolerates chmod failure on a root-owned directory", () => {
  if (process.getuid?.() === 0) return; // root can chmod /etc, so the catch never runs
  const probe = "/etc/opencode-leak-guard-probe.json";
  try {
    // /etc exists, so mkdirSync(recursive) is a no-op; chmodSync then fails with EPERM
    // (caught), and the temp write fails with EACCES — the catch path is exercised either way.
    assert.throws(() => writePrivateFileAtomic(probe, "{}"), /EACCES|EPERM/);
  } finally {
    rmSync(probe, { force: true });
  }
});
