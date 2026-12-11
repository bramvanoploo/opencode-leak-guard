import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  applyPresetToConfig,
  cloneConfig,
  countPresetDeviations,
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

test("countPresetDeviations counts options changed from the named preset", () => {
  // A default config matches the balanced preset exactly.
  assert.equal(countPresetDeviations(createDefaultConfig()), 0);

  // Changing one scalar option counts once.
  const oneChange = cloneConfig(createDefaultConfig());
  oneChange.websearch.mode = "allow";
  assert.equal(countPresetDeviations(oneChange), 1);

  // The enable toggle is not a preset deviation — only policy settings count.
  const disabled = cloneConfig(createDefaultConfig());
  disabled.enabled = false;
  assert.equal(countPresetDeviations(disabled), 0);

  // A changed array counts once, not once per element.
  const arrayChange = cloneConfig(createDefaultConfig());
  arrayChange.webfetch.deniedDomains = ["example.com"];
  assert.equal(countPresetDeviations(arrayChange), 1);

  // Several changes add up.
  const many = cloneConfig(createDefaultConfig());
  many.websearch.mode = "allow";
  many.webfetch.mode = "allow";
  many.llmGuard.secretScan = "off";
  assert.equal(countPresetDeviations(many), 3);
});

test("mcp.sandboxedIds round-trips through normalize, clone, project override, and deviation count", () => {
  // Default: no servers sandboxed (sandboxing is opt-in).
  assert.deepEqual(createDefaultConfig().mcp.sandboxedIds, []);

  // normalizeConfig keeps a provided list and defaults a missing one.
  assert.deepEqual(normalizeConfig({ mcp: { sandboxedIds: ["exa"] } }).mcp.sandboxedIds, ["exa"]);
  assert.deepEqual(normalizeConfig({}).mcp.sandboxedIds, []);

  // cloneConfig preserves it.
  const cloned = cloneConfig(createDefaultConfig());
  cloned.mcp.sandboxedIds = ["exa", "github"];
  assert.deepEqual(cloneConfig(cloned).mcp.sandboxedIds, ["exa", "github"]);

  // A project override replaces the global sandbox list (field-by-field).
  const globalCfg = createDefaultConfig();
  globalCfg.mcp.sandboxedIds = ["exa"];
  const merged = mergeProjectConfigSafely(globalCfg, { mcp: { sandboxedIds: ["context7"] } });
  assert.deepEqual(merged.mcp.sandboxedIds, ["context7"]);

  // Changing the sandbox list counts as one preset deviation.
  const deviated = cloneConfig(createDefaultConfig());
  deviated.mcp.sandboxedIds = ["exa"];
  assert.equal(countPresetDeviations(deviated), 1);
});

test("mcp.sandboxAllowedDomains round-trips through normalize, clone, project override, and deviation count", () => {
  // Default: no per-server allowlists (sandboxed servers block all network).
  assert.deepEqual(createDefaultConfig().mcp.sandboxAllowedDomains, {});

  // normalizeConfig keeps a provided map, trims keys, drops empty ids, and
  // cleans each domain list; a missing one defaults to {}.
  assert.deepEqual(
    normalizeConfig({ mcp: { sandboxAllowedDomains: { " exa ": ["Example.com", "", "  "] } } }).mcp
      .sandboxAllowedDomains,
    { exa: ["Example.com"] },
  );
  assert.deepEqual(normalizeConfig({}).mcp.sandboxAllowedDomains, {});

  // cloneConfig deep-copies each per-server list.
  const cloned = cloneConfig(createDefaultConfig());
  cloned.mcp.sandboxAllowedDomains = { exa: ["example.com", "*.example.com"] };
  assert.deepEqual(cloneConfig(cloned).mcp.sandboxAllowedDomains, { exa: ["example.com", "*.example.com"] });

  // A project override replaces the global allowlist map wholesale.
  const globalCfg = createDefaultConfig();
  globalCfg.mcp.sandboxAllowedDomains = { exa: ["example.com"] };
  const merged = mergeProjectConfigSafely(globalCfg, {
    mcp: { sandboxAllowedDomains: { context7: ["context7.com"] } },
  });
  assert.deepEqual(merged.mcp.sandboxAllowedDomains, { context7: ["context7.com"] });

  // Adding any per-server allowlist counts as one preset deviation (empty baseline).
  const deviated = cloneConfig(createDefaultConfig());
  deviated.mcp.sandboxAllowedDomains = { exa: ["example.com"] };
  assert.equal(countPresetDeviations(deviated), 1);

  // An empty allowlist map is NOT a deviation.
  const empty = cloneConfig(createDefaultConfig());
  empty.mcp.sandboxAllowedDomains = {};
  assert.equal(countPresetDeviations(empty), 0);
});

