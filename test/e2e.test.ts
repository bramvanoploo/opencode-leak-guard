import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import defaultPlugin from "../src/index.js";
import { createLeakGuardPlugin } from "../src/plugin.js";
import type {
  LeakGuardActionResult,
  LeakGuardLogsPayload,
  LeakGuardStatusPayload,
} from "../src/rpc.js";
import tuiPlugin from "../src/tui.js";

function createMockPluginContext(root: string, projectDir: string, onReload?: () => Promise<void>) {
  let registeredRpc: Record<string, (input?: unknown) => Promise<unknown>> = {};
  let unregisterCalls = 0;
  let reloadCount = 0;
  let returnedRegistrations = 0;
  let disposedCount = 0;
  const toolHooks: Record<string, (ev: unknown) => Promise<void>> = {};
  const commands: Record<string, { execute: (inv?: unknown) => Promise<void> }> = {};

  // Every transform/hook registration carries a dispose(); teardown must call it all.
  const trackable = () => {
    returnedRegistrations++;
    return { dispose: async () => { disposedCount++; } };
  };

  // All seven domains share one reload impl so tests can observe or gate every
  // reload cycle through onReload.
  const reload = async () => {
    reloadCount++;
    await onReload?.();
  };

  const ctx = {
    location: { directory: projectDir },
    options: {},
    app: {},
    websearch: { transform: async () => trackable(), reload },
    tool: {
      transform: async () => trackable(),
      hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
        toolHooks[name] = cb;
        return trackable();
      },
      reload,
    },
    reference: { transform: async () => trackable(), reload },
    integration: { transform: async () => trackable(), reload },
    skill: { transform: async () => trackable(), reload },
    provider: { transform: async () => trackable(), reload },
    command: {
      transform: async (fn: (editor: unknown) => void) => {
        fn({
          add: (cmd: { name: string; execute: (inv?: unknown) => Promise<void> }) => {
            commands[cmd.name] = cmd;
          },
        });
        return trackable();
      },
      reload,
    },
    experimental: {
      push: {
        hook: async () => trackable(),
      },
    },
    session: {
      hook: async () => trackable(),
    },
    permission: {
      assert: async () => {},
    },
    rpc: {
      register: async (_def: unknown, handlers: Record<string, (input?: unknown) => Promise<unknown>>) => {
        registeredRpc = handlers;
        return {
          unregister: async () => {
            unregisterCalls++;
          },
        };
      },
    },
  };

  return {
    ctx,
    getRpc: () => registeredRpc,
    getCommands: () => commands,
    getToolHooks: () => toolHooks,
    getReloadCount: () => reloadCount,
    getUnregisterCalls: () => unregisterCalls,
    getReturnedRegistrations: () => returnedRegistrations,
    getDisposedCount: () => disposedCount,
    globalConfigPath: join(root, "opencode", "leak-guard.json"),
    openCodeGlobalPath: join(root, "opencode", "opencode.json"),
  };
}

