import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  applyPresetToConfig,
  cloneConfig,
  createDefaultConfig,
  getLeakGuardProjectOverrideKeys,
  loadGlobalOnlyLeakGuardConfig,
  loadLeakGuardConfig,
  mergeProjectConfigSafely,
  normalizeConfig,
  parseJsonc,
  resetProjectLeakGuardOverrides,
  saveLeakGuardConfig,
  saveProjectLeakGuardOverrides,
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

test("saveProjectLeakGuardOverrides writes only effective, tightening overrides", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-save-"));
  try {
    const globalCfg = createDefaultConfig();
    const projectPath = join(root, ".opencode", "leak-guard.json");

    const next = cloneConfig(globalCfg);
    next.webfetch.deniedDomains = ["extra.example"];
    next.webfetch.maxRedirects = 2;
    next.llmGuard.customPatterns = ["ACME_[A-Z0-9]+"];

    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg), true);
    const written = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(written).sort(), ["llmGuard", "webfetch"]);
    assert.deepEqual(written.webfetch, { deniedDomains: ["extra.example"], maxRedirects: 2 });
    assert.deepEqual(written.llmGuard, { customPatterns: ["ACME_[A-Z0-9]+"] });

    // Re-saving identical overrides is a no-op: no rewrite, reports false.
    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides clamps weakening overrides and skips the write", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-clamp-"));
  try {
    const globalCfg = createDefaultConfig();
    const projectPath = join(root, "leak-guard.json");

    // Every change below would weaken global protection; the safe merge clamps
    // them all away, so nothing effective remains and no file may be created.
    const next = cloneConfig(globalCfg);
    next.enabled = false;
    next.preset = "audit-only";
    next.webfetch.mode = "allow";
    next.webfetch.maxRedirects = 100;
    next.webfetch.blockPrivateIps = false;
    next.webfetch.allowedDomains = ["paste.example"];
    next.llmGuard.secretScan = "off";

    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg), false);
    assert.equal(existsSync(projectPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides ignores global-only display and preset keys", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-display-"));
  try {
    const globalCfg = createDefaultConfig();
    const projectPath = join(root, "leak-guard.json");

    const next = cloneConfig(globalCfg);
    next.showBubble = false;
    next.showHeaderButton = false;
    next.preset = "audit-only";
    next.loadProjectConfig = false;
    next.enabled = false;

    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg), false);
    assert.equal(existsSync(projectPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resetProjectLeakGuardOverrides clears the whole project file", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-reset-"));
  try {
    const file = join(root, "leak-guard.json");
    writeFileSync(
      file,
      JSON.stringify({
        webfetch: { deniedDomains: ["a.example"], maxRedirects: 2 },
        llmGuard: { customPatterns: ["X"] },
      }),
    );

    resetProjectLeakGuardOverrides(file);
    assert.equal(readFileSync(file, "utf8"), "{}\n");

    const missing = join(root, "missing.json");
    resetProjectLeakGuardOverrides(missing);
    assert.equal(existsSync(missing), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("getLeakGuardProjectOverrideKeys lists only effective project overrides", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-keys-"));
  try {
    const file = join(root, "leak-guard.json");
    writeFileSync(
      file,
      JSON.stringify({
        preset: "lockdown",
        enabled: true,
        showBubble: false,
        webfetch: { deniedDomains: ["a.example"], allowedDomains: ["b.example"] },
        llmGuard: { customPatterns: ["X"], allowedProviders: ["p"] },
      }),
    );
    const globalCfg = createDefaultConfig();
    assert.deepEqual(getLeakGuardProjectOverrideKeys(file, globalCfg), [
      "webfetch.deniedDomains",
      "llmGuard.customPatterns",
    ]);
    // A project value identical to the global one takes effect but is not an
    // override: the delta against global is empty.
    const sameAsGlobal = cloneConfig(globalCfg);
    sameAsGlobal.webfetch.deniedDomains = ["a.example"];
    writeFileSync(file, JSON.stringify({ webfetch: { deniedDomains: ["a.example"] } }));
    assert.deepEqual(getLeakGuardProjectOverrideKeys(file, sameAsGlobal), []);
    assert.deepEqual(getLeakGuardProjectOverrideKeys(join(root, "missing.json"), globalCfg), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides surfaces dropped weakening values", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-warn-"));
  try {
    const globalCfg = createDefaultConfig();
    const projectPath = join(root, "leak-guard.json");

    const next = cloneConfig(globalCfg);
    next.webfetch.mode = "allow"; // weakens the global redirect-guard
    next.webfetch.allowedDomains = ["paste.example"]; // global-only: stripped, no false warning
    const warnings: string[] = [];
    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg, warnings), false);
    assert.deepEqual(warnings, ["Project leak-guard.json cannot weaken global webfetch.mode."]);
    assert.equal(existsSync(projectPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides warns when a project draft removes global union entries", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-union-"));
  try {
    const globalCfg = createDefaultConfig();
    globalCfg.websearch.blockedTools = ["websearch", "codesearch"];
    const projectPath = join(root, "leak-guard.json");

    // Adding to a union array is a normal override: no warning, only the added
    // entry is written.
    const adding = cloneConfig(globalCfg);
    adding.websearch.blockedTools = ["websearch", "codesearch", "extra"];
    const addWarnings: string[] = [];
    assert.equal(saveProjectLeakGuardOverrides(projectPath, adding, globalCfg, addWarnings), true);
    assert.deepEqual(addWarnings, []);
    const added = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, Record<string, unknown>>;
    assert.deepEqual(added.websearch, { blockedTools: ["extra"] });

    // A draft that drops a global union entry cannot remove it: the safe merge
    // re-adds it, and Leak Guard warns instead of silently discarding the edit.
    const riding = cloneConfig(globalCfg);
    riding.websearch.blockedTools = ["codesearch"]; // "websearch" dropped
    riding.webfetch.maxRedirects = 2; // a genuine tightening that rides along
    const rideWarnings: string[] = [];
    assert.equal(saveProjectLeakGuardOverrides(projectPath, riding, globalCfg, rideWarnings), true);
    assert.deepEqual(rideWarnings, ["Project config cannot remove global entries from websearch.blockedTools."]);
    const written = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, Record<string, unknown>>;
    assert.deepEqual(written.webfetch, { maxRedirects: 2 });
    assert.equal(written.websearch, undefined); // the dropped entry is never written
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("loadGlobalOnlyLeakGuardConfig ignores the project file", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-global-"));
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

    const env = { XDG_CONFIG_HOME: xdg };
    assert.deepEqual(
      loadGlobalOnlyLeakGuardConfig(projectDir, env).webfetch.deniedDomains,
      ["evil.example"],
    );
    assert.deepEqual(
      loadLeakGuardConfig(projectDir, env).config.webfetch.deniedDomains,
      ["evil.example", "paste.example"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
