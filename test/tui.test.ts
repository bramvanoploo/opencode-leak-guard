import assert from "node:assert/strict";
import test from "node:test";

import tuiPlugin from "../src/tui.js";

type Command = { id: string; run: () => Promise<void> };
type Toast = { variant?: string; title?: string; message: string };
type Alert = { title: string; message: string };
type SelectOpts = { title?: string; options?: Array<{ title: string; value: string }> };

const OK = { ok: true, message: "done" };

function makeTui(rpcImpl: Record<string, (input: unknown) => Promise<unknown>>) {
  const toasts: Toast[] = [];
  const alerts: Alert[] = [];
  const selectCalls: SelectOpts[] = [];
  const rpcCalls: Array<{ method: string; input: unknown }> = [];
  let selectImpl: (opts: SelectOpts) => Promise<string | undefined> = async () => undefined;
  let commands: Command[] = [];

  const wrapped: Record<string, (input: unknown) => Promise<unknown>> = {};
  for (const [method, fn] of Object.entries(rpcImpl)) {
    wrapped[method] = async (input: unknown) => {
      rpcCalls.push({ method, input });
      return fn(input);
    };
  }

  const ctx = {
    client: { rpc: () => wrapped },
    keymap: {
      layer: (fn: () => { commands: Command[] }) => {
        commands = fn().commands;
      },
    },
    ui: {
      toast: { show: (t: Toast) => toasts.push(t) },
      dialog: {
        alert: async (a: Alert) => {
          alerts.push(a);
        },
        select: async (opts: SelectOpts) => {
          selectCalls.push(opts);
          return selectImpl(opts);
        },
      },
    },
  };

  return {
    toasts,
    alerts,
    selectCalls,
    rpcCalls,
    setSelect: (fn: (opts: SelectOpts) => Promise<string | undefined>) => {
      selectImpl = fn;
    },
    setup: async (): Promise<Command[]> => {
      await (tuiPlugin as unknown as { setup: (c: unknown) => Promise<void> }).setup(ctx);
      return commands;
    },
  };
}

function companion(id: "opencode-sandbox" | "opencode-mcp-sandbox", extra: Record<string, unknown> = {}) {
  return {
    id,
    packageName: `@bramvanoploo/${id}`,
    title: id,
    summary: "",
    recommendation: "rec",
    repoUrl: "",
    npmUrl: "",
    installed: false,
    active: false,
    pendingRestart: false,
    ...extra,
  };
}

function statusPayload(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    configPath: "/cfg/leak-guard.json",
    projectConfigPath: "/proj/.opencode/leak-guard.json",
    auditLogPath: "/cfg/audit.jsonl",
    warnings: [],
    config: {
      preset: "balanced",
      websearch: { mode: "block" },
      webfetch: { mode: "block" },
      references: { mode: "allowlist" },
      integrations: { disabledIds: [] },
      mcp: { disabledIds: [] },
      push: { mode: "redact" },
      llmGuard: { secretScan: "redact", localOnly: true },
    },
    audit: { highCount: 0, mediumCount: 0, infoCount: 0, findings: [] },
    companions: [],
    ...overrides,
  };
}

test("tui: every command surfaces RPC failures as an error toast", async () => {
  const boom = async (): Promise<never> => {
    throw new Error("boom");
  };
  const t = makeTui({
    status: boom,
    installCompanion: boom,
    checkUpdates: boom,
    updatePlugin: boom,
    applyHardening: boom,
    applyPreset: boom,
    setEnabled: boom,
    logs: boom,
  });
  t.setSelect(async () => "balanced");
  const commands = await t.setup();
  assert.equal(commands.length, 7);

  for (const cmd of commands) await cmd.run();

  assert.equal(t.toasts.length, 7);
  for (const toast of t.toasts) {
    assert.equal(toast.variant, "error");
    assert.equal(toast.title, "Leak Guard");
    assert.match(toast.message, /^Failed: boom$/);
  }
});

test("tui: status alert renders every companion state and audit findings", async () => {
  const t = makeTui({
    status: async () =>
      statusPayload({
        enabled: false,
        config: { ...statusPayload().config, preset: null },
        companions: [
          companion("opencode-sandbox", { failedError: "spawn ENOENT" }),
          companion("opencode-sandbox", { installed: true, pendingRestart: true }),
          companion("opencode-sandbox", { installed: true }),
          companion("opencode-mcp-sandbox"),
        ],
        audit: {
          highCount: 1,
          mediumCount: 0,
          infoCount: 0,
          findings: [
            { severity: "high", key: "share", message: "sharing is enabled" },
          ],
        },
      }),
  });
  const commands = await t.setup();

  await commands.find((c) => c.id === "leak-guard.status")!.run();

  assert.equal(t.alerts.length, 1);
  const msg = t.alerts[0]!.message;
  assert.equal(t.alerts[0]!.title, "Leak Guard Status & Audit");
  assert.match(msg, /Enabled: NO \(preset: custom\)/);
  assert.match(msg, /- opencode-sandbox: FAILED \(spawn ENOENT\)/);
  assert.match(msg, /installed \(restart OpenCode\)/);
  assert.match(msg, /- opencode-sandbox: installed/);
  assert.match(msg, /NOT INSTALLED — strongly recommended/);
  assert.match(msg, /opencode\.json Audit: 1 high, 0 medium, 0 info/);
  assert.match(msg, /- \[HIGH\] share: sharing is enabled/);
});