test("E2E: createLeakGuardPlugin + RPC lifecycle + TUI commands", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-"));
  const xdgConfigHome = root;
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);

  try {
    // Default export from index.ts is a valid plugin definition
    assert.ok(defaultPlugin);

    const installedPackages: string[] = [];
    const plugin = createLeakGuardPlugin({
      env: { ...process.env, XDG_CONFIG_HOME: xdgConfigHome },
      installPlugin: async (pkg) => {
        installedPackages.push(pkg);
      },
    });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );

    const rpc = mock.getRpc();

    // 1. status() omits configError when undefined and returns audit findings
    const initialStatus = (await rpc.status({})) as LeakGuardStatusPayload;
    assert.equal(initialStatus.enabled, true);
    assert.equal("configError" in initialStatus, false);
    assert.ok(initialStatus.audit.highCount >= 1);
    assert.equal(initialStatus.companions.length, 2);
    assert.equal(initialStatus.companions.every((c) => !c.installed), true);

    const installOne = (await rpc.installCompanion({ id: "opencode-sandbox" })) as LeakGuardActionResult;
    assert.equal(installOne.ok, true);
    assert.deepEqual(installedPackages, ["@bramvanoploo/opencode-sandbox"]);

    // 2. setEnabled({ enabled: false }) persists and reloads
    const paused = (await rpc.setEnabled({ enabled: false })) as LeakGuardActionResult;
    assert.equal(paused.ok, true);
    assert.equal(paused.status.enabled, false);
    assert.ok(mock.getReloadCount() >= 7);
    const saved = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as { enabled: boolean };
    assert.equal(saved.enabled, false);

    // 3. applyPreset() handles valid and invalid presets
    const badPreset = (await rpc.applyPreset({ preset: "nope" })) as LeakGuardActionResult;
    assert.equal(badPreset.ok, false);

    const lockdown = (await rpc.applyPreset({ preset: "lockdown" })) as LeakGuardActionResult;
    assert.equal(lockdown.ok, true);
    assert.equal(lockdown.status.config.preset, "lockdown");

    // 4. updateConfig() normalizes & saves, including the UI visibility flags
    const updated = (await rpc.updateConfig({
      config: {
        ...lockdown.status.config,
        enabled: true,
        showBubble: false,
        showHeaderButton: false,
        websearch: { mode: "block", blockedTools: ["websearch"] },
      },
    })) as LeakGuardActionResult;
    assert.equal(updated.ok, true);
    assert.equal(updated.status.enabled, true);
    assert.equal(updated.status.config.showBubble, false);
    assert.equal(updated.status.config.showHeaderButton, false);
    const savedUi = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as {
      showBubble?: boolean;
      showHeaderButton?: boolean;
    };
    assert.equal(savedUi.showBubble, false);
    assert.equal(savedUi.showHeaderButton, false);

    // 5. applyHardening() hardens opencode.json, second call is a no-op
    const hardened1 = (await rpc.applyHardening({})) as LeakGuardActionResult;
    assert.equal(hardened1.ok, true);
    assert.equal(existsSync(mock.openCodeGlobalPath), true);
    const hardened2 = (await rpc.applyHardening({})) as LeakGuardActionResult;
    assert.equal(hardened2.ok, true);
    assert.match(hardened2.message, /already hardened/i);

    // 6. Trigger a real tool block -> verify logs() & clearLogs()
    await assert.rejects(
      () =>
        mock.getToolHooks()["execute.before"]({
          tool: "websearch",
          sessionID: "s1",
          messageID: "m1",
          id: "c1",
          input: { query: "leak test" },
        }),
      /blocked/i,
    );

    const logsRes = (await rpc.logs({ filter: "blocked" })) as LeakGuardLogsPayload;
    assert.equal(logsRes.ok, true);
    assert.equal(logsRes.blockedCount, 1);

    const cleared = (await rpc.clearLogs({})) as { ok: boolean };
    assert.equal(cleared.ok, true);
    const logsAfterClear = (await rpc.logs({})) as LeakGuardLogsPayload;
    assert.equal(logsAfterClear.entries.length, 0);

    // 7. Wire TUI plugin against live RPC handlers and execute all commands
    const toasts: Array<{ variant?: string; message: string }> = [];
    const alerts: Array<{ title: string; message: string }> = [];
    let commands: Array<{ id: string; run: () => Promise<void> }> = [];

    const tuiCtx = {
      client: { rpc: () => rpc },
      keymap: {
        layer: (fn: () => { commands: Array<{ id: string; run: () => Promise<void> }> }) => {
          commands = fn().commands;
        },
      },
      ui: {
        toast: { show: (t: { variant?: string; message: string }) => toasts.push(t) },
        dialog: {
          alert: async (a: { title: string; message: string }) => {
            alerts.push(a);
          },
          select: async (opts: { title?: string }) =>
            opts?.title?.includes("Companion") ? "all" : "balanced",
        },
      },
    };

    await (tuiPlugin as unknown as { setup: (c: unknown) => Promise<void> }).setup(tuiCtx);
    assert.equal(commands.length, 7);

    for (const cmd of commands) {
      await cmd.run();
    }

    assert.ok(alerts.some((a) => a.title.includes("Status & Audit")));
    assert.ok(alerts.some((a) => a.title.includes("Activity Log")));
    assert.ok(toasts.some((t) => t.variant === "success"));

    // 7b. Out-of-band config edit: the next status() poll reloads transforms (#9)
    await rpc.status({}); // ensure the mtime baseline exists
    const reloadsBefore = mock.getReloadCount();
    utimesSync(mock.globalConfigPath, new Date(), new Date(Date.now() + 5000));
    await rpc.status({});
    assert.ok(mock.getReloadCount() >= reloadsBefore + 7);

    // 7c. In-app changes refresh the stamp: setEnabled's own save must not make
    // the next status() poll reload again — only out-of-band edits should.
    await rpc.setEnabled({ enabled: false });
    const reloadsAfterInApp = mock.getReloadCount();
    await rpc.status({});
    assert.equal(mock.getReloadCount(), reloadsAfterInApp);

    // 8. Cleanup unregisters RPC and disposes every hook registration (#3)
    await cleanup();
    assert.equal(mock.getUnregisterCalls(), 1);
    assert.ok(mock.getReturnedRegistrations() > 0);
    assert.equal(mock.getDisposedCount(), mock.getReturnedRegistrations());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: concurrent mutating RPC calls serialize — the second waits for the first's reload", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-"));
  const projectDir = join(root, "project");

  // Gate every reload() so the first handler parks inside reloadAll while the
  // second is fired. Without serialization the second handler would start
  // immediately and enter the gate too.
  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let gateEntered = 0;
  const mock = createMockPluginContext(root, projectDir, async () => {
    gateEntered++;
    await gate;
  });

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );
    const rpc = mock.getRpc();

    const first = rpc.updateConfig({ config: { websearch: { mode: "block" } } });
    await new Promise<void>((resolve) => setImmediate(resolve)); // first parks on the gate
    assert.equal(gateEntered, 7); // its reloadAll is in flight

    const second = rpc.updateConfig({ config: { websearch: { mode: "allow" } } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(gateEntered, 7); // serialized: the second has not started yet

    releaseGate();
    const [firstRes, secondRes] = await Promise.all([first, second]);
    assert.equal((firstRes as LeakGuardActionResult).ok, true);
    assert.equal((secondRes as LeakGuardActionResult).ok, true);
    assert.equal(gateEntered, 14); // the second ran its own reloadAll after the first

    const saved = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as {
      websearch?: { mode?: string };
    };
    assert.equal(saved.websearch?.mode, "allow"); // last writer wins, cleanly

    await cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: corrupt config notifies via console fallback; slash commands drive setConfig and hardening", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-corrupt-"));
  const projectDir = join(root, "project");
  mkdirSync(join(root, "opencode"), { recursive: true });
  writeFileSync(join(root, "opencode", "leak-guard.json"), "{ not valid json", "utf8");

  const mock = createMockPluginContext(root, projectDir);
  // A throwing plugin.list must degrade to "no companions loaded" instead of breaking status().
  (mock.ctx as unknown as { plugin?: unknown }).plugin = {
    list: async () => {
      throw new Error("plugin list unavailable");
    },
  };

  const consoleCalls: Array<{ level: "warn" | "info"; message: string }> = [];
  const originalWarn = console.warn;
  const originalInfo = console.info;
  console.warn = (...args: unknown[]) => {
    consoleCalls.push({ level: "warn", message: args.map(String).join(" ") });
  };
  console.info = (...args: unknown[]) => {
    consoleCalls.push({ level: "info", message: args.map(String).join(" ") });
  };

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );
    await new Promise<void>((resolve) => setImmediate(resolve)); // let the fire-and-forget notify land

    // Corrupt global config: setup surfaces the parse error through the console fallback.
    assert.ok(
      consoleCalls.some(
        (c) => c.level === "warn" && c.message.includes("[opencode-leak-guard]") && c.message.includes("Failed to parse"),
      ),
    );

    const rpc = mock.getRpc();
    const st = (await rpc.status({})) as LeakGuardStatusPayload;
    assert.match(st.configError ?? "", /Failed to parse/);
    // A throwing plugin.list degrades to zero loaded companions.
    assert.ok(st.companions.every((c) => !c.installed && !c.active));

    const commands = mock.getCommands();
    await commands["leak-log"].execute({});
    assert.ok(consoleCalls.some((c) => c.level === "info" && c.message.includes("activity log is empty")));

    await commands["leak-audit"].execute({});
    assert.ok(consoleCalls.some((c) => c.message.includes("Leak Guard Audit")));

    const reloadsBefore = mock.getReloadCount();
    await commands["leak-lockdown"].execute({});
    const saved = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as { preset?: string };
    assert.equal(saved.preset, "lockdown"); // the command's setConfig + save ran through the plugin runtime
    assert.ok(mock.getReloadCount() >= reloadsBefore + 7);
    assert.ok(consoleCalls.some((c) => c.message.includes("Lockdown preset active")));

    await cleanup();
  } finally {
    console.warn = originalWarn;
    console.info = originalInfo;
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: a throwing handler rejects cleanly and the serialized queue recovers", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-reject-"));
  const projectDir = join(root, "project");
  mkdirSync(join(root, "opencode"), { recursive: true });
  // A corrupt OpenCode config makes applyHardening throw inside the shared queue.
  writeFileSync(join(root, "opencode", "opencode.json"), "{ not valid json", "utf8");

  const mock = createMockPluginContext(root, projectDir);
  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );

    const rpc = mock.getRpc();
    await assert.rejects(() => rpc.applyHardening({}), /Cannot harden/);
    // The queue must survive a rejected handler: the next call still runs.
    const st = (await rpc.status({})) as LeakGuardStatusPayload;
    assert.ok(st.companions);

    await cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: notify prefers the TUI toast and falls back to console when it throws", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-toast-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);

  const toasts: Array<{ title?: string; message: string; variant?: string }> = [];
  let toastBroken = false;
  mock.ctx.app = {
    tui: {
      showToast: async (t: { title?: string; message: string; variant?: string }) => {
        if (toastBroken) throw new Error("toast unavailable");
        toasts.push(t);
      },
    },
  };

  const consoleCalls: Array<{ level: "warn" | "info"; message: string }> = [];
  const originalWarn = console.warn;
  const originalInfo = console.info;
  console.warn = (...args: unknown[]) => {
    consoleCalls.push({ level: "warn", message: args.map(String).join(" ") });
  };
  console.info = (...args: unknown[]) => {
    consoleCalls.push({ level: "info", message: args.map(String).join(" ") });
  };

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );

    const commands = mock.getCommands();
    await commands["leak-log"].execute({});
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].title, "Leak Guard");
    assert.equal(toasts[0].variant, "info");
    assert.ok(toasts[0].message.includes("activity log is empty"));

    // A throwing toast falls through to the console without crashing the command.
    toastBroken = true;
    await commands["leak-log"].execute({});
    assert.equal(toasts.length, 1);
    assert.ok(consoleCalls.some((c) => c.level === "info" && c.message.includes("[opencode-leak-guard]")));

    await cleanup();
  } finally {
    console.warn = originalWarn;
    console.info = originalInfo;
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: project overrides fully override global, resetAll clears, setEnabled scopes", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-proj-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);
  const projectConfigPath = join(projectDir, ".opencode", "leak-guard.json");

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );
    const rpc = mock.getRpc();

    // 1. Seed the global config with a denied domain.
    const seeded = (await rpc.updateConfig({
      config: { webfetch: { deniedDomains: ["evil.example"] } },
    })) as LeakGuardActionResult;
    assert.equal(seeded.ok, true);
    assert.equal(existsSync(mock.globalConfigPath), true);

    // 2. A loosening override is saved in full: no clamping, no warning, file created.
    const st1 = (await rpc.status({})) as LeakGuardStatusPayload;
    const loosened = {
      ...st1.config,
      webfetch: { ...st1.config.webfetch, mode: "allow" as const, blockPrivateIps: false },
      llmGuard: { ...st1.config.llmGuard, secretScan: "off" as const },
    };
    const loosenedSave = (await rpc.updateConfig({ config: loosened, scope: "project" })) as LeakGuardActionResult;
    assert.equal(loosenedSave.ok, true);
    assert.match(loosenedSave.message, /Saved project Leak Guard overrides/i);
    assert.equal(existsSync(projectConfigPath), true);

    // 3. Project scope: tighten (extra denied domain + fewer redirects).
    const tightened = {
      ...st1.config,
      webfetch: {
        ...st1.config.webfetch,
        deniedDomains: [...st1.config.webfetch.deniedDomains, "extra.example"],
        maxRedirects: 2,
      },
    };
    const saved = (await rpc.updateConfig({ config: tightened, scope: "project" })) as LeakGuardActionResult;
    assert.equal(saved.ok, true);
    assert.match(saved.message, /Saved project Leak Guard overrides/i);
    assert.equal(existsSync(projectConfigPath), true);
    const projFile = JSON.parse(readFileSync(projectConfigPath, "utf8")) as {
      webfetch?: Record<string, unknown>;
    };
    assert.deepEqual(projFile.webfetch, { deniedDomains: ["evil.example", "extra.example"], maxRedirects: 2 });
    assert.deepEqual(
      [...(saved.status.projectOverrideKeys ?? [])].sort(),
      ["webfetch.deniedDomains", "webfetch.maxRedirects"],
    );
    assert.equal(saved.status.projectConfigExists, true);
    // The merged config sees the project's deny-list (it includes the global entry) and the stricter redirect cap.
    assert.deepEqual(saved.status.config.webfetch.deniedDomains, ["evil.example", "extra.example"]);
    assert.equal(saved.status.config.webfetch.maxRedirects, 2);
    const projContentAfterSave = readFileSync(projectConfigPath, "utf8");

    // 3b. Re-saving the identical overrides is a no-op: same message, file untouched.
    const resubmit = (await rpc.updateConfig({ config: tightened, scope: "project" })) as LeakGuardActionResult;
    assert.equal(resubmit.ok, true);
    assert.match(resubmit.message, /No project changes saved/i);
    assert.equal(readFileSync(projectConfigPath, "utf8"), projContentAfterSave);

    // 4. resetAll empties the project file; the global config is untouched.
    const reset = (await rpc.updateConfig({ scope: "project", resetAll: true })) as LeakGuardActionResult;
    assert.equal(reset.ok, true);
    assert.match(reset.message, /Reset all project/i);
    assert.equal(readFileSync(projectConfigPath, "utf8"), "{}\n");
    assert.deepEqual(reset.status.projectOverrideKeys ?? [], []);
    const globalAfter = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as {
      webfetch?: { deniedDomains?: string[] };
    };
    assert.deepEqual(globalAfter.webfetch?.deniedDomains, ["evil.example"]);

    // 5. setEnabled defaults to global scope: it persists to the global file,
    // never the project file.
    const paused = (await rpc.setEnabled({ enabled: false })) as LeakGuardActionResult;
    assert.equal(paused.ok, true);
    assert.equal(paused.status.enabled, false);
    const globalSaved = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as { enabled?: boolean };
    assert.equal(globalSaved.enabled, false);
    assert.equal(readFileSync(projectConfigPath, "utf8"), "{}\n");

    // 6. Project scope: turning the project off writes only the project file;
    // the global choice and other projects stay untouched.
    await rpc.setEnabled({ enabled: true }); // global back on
    const projectOff = (await rpc.setEnabled({ enabled: false, scope: "project" })) as LeakGuardActionResult;
    assert.equal(projectOff.ok, true);
    assert.match(projectOff.message, /for this project/i);
    assert.equal(projectOff.status.enabled, false); // merged: the project's choice wins
    assert.equal(projectOff.status.globalConfig?.enabled, true);
    assert.ok(!(projectOff.status.projectOverrideKeys ?? []).includes("enabled"));
    const projectSaved = JSON.parse(readFileSync(projectConfigPath, "utf8")) as { enabled?: boolean };
    assert.equal(projectSaved.enabled, false);
    const globalStillOn = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as { enabled?: boolean };
    assert.equal(globalStillOn.enabled, true);

    await cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: countProjectConfigs counts existing project configs", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-count-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(mock.ctx);
    const rpc = mock.getRpc();

    mkdirSync(join(projectDir, ".opencode"), { recursive: true });
    writeFileSync(join(projectDir, ".opencode", "leak-guard.json"), "{}");

    const withConfig = (await rpc.countProjectConfigs({ directories: [projectDir] })) as { count: number };
    assert.equal(withConfig.count, 1);
    const withoutConfig = (await rpc.countProjectConfigs({ directories: [join(root, "empty-dir")] })) as { count: number };
    assert.equal(withoutConfig.count, 0);

    await cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: project scope clears global entries under full override", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-union-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);
  const projectConfigPath = join(projectDir, ".opencode", "leak-guard.json");

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );
    const rpc = mock.getRpc();

    // Seed a global union-array entry.
    const seeded = (await rpc.updateConfig({
      config: { webfetch: { deniedDomains: ["evil.example"] } },
    })) as LeakGuardActionResult;
    assert.equal(seeded.ok, true);

    // A project draft that clears the global deny-list while tightening redirects.
    const st = (await rpc.status({})) as LeakGuardStatusPayload;
    const dropping = (await rpc.updateConfig({
      config: {
        ...st.config,
        webfetch: { ...st.config.webfetch, deniedDomains: [], maxRedirects: 2 },
      },
      scope: "project",
    })) as LeakGuardActionResult;
    assert.equal(dropping.ok, true);
    assert.match(dropping.message, /Saved project Leak Guard overrides/i);
    assert.doesNotMatch(dropping.message, /cannot remove global entries/i);
    // Full override: the project's empty deny-list and the tightened cap are both stored.
    const projFile = JSON.parse(readFileSync(projectConfigPath, "utf8")) as {
      webfetch?: Record<string, unknown>;
    };
    assert.deepEqual(projFile.webfetch, { deniedDomains: [], maxRedirects: 2 });
    // The merged config sees the project's empty deny-list: it cleared the global entry.
    assert.deepEqual(dropping.status.config.webfetch.deniedDomains, []);

    await cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: config-less updateConfig is rejected; project saves refuse when loadProjectConfig is off", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-guard-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);
  const projectConfigPath = join(projectDir, ".opencode", "leak-guard.json");

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mock.ctx,
    );
    const rpc = mock.getRpc();

    // No config object: honest rejection instead of a silent rewrite of the
    // global file from its own values.
    const missing = (await rpc.updateConfig({ scope: "global" })) as LeakGuardActionResult;
    assert.equal(missing.ok, false);
    assert.match(missing.message, /requires a config object/i);

    // With loadProjectConfig off, project saves refuse instead of writing a
    // file that would never be read.
    const st = (await rpc.status({})) as LeakGuardStatusPayload;
    const disabled = (await rpc.updateConfig({
      config: { ...st.config, loadProjectConfig: false },
    })) as LeakGuardActionResult;
    assert.equal(disabled.ok, true);
    const tightened = (await rpc.updateConfig({
      config: { ...st.config, webfetch: { ...st.config.webfetch, maxRedirects: 2 } },
      scope: "project",
    })) as LeakGuardActionResult;
    assert.equal(tightened.ok, false);
    assert.match(tightened.message, /project config loading is disabled/i);
    assert.equal(existsSync(projectConfigPath), false);

    await cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: two plugin instances in different project dirs isolate their project configs", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-multi-"));
  const dirA = join(root, "project-a");
  const dirB = join(root, "project-b");

  try {
    // Instance A runs in project-a and seeds the shared global config.
    const mockA = createMockPluginContext(root, dirA);
    const pluginA = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanupA = await (pluginA as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mockA.ctx,
    );
    const rpcA = mockA.getRpc();

    const seeded = (await rpcA.updateConfig({
      config: { webfetch: { deniedDomains: ["seed.example"] } },
    })) as LeakGuardActionResult;
    assert.equal(seeded.ok, true);

    // Instance B runs in project-b and sees the seeded global config.
    const mockB = createMockPluginContext(root, dirB);
    const pluginB = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanupB = await (pluginB as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(
      mockB.ctx,
    );
    const rpcB = mockB.getRpc();

    // Each instance tightens its own project only.
    const stA = (await rpcA.status({})) as LeakGuardStatusPayload;
    const savedA = (await rpcA.updateConfig({
      config: {
        ...stA.config,
        webfetch: { ...stA.config.webfetch, deniedDomains: [...stA.config.webfetch.deniedDomains, "a.example"] },
      },
      scope: "project",
    })) as LeakGuardActionResult;
    assert.equal(savedA.ok, true);

    const stB = (await rpcB.status({})) as LeakGuardStatusPayload;
    const savedB = (await rpcB.updateConfig({
      config: {
        ...stB.config,
        webfetch: { ...stB.config.webfetch, deniedDomains: [...stB.config.webfetch.deniedDomains, "b.example"] },
      },
      scope: "project",
    })) as LeakGuardActionResult;
    assert.equal(savedB.ok, true);

    // Each project file holds its own full deny-list (the global seed it spread plus its own entry), and never the other project's entry.
    const projAPath = join(dirA, ".opencode", "leak-guard.json");
    const projBPath = join(dirB, ".opencode", "leak-guard.json");
    assert.equal(existsSync(projAPath), true);
    assert.equal(existsSync(projBPath), true);
    const projA = JSON.parse(readFileSync(projAPath, "utf8")) as { webfetch?: { deniedDomains?: string[] } };
    const projB = JSON.parse(readFileSync(projBPath, "utf8")) as { webfetch?: { deniedDomains?: string[] } };
    assert.deepEqual(projA.webfetch?.deniedDomains, ["seed.example", "a.example"]);
    assert.deepEqual(projB.webfetch?.deniedDomains, ["seed.example", "b.example"]);

    // The merged views stay isolated: neither project sees the other's domain.
    const statusA = (await rpcA.status({})) as LeakGuardStatusPayload;
    const statusB = (await rpcB.status({})) as LeakGuardStatusPayload;
    assert.ok(statusA.config.webfetch.deniedDomains.includes("a.example"));
    assert.ok(!statusA.config.webfetch.deniedDomains.includes("b.example"));
    assert.ok(statusB.config.webfetch.deniedDomains.includes("b.example"));
    assert.ok(!statusB.config.webfetch.deniedDomains.includes("a.example"));

    // Project writes never leak into the shared global config.
    const globalAfter = JSON.parse(readFileSync(mockA.globalConfigPath, "utf8")) as {
      webfetch?: { deniedDomains?: string[] };
    };
    assert.deepEqual(globalAfter.webfetch?.deniedDomains, ["seed.example"]);

    await cleanupA();
    await cleanupB();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: setEnabled off reverts opencode.json hardening; on re-applies it", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-toggle-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    await (plugin as unknown as { setup: (c: unknown) => Promise<() => Promise<void>> }).setup(mock.ctx);
    const rpc = mock.getRpc();

    // Seed a pre-hardening opencode.json, then harden it.
    const original = JSON.stringify({ model: "anthropic/claude-sonnet", share: "manual" }, null, 2) + "\n";
    mkdirSync(join(root, "opencode"), { recursive: true });
    writeFileSync(mock.openCodeGlobalPath, original);
    const hardened = (await rpc.applyHardening({})) as LeakGuardActionResult;
    assert.equal(hardened.ok, true);
    assert.ok(existsSync(`${mock.openCodeGlobalPath}.bak`));
    assert.notEqual(readFileSync(mock.openCodeGlobalPath, "utf8"), original);

    // Turn off → opencode.json reverts to the original bytes, .bak kept.
    const off = (await rpc.setEnabled({ enabled: false })) as LeakGuardActionResult;
    assert.equal(off.ok, true);
    assert.match(off.message, /reverted/i);
    assert.equal(readFileSync(mock.openCodeGlobalPath, "utf8"), original);
    assert.ok(existsSync(`${mock.openCodeGlobalPath}.bak`));

    // Turn on → hardening re-applied.
    const on = (await rpc.setEnabled({ enabled: true })) as LeakGuardActionResult;
    assert.equal(on.ok, true);
    assert.match(on.message, /re-applied/i);
    const reparsed = JSON.parse(readFileSync(mock.openCodeGlobalPath, "utf8")) as Record<string, unknown>;
    assert.equal(reparsed.websearch, false);
    assert.equal(reparsed.share, "disabled");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: enabling an unconfigured project automatically applies Maximum Lockdown preset", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-proj-lockdown-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (
      plugin as unknown as { setup: (c: unknown) => Promise<(() => Promise<void>) | void> }
    ).setup(mock.ctx);

    try {
      const rpc = mock.getRpc();
      // Disable global so enabling the unconfigured project is a real enable transition.
      await rpc.setEnabled({ enabled: false });
      assert.equal(existsSync(join(projectDir, ".opencode", "leak-guard.json")), false);

      const res = (await rpc.setEnabled({ enabled: true, scope: "project" })) as LeakGuardActionResult;
      assert.equal(res.ok, true);
      assert.match(res.message, /Maximum Lockdown/);
      assert.equal(res.status.enabled, true);
      assert.equal(res.status.config.webfetch.mode, "block");
      assert.equal(res.status.config.skills.mode, "block");
      assert.equal(res.status.config.llmGuard.localOnly, true);
    } finally {
      await cleanup?.();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: project enable is recorded independently while global is on", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-proj-independent-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);
  const projectConfigPath = join(projectDir, ".opencode", "leak-guard.json");

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (
      plugin as unknown as { setup: (c: unknown) => Promise<(() => Promise<void>) | void> }
    ).setup(mock.ctx);

    try {
      const rpc = mock.getRpc();
      // Global ON, project config present but without an explicit enabled choice.
      await rpc.setEnabled({ enabled: true });
      mkdirSync(join(projectDir, ".opencode"), { recursive: true });
      writeFileSync(projectConfigPath, "{}");

      // Enable the project while global is ON — this must stick (the reported bug).
      const res = (await rpc.setEnabled({ enabled: true, scope: "project" })) as LeakGuardActionResult;
      assert.equal(res.ok, true);
      assert.equal(res.status.projectEnabled, true);
      const projectSaved = JSON.parse(readFileSync(projectConfigPath, "utf8")) as { enabled?: boolean };
      assert.equal(projectSaved.enabled, true);
      // The project's choice did not touch the global switch.
      const globalSaved = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as { enabled?: boolean };
      assert.equal(globalSaved.enabled, true);

      // Independence: toggling global OFF must not erase the project's own choice.
      const offRes = (await rpc.setEnabled({ enabled: false })) as LeakGuardActionResult;
      assert.equal(offRes.ok, true);
      assert.equal(offRes.status.projectEnabled, true);
    } finally {
      await cleanup?.();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: global-scope actions report the project-merged config, not global-only", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-global-merge-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);
  const projectConfigPath = join(projectDir, ".opencode", "leak-guard.json");

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (
      plugin as unknown as { setup: (c: unknown) => Promise<(() => Promise<void>) | void> }
    ).setup(mock.ctx);

    try {
      const rpc = mock.getRpc();
      // Global: balanced and on. Project: explicit lockdown override, on.
      await rpc.applyPreset({ preset: "balanced", scope: "global" });
      mkdirSync(join(projectDir, ".opencode"), { recursive: true });
      writeFileSync(projectConfigPath, JSON.stringify({ preset: "lockdown", enabled: true }));
      // status() re-merges on every call, so the plugin sees the project config now.
      const merged = (await rpc.status()) as LeakGuardStatusPayload;
      assert.equal(merged.config.preset, "lockdown");
      assert.equal(merged.globalConfig?.preset, "balanced");

      // A global-scope toggle must report the project-merged config — the project's
      // preset still governs this session — not the global-only one. Otherwise the
      // GUI's pill/titlebar colors flip to the global preset until the next poll.
      const toggle = (await rpc.setEnabled({ enabled: true })) as LeakGuardActionResult;
      assert.equal(toggle.ok, true);
      assert.equal(toggle.status.config.preset, "lockdown");
      assert.equal(toggle.status.globalConfig?.preset, "balanced");

      // Same for a global preset change: the merged config keeps the project's
      // lockdown and the project file stays untouched.
      const applied = (await rpc.applyPreset({ preset: "audit-only", scope: "global" })) as LeakGuardActionResult;
      assert.equal(applied.ok, true);
      assert.equal(applied.status.config.preset, "lockdown");
      assert.equal(applied.status.globalConfig?.preset, "audit-only");
      const projectSaved = JSON.parse(readFileSync(projectConfigPath, "utf8")) as { preset?: string };
      assert.equal(projectSaved.preset, "lockdown");
    } finally {
      await cleanup?.();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: custom presets enforce unique names and apply across global and project scopes", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-custom-preset-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (
      plugin as unknown as { setup: (c: unknown) => Promise<(() => Promise<void>) | void> }
    ).setup(mock.ctx);

    try {
      const rpc = mock.getRpc();

      // Reject empty name and built-in duplicate names (case-insensitive).
      const empty = (await rpc.saveCustomPreset({ name: "   " })) as LeakGuardActionResult;
      assert.equal(empty.ok, false);
      const dupBuiltin = (await rpc.saveCustomPreset({ name: "Maximum Lockdown" })) as LeakGuardActionResult;
      assert.equal(dupBuiltin.ok, false);
      assert.match(dupBuiltin.message, /already exists/i);

      // Save a valid custom preset.
      const base = ((await rpc.status({})) as LeakGuardStatusPayload).config;
      base.webfetch.mode = "block";
      base.llmGuard.secretScan = "redact";
      const saved = (await rpc.saveCustomPreset({
        name: "My Strict Preset",
        config: base,
        scope: "global",
      })) as LeakGuardActionResult;
      assert.equal(saved.ok, true);
      assert.equal(saved.status.globalConfig?.customPresets?.length, 1);
      const customId = saved.status.globalConfig!.customPresets![0]!.id;

      // Reject duplicate custom preset name (case-insensitive).
      const dupCustom = (await rpc.saveCustomPreset({ name: "  my strict preset " })) as LeakGuardActionResult;
      assert.equal(dupCustom.ok, false);
      assert.match(dupCustom.message, /already exists/i);

      // Reset global to audit-only, then apply custom preset to project.
      await rpc.applyPreset({ preset: "audit-only", scope: "global" });
      const projApplied = (await rpc.applyPreset({
        preset: customId,
        scope: "project",
      })) as LeakGuardActionResult;
      assert.equal(projApplied.ok, true);
      assert.equal(projApplied.status.config.webfetch.mode, "block");
      assert.equal(projApplied.status.config.llmGuard.secretScan, "redact");

      // Also apply custom preset to global, then delete it: both global and project fall back to Maximum Lockdown.
      await rpc.applyPreset({ preset: customId, scope: "global" });
      const deleted = (await rpc.deleteCustomPreset({
        id: customId,
        directories: [projectDir],
      })) as LeakGuardActionResult;
      assert.equal(deleted.ok, true);
      assert.equal(deleted.status.globalConfig?.customPresets?.length ?? 0, 0);
      assert.equal(deleted.status.globalConfig?.preset, "lockdown");
      assert.equal(deleted.status.globalConfig?.llmGuard.localOnly, true);
      assert.equal(deleted.status.config.webfetch.mode, "block");
      assert.equal(deleted.status.config.llmGuard.localOnly, true);
    } finally {
      await cleanup?.();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: project-scope custom presets get their own file and are reused", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-proj-preset-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);
  const projectConfigPath = join(projectDir, ".opencode", "leak-guard.json");
  const presetFilePath = join(projectDir, ".opencode", "project-strict.leak-guard.json");

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (
      plugin as unknown as { setup: (c: unknown) => Promise<(() => Promise<void>) | void> }
    ).setup(mock.ctx);

    try {
      const rpc = mock.getRpc();

      // Save a preset from the project scope: it lands in its own file in the
      // project's .opencode/ folder (committable, copyable between projects),
      // not in the global config and not as an inline array.
      const base = ((await rpc.status({})) as LeakGuardStatusPayload).config;
      base.webfetch.mode = "block";
      const saved = (await rpc.saveCustomPreset({
        name: "Project Strict",
        config: base,
        scope: "project",
      })) as LeakGuardActionResult;
      assert.equal(saved.ok, true);
      assert.equal(saved.status.globalConfig?.customPresets?.length ?? 0, 0);
      assert.equal(existsSync(presetFilePath), true);
      const presetFile = JSON.parse(readFileSync(presetFilePath, "utf8")) as {
        id: string;
        name: string;
      };
      assert.equal(presetFile.name, "Project Strict");
      const projRaw = JSON.parse(readFileSync(projectConfigPath, "utf8")) as {
        preset?: string;
        customPresets?: unknown;
      };
      assert.equal(projRaw.customPresets, undefined);
      assert.equal(projRaw.preset, presetFile.id);
      // The merged status sees the project preset and selects it.
      assert.equal(saved.status.config.customPresets?.length, 1);
      assert.equal(saved.status.config.preset, presetFile.id);

      // Names stay unique across scopes: the global save collides with the project one.
      const dupGlobal = (await rpc.saveCustomPreset({
        name: "Project Strict",
        config: base,
        scope: "global",
      })) as LeakGuardActionResult;
      assert.equal(dupGlobal.ok, false);
      assert.match(dupGlobal.message, /already exists/i);

      // Apply the project preset after switching the project to a built-in.
      await rpc.applyPreset({ preset: "audit-only", scope: "project" });
      const applied = (await rpc.applyPreset({
        preset: presetFile.id,
        scope: "project",
      })) as LeakGuardActionResult;
      assert.equal(applied.ok, true);
      assert.equal(applied.status.config.webfetch.mode, "block");

      // A policy rewrite at project scope keeps the preset file intact.
      const merged = ((await rpc.status({})) as LeakGuardStatusPayload).config;
      merged.llmGuard.secretScan = "off";
      const updated = (await rpc.updateConfig({ config: merged, scope: "project" })) as LeakGuardActionResult;
      assert.equal(updated.ok, true);
      assert.equal(existsSync(presetFilePath), true);
      const projRaw2 = JSON.parse(readFileSync(projectConfigPath, "utf8")) as {
        llmGuard?: { secretScan?: string };
      };
      assert.equal(projRaw2.llmGuard?.secretScan, "off");

      // Deleting the project preset removes its file; the project inherits the global preset.
      const deleted = (await rpc.deleteCustomPreset({
        id: presetFile.id,
        directories: [projectDir],
      })) as LeakGuardActionResult;
      assert.equal(deleted.ok, true);
      assert.equal(existsSync(presetFilePath), false);
      const projRaw3 = JSON.parse(readFileSync(projectConfigPath, "utf8")) as {
        preset?: string;
      };
      assert.equal(projRaw3.preset, undefined);
      // The global config was never touched.
      assert.equal(deleted.status.globalConfig?.preset, "balanced");
      assert.equal(deleted.status.config.preset, "balanced");
    } finally {
      await cleanup?.();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: deleting a preset whose file was renamed still works", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-e2e-renamed-preset-"));
  const projectDir = join(root, "project");
  const mock = createMockPluginContext(root, projectDir);
  const presetFilePath = join(projectDir, ".opencode", "copied-from-another-project.leak-guard.json");

  try {
    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: root } });
    const cleanup = await (
      plugin as unknown as { setup: (c: unknown) => Promise<(() => Promise<void>) | void> }
    ).setup(mock.ctx);

    try {
      const rpc = mock.getRpc();
      // A preset file copied under a name that does not match its id's slug.
      mkdirSync(join(projectDir, ".opencode"), { recursive: true });
      writeFileSync(
        presetFilePath,
        JSON.stringify({ id: "custom:weird", name: "Weird", config: { webfetch: { mode: "block" } } }),
      );

      const deleted = (await rpc.deleteCustomPreset({ id: "custom:weird", directories: [projectDir] })) as LeakGuardActionResult;
      assert.equal(deleted.ok, true);
      assert.match(deleted.message, /Weird/);
      assert.equal(existsSync(presetFilePath), false);
    } finally {
      await cleanup?.();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
