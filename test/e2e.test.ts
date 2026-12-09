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

test("E2E: project overrides tighten global, weakening saves are honest no-ops, resetAll clears", async () => {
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

    // 2. A weakening attempt stores nothing, says so honestly, and creates no file.
    const st1 = (await rpc.status({})) as LeakGuardStatusPayload;
    const weakened = {
      ...st1.config,
      enabled: false,
      webfetch: { ...st1.config.webfetch, mode: "allow" as const, blockPrivateIps: false },
      llmGuard: { ...st1.config.llmGuard, secretScan: "off" as const },
    };
    const noOp = (await rpc.updateConfig({ config: weakened, scope: "project" })) as LeakGuardActionResult;
    assert.equal(noOp.ok, true);
    assert.match(noOp.message, /No project changes saved/i);
    assert.equal(existsSync(projectConfigPath), false);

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
    assert.deepEqual(projFile.webfetch, { deniedDomains: ["extra.example"], maxRedirects: 2 });
    assert.deepEqual(
      [...(saved.status.projectOverrideKeys ?? [])].sort(),
      ["webfetch.deniedDomains", "webfetch.maxRedirects"],
    );
    assert.equal(saved.status.projectConfigExists, true);
    // The effective merged config sees the union and the stricter redirect cap.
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

    // 5. setEnabled is global-only: it persists to the global file, never the project file.
    const paused = (await rpc.setEnabled({ enabled: false })) as LeakGuardActionResult;
    assert.equal(paused.ok, true);
    assert.equal(paused.status.enabled, false);
    const globalSaved = JSON.parse(readFileSync(mock.globalConfigPath, "utf8")) as { enabled?: boolean };
    assert.equal(globalSaved.enabled, false);
    assert.equal(readFileSync(projectConfigPath, "utf8"), "{}\n");

    await cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("E2E: project scope warns when it tries to remove global union entries", async () => {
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

    // A project draft that drops the global entry while adding a real tightening.
    const st = (await rpc.status({})) as LeakGuardStatusPayload;
    const dropping = (await rpc.updateConfig({
      config: {
        ...st.config,
        webfetch: { ...st.config.webfetch, deniedDomains: [], maxRedirects: 2 },
      },
      scope: "project",
    })) as LeakGuardActionResult;
    assert.equal(dropping.ok, true);
    assert.match(dropping.message, /cannot remove global entries from webfetch\.deniedDomains/i);
    // The tightening is saved; the dropped global entry is never written.
    const projFile = JSON.parse(readFileSync(projectConfigPath, "utf8")) as {
      webfetch?: Record<string, unknown>;
    };
    assert.deepEqual(projFile.webfetch, { maxRedirects: 2 });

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

    // Each project file holds only its own override and never the other's.
    const projAPath = join(dirA, ".opencode", "leak-guard.json");
    const projBPath = join(dirB, ".opencode", "leak-guard.json");
    assert.equal(existsSync(projAPath), true);
    assert.equal(existsSync(projBPath), true);
    const projA = JSON.parse(readFileSync(projAPath, "utf8")) as { webfetch?: { deniedDomains?: string[] } };
    const projB = JSON.parse(readFileSync(projBPath, "utf8")) as { webfetch?: { deniedDomains?: string[] } };
    assert.deepEqual(projA.webfetch?.deniedDomains, ["a.example"]);
    assert.deepEqual(projB.webfetch?.deniedDomains, ["b.example"]);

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