test("tui: install-companions skips the dialog when everything is installed", async () => {
  const t = makeTui({
    status: async () =>
      statusPayload({
        companions: [companion("opencode-sandbox", { installed: true }), companion("opencode-mcp-sandbox", { installed: true })],
      }),
    installCompanion: async () => OK,
  });
  const commands = await t.setup();

  await commands.find((c) => c.id === "leak-guard.install-companions")!.run();

  assert.equal(t.selectCalls.length, 0);
  assert.equal(t.rpcCalls.length, 1);
  assert.deepEqual(t.toasts, [
    { variant: "success", title: "Leak Guard", message: "Both companion sandbox plugins are already installed." },
  ]);
});

test("tui: install-companions offers 'all' only when multiple are missing, and honours cancellation", async () => {
  const installCompanion = async (input: unknown) => {
    assert.deepEqual(input, { id: "opencode-mcp-sandbox" });
    return { ok: false, message: "install failed" };
  };
  const t = makeTui({
    status: async () => statusPayload({ companions: [companion("opencode-mcp-sandbox")] }),
    installCompanion,
  });
  t.setSelect(async () => undefined); // cancelled
  const commands = await t.setup();
  const cmd = commands.find((c) => c.id === "leak-guard.install-companions")!;

  await cmd.run();
  assert.equal(t.rpcCalls.filter((c) => c.method === "installCompanion").length, 0);
  assert.equal(t.toasts.length, 0);
  // Exactly one missing → no "Install both" option.
  assert.equal(t.selectCalls[0]!.options!.length, 1);
  assert.equal(t.selectCalls[0]!.options![0]!.value, "opencode-mcp-sandbox");

  t.setSelect(async () => "opencode-mcp-sandbox");
  await cmd.run();
  assert.deepEqual(t.toasts, [
    { variant: "error", title: "Leak Guard", message: "install failed" },
  ]);

  // Two missing → the "all" option is offered first.
  const t2 = makeTui({
    status: async () => statusPayload({ companions: [companion("opencode-sandbox"), companion("opencode-mcp-sandbox")] }),
    installCompanion: async () => OK,
  });
  t2.setSelect(async () => "all");
  const commands2 = await t2.setup();
  await commands2.find((c) => c.id === "leak-guard.install-companions")!.run();
  assert.equal(t2.selectCalls[0]!.options![0]!.value, "all");
  assert.deepEqual(t2.rpcCalls.at(-1), { method: "installCompanion", input: { id: "all" } });
  assert.equal(t2.toasts[0]!.variant, "success");
});

test("tui: preset and toggle commands call the right RPC with the right input", async () => {
  const t = makeTui({
    status: async () => statusPayload({ enabled: true }),
    applyPreset: async (input) => {
      assert.deepEqual(input, { preset: "lockdown" });
      return OK;
    },
    setEnabled: async (input) => {
      assert.deepEqual(input, { enabled: false });
      return OK;
    },
  });
  t.setSelect(async () => "lockdown");
  const commands = await t.setup();

  await commands.find((c) => c.id === "leak-guard.preset")!.run();
  await commands.find((c) => c.id === "leak-guard.toggle")!.run();

  assert.equal(t.selectCalls.length, 1);
  assert.equal(t.selectCalls[0]!.title, "Select Leak Guard Preset");
  assert.deepEqual(t.toasts.map((x) => x.message), ["done", "done"]);
  assert.ok(t.toasts.every((x) => x.variant === "success"));
});

test("tui: logs alert distinguishes an empty log from rendered entries", async () => {
  let empty = true;
  const t = makeTui({
    logs: async (input) => {
      assert.deepEqual(input, { filter: "all" });
      return empty
        ? { ok: true, logPath: "/cfg/audit.jsonl", sizeBytes: 0, blockedCount: 0, redactedCount: 0, allowedCount: 0, entries: [] }
        : {
            ok: true,
            logPath: "/cfg/audit.jsonl",
            sizeBytes: 120,
            blockedCount: 1,
            redactedCount: 1,
            allowedCount: 0,
            entries: [
              { ts: "2026-01-02T03:04:05.000Z", category: "websearch", outcome: "blocked", target: "q=secret", reason: "policy" },
              { ts: "2026-01-02T03:05:05.000Z", category: "push", outcome: "redacted", target: "title", reason: "credential scrubbed" },
            ],
          };
    },
  });
  const commands = await t.setup();
  const cmd = commands.find((c) => c.id === "leak-guard.logs")!;

  await cmd.run();
  assert.equal(t.alerts[0]!.title, "Leak Guard Activity Log (0 blocked, 0 redacted)");
  assert.equal(t.alerts[0]!.message, "No log entries yet (/cfg/audit.jsonl).");

  empty = false;
  await cmd.run();
  assert.equal(t.alerts[1]!.title, "Leak Guard Activity Log (1 blocked, 1 redacted)");
  assert.match(t.alerts[1]!.message, /\[2026-01-02 03:04:05\] \[BLOCKED\] \(websearch\) q=secret — policy/);
  assert.match(t.alerts[1]!.message, /\[2026-01-02 03:05:05\] \[REDACTED\] \(push\) title — credential scrubbed/);
});