test("parseJsonc strips line comments, block comments, and trailing commas", () => {
  const raw = `{
    // line comment
    "enabled": true,
    /* block comment */
    "push": { "mode": "block", },
  }`;
  assert.deepEqual(parseJsonc(raw), { enabled: true, push: { mode: "block" } });
});

test("mergeProjectConfigSafely lets project config override global containment", () => {
  const globalCfg = createDefaultConfig();
  globalCfg.llmGuard.localOnly = true;

  const merged = mergeProjectConfigSafely(globalCfg, {
    enabled: false,
    websearch: { mode: "allow" },
    webfetch: { mode: "allow", blockPrivateIps: false },
    references: { mode: "allow" },
    integrations: { disabledIds: ["proj-off"] },
    mcp: { disabledIds: ["proj-mcp"] },
    push: { mode: "allow" },
    llmGuard: { secretScan: "off", localOnly: false },
  });

  // Full override: every option the project sets wins over the global value.
  assert.equal(merged.enabled, false);
  assert.equal(merged.websearch.mode, "allow");
  assert.equal(merged.webfetch.mode, "allow");
  assert.equal(merged.webfetch.blockPrivateIps, false);
  assert.equal(merged.references.mode, "allow");
  assert.deepEqual(merged.integrations.disabledIds, ["proj-off"]);
  assert.deepEqual(merged.mcp.disabledIds, ["proj-mcp"]);
  assert.equal(merged.push.mode, "allow");
  assert.equal(merged.llmGuard.secretScan, "off");
  assert.equal(merged.llmGuard.localOnly, false);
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
    // The project's deny-list replaces the global one (full override).
    assert.deepEqual(loaded.config.webfetch.deniedDomains, ["paste.example"]);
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

test("mergeProjectConfigSafely lets project config override blockPrivateIps", () => {
  const globalCfg = createDefaultConfig();
  globalCfg.webfetch.blockPrivateIps = true;
  const merged = mergeProjectConfigSafely(globalCfg, { webfetch: { blockPrivateIps: false } });
  assert.equal(merged.webfetch.blockPrivateIps, false);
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

test("mergeProjectConfigSafely lets project config set allow-lists without warnings", () => {
  const globalCfg = createDefaultConfig();
  const warnings: string[] = [];
  const merged = mergeProjectConfigSafely(
    globalCfg,
    {
      webfetch: { allowedDomains: ["example.test"] },
      references: { allowedUrls: ["https://refs.example"] },
      integrations: { disabledIds: ["some-integration"] },
      skills: { allowedIds: ["some-skill"] },
      llmGuard: { allowedBaseUrls: ["http://example.test"], allowedProviders: ["openai"] },
    },
    warnings,
  );
  assert.deepEqual(warnings, []);
  assert.deepEqual(merged.webfetch.allowedDomains, ["example.test"]);
  assert.deepEqual(merged.references.allowedUrls, ["https://refs.example"]);
  assert.deepEqual(merged.integrations.disabledIds, ["some-integration"]);
  assert.deepEqual(merged.skills.allowedIds, ["some-skill"]);
  assert.deepEqual(merged.llmGuard.allowedBaseUrls, ["http://example.test"]);
  assert.deepEqual(merged.llmGuard.allowedProviders, ["openai"]);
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

test("saveProjectLeakGuardOverrides writes the project's effective overrides", () => {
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

test("saveProjectLeakGuardOverrides saves loosening overrides under full override", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-clamp-"));
  try {
    const globalCfg = createDefaultConfig();
    const projectPath = join(root, "leak-guard.json");

    // Under full override a project may loosen global protection; every differing
    // key is recorded wholesale and the file is written.
    const next = cloneConfig(globalCfg);
    next.preset = "audit-only";
    next.webfetch.mode = "allow";
    next.webfetch.blockPrivateIps = false;
    next.webfetch.allowedDomains = ["paste.example"];
    next.llmGuard.secretScan = "off";

    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg), true);
    assert.equal(existsSync(projectPath), true);
    const written = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, Record<string, unknown>>;
    assert.equal(written.preset, "audit-only");
    assert.equal((written.webfetch as Record<string, unknown>).mode, "allow");
    assert.equal((written.llmGuard as Record<string, unknown>).secretScan, "off");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides ignores global-only display keys but records preset", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-display-"));
  try {
    const globalCfg = createDefaultConfig();
    const projectPath = join(root, "leak-guard.json");

    // Display toggles are global-only: never recorded, so with nothing else
    // changed there is no delta and no file is written.
    const next = cloneConfig(globalCfg);
    next.showBubble = false;
    next.showHeaderButton = false;
    next.loadProjectConfig = false;
    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg), false);
    assert.equal(existsSync(projectPath), false);

    // A differing preset, however, is a legitimate per-project choice.
    const withPreset = cloneConfig(globalCfg);
    withPreset.preset = "audit-only";
    assert.equal(saveProjectLeakGuardOverrides(projectPath, withPreset, globalCfg), true);
    assert.deepEqual(JSON.parse(readFileSync(projectPath, "utf8")), { preset: "audit-only" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides forceEnabled records a matching enabled choice", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-force-"));
  try {
    const globalCfg = createDefaultConfig();
    globalCfg.enabled = true;
    const projectPath = join(root, "leak-guard.json");

    // Without force: an enabled value matching global is not recorded, so there is
    // no delta and no file is written.
    const next = cloneConfig(globalCfg);
    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg), false);
    assert.equal(existsSync(projectPath), false);

    // With force: an explicit per-project toggle records its choice even when it
    // matches global, so enabling the project while global is on persists.
    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg, [], true), true);
    const written = JSON.parse(readFileSync(projectPath, "utf8")) as { enabled?: boolean };
    assert.equal(written.enabled, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mergeProjectConfigSafely unions project custom presets with global ones", () => {
  const globalCfg = createDefaultConfig();
  globalCfg.customPresets = [
    {
      id: "custom:global-one",
      name: "Global One",
      config: { ...createDefaultConfig(), preset: "custom:global-one" },
    },
  ];
  const merged = mergeProjectConfigSafely(globalCfg, {
    customPresets: [
      {
        id: "custom:project-one",
        name: "Project One",
        config: { ...createDefaultConfig(), preset: "custom:project-one" },
      },
    ],
    preset: "custom:project-one",
  });
  // Custom presets are the one union: the project's committed presets stay
  // alongside the global ones, deduped by id (global first).
  assert.deepEqual(
    merged.customPresets?.map((p) => p.id),
    ["custom:global-one", "custom:project-one"],
  );
  assert.equal(merged.preset, "custom:project-one");
});

test("per-preset files load and legacy inline presets migrate on save", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-presets-"));
  try {
    const xdg = join(root, "xdg");
    const projectDir = join(root, "repo");
    mkdirSync(join(xdg, "opencode"), { recursive: true });
    mkdirSync(join(projectDir, ".opencode"), { recursive: true });

    // Legacy global config carrying an inline preset array…
    writeFileSync(
      join(xdg, "opencode", "leak-guard.json"),
      JSON.stringify({
        preset: "custom:team",
        customPresets: [
          { id: "custom:team", name: "Team Baseline", config: { webfetch: { mode: "block" } } },
        ],
      }),
    );
    // …and a project preset file with no project main config.
    writeFileSync(
      join(projectDir, ".opencode", "project-strict.leak-guard.json"),
      JSON.stringify({
        id: "custom:project-strict",
        name: "Project Strict",
        config: { llmGuard: { secretScan: "block" } },
      }),
    );

    const env = { XDG_CONFIG_HOME: xdg };
    const loaded = loadLeakGuardConfig(projectDir, env);
    // Both scopes' presets are visible and the pointer resolves to the inline one.
    assert.equal(loaded.config.customPresets?.length, 2);
    assert.equal(loaded.config.preset, "custom:team");

    // Saving the global config migrates the legacy inline array into its own
    // file; the main file never carries a preset list.
    saveLeakGuardConfig(join(xdg, "opencode", "leak-guard.json"), loaded.config);
    const globalAfter = JSON.parse(readFileSync(join(xdg, "opencode", "leak-guard.json"), "utf8")) as Record<string, unknown>;
    assert.equal(globalAfter.customPresets, undefined);
    assert.equal(globalAfter.preset, "custom:team");
    const migrated = JSON.parse(
      readFileSync(join(xdg, "opencode", "team.leak-guard.json"), "utf8"),
    ) as { id: string; name: string };
    assert.equal(migrated.id, "custom:team");
    assert.equal(migrated.name, "Team Baseline");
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
    // Allow-lists and the preset are now effective project overrides too.
    assert.deepEqual(getLeakGuardProjectOverrideKeys(file, globalCfg).sort(), [
      "llmGuard.allowedProviders",
      "llmGuard.customPatterns",
      "preset",
      "webfetch.allowedDomains",
      "webfetch.deniedDomains",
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

test("project config can choose its own enabled flag", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-enabled-"));
  try {
    const globalCfg = createDefaultConfig(); // enabled: true
    const projectPath = join(root, "leak-guard.json");

    // Project turns itself off while global stays on: effective, but not counted as an override.
    writeFileSync(projectPath, JSON.stringify({ enabled: false }));
    assert.deepEqual(getLeakGuardProjectOverrideKeys(projectPath, globalCfg), []);

    // The save delta writes the flag; turning the project back on clears it.
    const offDraft = cloneConfig(globalCfg);
    offDraft.enabled = false;
    assert.equal(saveProjectLeakGuardOverrides(projectPath, offDraft, globalCfg), true);
    assert.deepEqual(JSON.parse(readFileSync(projectPath, "utf8")), { enabled: false });

    const onDraft = cloneConfig(globalCfg);
    assert.equal(saveProjectLeakGuardOverrides(projectPath, onDraft, globalCfg), true);
    assert.equal(readFileSync(projectPath, "utf8"), "{}\n");
    assert.deepEqual(getLeakGuardProjectOverrideKeys(projectPath, globalCfg), []);

    // Global off + project without a flag inherits the global choice.
    const globalOff = cloneConfig(globalCfg);
    globalOff.enabled = false;
    writeFileSync(projectPath, JSON.stringify({}));
    assert.equal(mergeProjectConfigSafely(globalOff, {}).enabled, false);
    assert.deepEqual(getLeakGuardProjectOverrideKeys(projectPath, globalOff), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides saves loosening values without warnings", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-warn-"));
  try {
    const globalCfg = createDefaultConfig();
    const projectPath = join(root, "leak-guard.json");

    const next = cloneConfig(globalCfg);
    next.webfetch.mode = "allow"; // loosens the global redirect-guard
    next.webfetch.allowedDomains = ["paste.example"]; // a legitimate per-project allow-list
    const warnings: string[] = [];
    assert.equal(saveProjectLeakGuardOverrides(projectPath, next, globalCfg, warnings), true);
    assert.deepEqual(warnings, []);
    assert.equal(existsSync(projectPath), true);
    const written = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, Record<string, unknown>>;
    assert.deepEqual(written.webfetch, { mode: "allow", allowedDomains: ["paste.example"] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saveProjectLeakGuardOverrides records the project's array values wholesale", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-proj-union-"));
  try {
    const globalCfg = createDefaultConfig();
    globalCfg.websearch.blockedTools = ["websearch", "codesearch"];
    const projectPath = join(root, "leak-guard.json");

    // Arrays are no longer unions: the project's list replaces the global one and
    // the whole value is recorded, even when it drops a global entry.
    const replacing = cloneConfig(globalCfg);
    replacing.websearch.blockedTools = ["codesearch"]; // "websearch" dropped on purpose
    const warnings: string[] = [];
    assert.equal(saveProjectLeakGuardOverrides(projectPath, replacing, globalCfg, warnings), true);
    assert.deepEqual(warnings, []);
    const written = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, Record<string, unknown>>;
    assert.deepEqual(written.websearch, { blockedTools: ["codesearch"] });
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
    // loadLeakGuardConfig applies the project override: its deny-list wins.
    assert.deepEqual(
      loadLeakGuardConfig(projectDir, env).config.webfetch.deniedDomains,
      ["paste.example"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
