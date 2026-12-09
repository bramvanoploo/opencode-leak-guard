import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createDefaultConfig, type LeakGuardConfig } from "../src/config.js";
import type { LeakGuardStatusPayload } from "../src/rpc.js";

const require = createRequire(import.meta.url);

interface MockGuiTokens {
  SettingsPageToken: { id: string };
  CommandToken: { id: string };
  ComposerPillToken: { id: string };
  TitlebarItemToken: { id: string };
  StyleToken: { id: string };
}

function createMockUi(rendered?: Array<{ ui: string; props: Record<string, unknown> }>) {
  const uiComp = (name: string) => (props: Record<string, unknown>) => {
    rendered?.push({ ui: name, props });
    if (typeof props.children === "function") (props.children as () => unknown)();
    return { ui: name, props };
  };
  return {
    SettingsLayout: uiComp("SettingsLayout"),
    SettingsSection: uiComp("SettingsSection"),
    SettingsRow: uiComp("SettingsRow"),
    Button: uiComp("Button"),
    Icon: uiComp("Icon"),
    IconButton: uiComp("IconButton"),
    Tooltip: uiComp("Tooltip"),
    Switch: uiComp("Switch"),
    TextInput: uiComp("TextInput"),
    Code: uiComp("Code"),
  };
}

async function withMockedGuiModule(
  fn: (
    loadGui: () => { default: { setup: (ctx: unknown) => void } },
    tokens: MockGuiTokens,
  ) => Promise<void>,
) {
  const Module = require("node:module");
  const originalLoad = Module._load;

  const tokens: MockGuiTokens = {
    SettingsPageToken: { id: "SettingsPage" },
    CommandToken: { id: "Command" },
    ComposerPillToken: { id: "ComposerPill" },
    TitlebarItemToken: { id: "TitlebarItem" },
    StyleToken: { id: "Style" },
  };

  Module._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "@opencode/plugin/rpc") {
      return { Rpc: { define: (def: unknown) => def } };
    }
    if (request === "@opencode/plugin/gui") {
      return {
        Plugin: { define: (def: unknown) => def },
        SettingsPage: tokens.SettingsPageToken,
        Command: tokens.CommandToken,
        ComposerPill: tokens.ComposerPillToken,
        TitlebarItem: tokens.TitlebarItemToken,
        Style: tokens.StyleToken,
      };
    }
    if (request === "solid-js/web") {
      const createMockNode = (html?: string): Record<string, unknown> => {
        const children: unknown[] = [];
        const style: Record<string, unknown> = {
          setProperty: (k: string, v: string) => {
            style[k] = v;
          },
          removeProperty: (k: string) => {
            delete style[k];
          },
        };
        const node: Record<string, unknown> = {
          nodeType: 1,
          ...(html !== undefined ? { html } : {}),
          children,
          style,
          setAttribute: () => {},
          removeAttribute: () => {},
          addEventListener: () => {},
        };
        let firstChildNode: Record<string, unknown> | undefined;
        let nextSiblingNode: Record<string, unknown> | undefined;
        Object.defineProperty(node, "firstChild", {
          get: () => {
            if (!firstChildNode) {
              firstChildNode = createMockNode();
              children.push(firstChildNode);
            }
            return firstChildNode;
          },
        });
        Object.defineProperty(node, "nextSibling", {
          get: () => {
            if (!nextSiblingNode) {
              nextSiblingNode = createMockNode();
              children.push(nextSiblingNode);
            }
            return nextSiblingNode;
          },
        });
        return node;
      };
      return {
        template: (html: string) => () => createMockNode(html),
        createComponent: (Comp: (p: Record<string, unknown>) => unknown, props: Record<string, unknown>) =>
          typeof Comp === "function" ? Comp(props) : { Comp, props },
        insert: (parentNode: unknown, accessor: unknown) => {
          const val = typeof accessor === "function" ? (accessor as () => unknown)() : accessor;
          if (
            parentNode &&
            typeof parentNode === "object" &&
            Array.isArray((parentNode as { children?: unknown[] }).children)
          ) {
            (parentNode as { children: unknown[] }).children.push(val);
          }
          return parentNode;
        },
        memo: (fnArg: () => unknown) => fnArg,
        delegateEvents: () => {},
        effect: (fnArg: (prev?: unknown) => unknown, init?: unknown) => fnArg(init ?? {}),
        style: (el: unknown, val: unknown) => {
          if (el && typeof el === "object" && "style" in el && val && typeof val === "object") {
            Object.assign((el as { style: Record<string, unknown> }).style, val);
          }
          return val;
        },
        setStyleProperty: () => {},
        setAttribute: () => {},
        addEventListener: () => {},
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  const loadGui = () => {
    const guiPath = join(process.cwd(), "dist", "gui-experimental.cjs");
    delete require.cache[guiPath];
    return require(guiPath) as { default: { setup: (ctx: unknown) => void } };
  };

  try {
    await fn(loadGui, tokens);
  } finally {
    Module._load = originalLoad;
  }
}

function createHarness(
  options: {
    statusImpl?: () => Promise<LeakGuardStatusPayload>;
    sessions?: { current?: () => unknown; list?: () => unknown[] };
  } = {},
) {
  const statusPayload: LeakGuardStatusPayload = {
    enabled: true,
    configPath: "/tmp/leak-guard.json",
    projectConfigPath: "/proj/.opencode/leak-guard.json",
    auditLogPath: "/tmp/leak-guard-audit.jsonl",
    warnings: [],
    config: createDefaultConfig(),
    audit: {
      globalConfigPath: "/tmp/opencode.json",
      projectConfigPath: "/proj/opencode.json",
      globalExists: true,
      projectExists: false,
      findings: [],
      highCount: 0,
      mediumCount: 0,
      infoCount: 0,
    },
    companions: [],
  };
  const launched: string[] = [];
  const toasts: Array<{ description?: string; variant?: string }> = [];
  const rpcCalls: string[] = [];
  // Per-call routing options (the 2nd RPC argument) so tests can assert which
  // directory each call targets — the client half of multi-instance RPC routing.
  const rpcOptsCalls: Array<{ method: string; args?: unknown; opts?: unknown }> = [];
  const record = (method: string, args?: unknown, opts?: unknown) => {
    rpcCalls.push(method);
    rpcOptsCalls.push({ method, args, opts });
  };
  const renderedUi: Array<{ ui: string; props: Record<string, unknown> }> = [];
  const addedSettingsPages: Array<{ title: string; render: () => unknown }> = [];
  const addedCommands: Array<{ id: string; run: () => void }> = [];
  const addedPills: Array<{ id: string; show: (input: unknown) => unknown }> = [];
  const addedTitlebarItems: Array<() => unknown> = [];

  const rpcProxy = {
    status:
      options.statusImpl ??
      (async (_input: unknown, opts?: unknown) => {
        record("status", _input, opts);
        return statusPayload;
      }),
    logs: async (_input: unknown, opts?: unknown) => {
      record("logs", _input, opts);
      return {
        ok: true,
        logPath: statusPayload.auditLogPath,
        sizeBytes: 0,
        blockedCount: 0,
        redactedCount: 0,
        allowedCount: 0,
        entries: [],
      };
    },
    setEnabled: async (args: { enabled: boolean }, opts?: unknown) => {
      record("setEnabled", args, opts);
      statusPayload.enabled = args.enabled;
      statusPayload.config.enabled = args.enabled;
      return { ok: true, message: "Updated", status: statusPayload };
    },
    applyHardening: async (_input: unknown, opts?: unknown) => {
      record("applyHardening", _input, opts);
      return { ok: true, message: "Hardened", status: statusPayload };
    },
    applyPreset: async (args: { preset: LeakGuardConfig["preset"] }, opts?: unknown) => {
      record(`applyPreset:${args.preset}`, args, opts);
      statusPayload.config.preset = args.preset;
      return { ok: true, message: "Preset applied", status: statusPayload };
    },
    clearLogs: async (_input: unknown, opts?: unknown) => {
      record("clearLogs", _input, opts);
      return { ok: true, message: "Cleared", status: statusPayload };
    },
    updateConfig: async (
      args: { config: LeakGuardConfig; scope?: "global" | "project"; resetAll?: boolean },
      opts?: unknown,
    ) => {
      record("updateConfig", args, opts);
      statusPayload.config = args.config;
      return { ok: true, message: "Saved", status: statusPayload };
    },
  };

  const buildCtx = (tokens: MockGuiTokens) => ({
    id: "opencode-leak-guard",
    signal: { aborted: false },
    appearance: { font: () => "monospace" },
    sessions: options.sessions ?? { current: () => ({ directory: "/proj" }) },
    desktop: {
      launch: async (path: string) => {
        launched.push(path);
      },
    },
    system: { copy: async () => {}, openExternal: async () => {} },
    layout: { settings: () => {} },
    toast: { show: (opts: { description?: string; variant?: string }) => toasts.push(opts) },
    client: { rpc: () => rpcProxy },
    ui: createMockUi(renderedUi),
    add: (token: unknown, item: unknown) => {
      if (token === tokens.SettingsPageToken) addedSettingsPages.push(item as (typeof addedSettingsPages)[number]);
      if (token === tokens.CommandToken) addedCommands.push(item as (typeof addedCommands)[number]);
      if (token === tokens.ComposerPillToken) addedPills.push(item as (typeof addedPills)[number]);
      if (token === tokens.TitlebarItemToken) addedTitlebarItems.push(item as (typeof addedTitlebarItems)[number]);
    },
  });

  return {
    statusPayload,
    launched,
    toasts,
    rpcCalls,
    rpcOptsCalls,
    renderedUi,
    addedSettingsPages,
    addedCommands,
    addedPills,
    addedTitlebarItems,
    buildCtx,
  };
}

describe("gui bundle", () => {
  it("renders redesigned SettingsPage sections, presets, rule editors, and opens leak-guard.json", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      mod.default.setup(h.buildCtx(tokens));

      await new Promise((r) => setTimeout(r, 15));

      assert.equal(h.addedSettingsPages.length, 1);
      assert.equal(h.addedSettingsPages[0]?.title, "Leak Guard");
      assert.equal(h.addedCommands.length, 2);
      assert.equal(h.addedPills.length, 1);
      assert.equal(h.addedTitlebarItems.length, 1);

      const tree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(tree.includes("Data Leak Rules"));
      assert.ok(tree.includes("AI Privacy & Secret Scanning"));
      assert.ok(tree.includes("OpenCode Security Check"));
      assert.ok(tree.includes("Display & Controls"));
      assert.ok(tree.includes('"font-family":"monospace"'));

      const localOnlySwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Local-only AI models",
      );
      assert.ok(localOnlySwitch);

      const openConfigBtn = h.renderedUi.find(
        (c) => c.ui === "Button" && c.props.children === "Open leak-guard.json",
      );
      assert.ok(openConfigBtn);
      (openConfigBtn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 5));
      assert.deepEqual(h.launched, ["/tmp/leak-guard.json"]);

      // Verify enable switch toggles Leak Guard cleanly
      const enableSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Enable Leak Guard",
      );
      assert.ok(enableSwitch);
      (enableSwitch.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.rpcCalls.includes("setEnabled"));
      assert.equal(h.statusPayload.enabled, false);
    });
  });

  it("shows Partially protected hero badge when audit-only or secret scanning is off", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.config.preset = "audit-only";
      h.statusPayload.config.llmGuard.secretScan = "off";
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const tree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(tree.includes("Partially protected"));
      assert.ok(!tree.includes('"label":"Protected"'));
    });
  });

  it("RuleListEditor merges multi-entry paste and skips duplicates", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      h.addedSettingsPages[0]!.render();

      const input = h.renderedUi.find(
        (c) => c.ui === "TextInput" && c.props.label === "Add Blocked websites (WebFetch)",
      );
      assert.ok(input);
      const addButton = h.renderedUi
        .slice(h.renderedUi.indexOf(input))
        .find((c) => c.ui === "Button" && c.props.children === "Add");
      assert.ok(addButton);

      (input.props.onInput as (value: string) => void)("a.com, b.com");
      (addButton.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));

      const saved = h.statusPayload.config.webfetch.deniedDomains;
      assert.ok(saved.includes("a.com"));
      assert.ok(saved.includes("b.com"));
      const updatesAfterFirst = h.rpcCalls.filter((c) => c === "updateConfig").length;
      assert.equal(updatesAfterFirst, 1);

      // Pasting an entry that already exists must not trigger another save.
      (input.props.onInput as (value: string) => void)("a.com");
      (addButton.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(h.rpcCalls.filter((c) => c === "updateConfig").length, updatesAfterFirst);
    });
  });

  it("ignores config edits before the first status load", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness({ statusImpl: () => new Promise<LeakGuardStatusPayload>(() => {}) });
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      h.addedSettingsPages[0]!.render();

      const bubbleSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Show prompt bubble",
      );
      assert.ok(bubbleSwitch);
      (bubbleSwitch.props.onChange as (checked: boolean) => void)(true);
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(!h.rpcCalls.includes("updateConfig"));
    });
  });

  it("validates Approved private AI servers, triggers Apply Hardened Config, and syncs ComposerPill & TitlebarItem", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.config.llmGuard.localOnly = true;
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      h.addedSettingsPages[0]!.render();

      // Invalid private AI server URL must show error toast and skip updateConfig
      const endpointInput = h.renderedUi.find(
        (c) => c.ui === "TextInput" && c.props.label === "Add Approved private AI servers",
      );
      assert.ok(endpointInput);
      const addEndpointBtn = h.renderedUi
        .slice(h.renderedUi.indexOf(endpointInput))
        .find((c) => c.ui === "Button" && c.props.children === "Add");
      assert.ok(addEndpointBtn);

      (endpointInput.props.onInput as (v: string) => void)("ftp://bad-host");
      (addEndpointBtn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(h.rpcCalls.filter((c) => c === "updateConfig").length, 0);
      assert.ok(h.toasts.some((t) => t.variant === "error" && t.description?.includes("Invalid endpoint URL")));

      // Valid private AI server URL must save
      (endpointInput.props.onInput as (v: string) => void)("http://localhost:11434");
      (addEndpointBtn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.statusPayload.config.llmGuard.allowedBaseUrls.includes("http://localhost:11434"));

      // Apply Hardened Config button invokes applyHardening RPC
      const hardenBtn = h.renderedUi.find(
        (c) => c.ui === "Button" && c.props.children === "Apply Hardened Config",
      );
      assert.ok(hardenBtn);
      (hardenBtn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.rpcCalls.includes("applyHardening"));

      // ComposerPill and TitlebarItem reflect protection state
      const pillActive = h.addedPills[0]!.show({}) as { label: string; tone: string };
      assert.equal(pillActive.label, "Leak Guard");
      assert.equal(pillActive.tone, "success");
      const titlebarActive = h.addedTitlebarItems[0]!() as { label: string };
      assert.equal(titlebarActive.label, "Leak Guard active");

      h.statusPayload.config.preset = "audit-only";
      const pillPartial = h.addedPills[0]!.show({}) as { label: string; tone: string };
      assert.equal(pillPartial.label, "Leak Guard (partial)");
      assert.equal(pillPartial.tone, "warning");
      const titlebarPartial = h.addedTitlebarItems[0]!() as { label: string };
      assert.equal(titlebarPartial.label, "Leak Guard warnings (partial)");
    });
  });

  it("project tab renders the project view and hides global-only sections", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      // One companion makes "OpenCode Security Suite" render on the Global tab, so
      // hiding it on the project tab proves the isProjectTab() gate, not an empty list.
      h.statusPayload.companions = [
        {
          id: "opencode-sandbox",
          packageName: "@bramvanoploo/opencode-sandbox",
          title: "opencode-sandbox",
          summary: "OS-level sandboxing for file tools, shell commands, and web fetches.",
          recommendation: "Recommended alongside Leak Guard.",
          repoUrl: "https://github.com/bramvanoploo/opencode-sandbox",
          npmUrl: "https://www.npmjs.com/package/@bramvanoploo/opencode-sandbox",
          installed: false,
          active: false,
          pendingRestart: false,
        },
      ];
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      // Global tab shows every section, including the suite.
      const globalTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(globalTree.includes("Data Leak Rules"));
      assert.ok(globalTree.includes("Display & Controls"));
      assert.ok(globalTree.includes("OpenCode Security Suite"));
      assert.ok(globalTree.includes("Links"));

      // Switch to the current project tab through the ComposerPill row.
      const pill = h.addedPills[0]!.show({}) as { rows: Array<{ id: string; run?: () => void }> };
      const projectRow = pill.rows.find((r) => r.id === "project-settings");
      assert.ok(projectRow?.run);
      projectRow.run();
      await new Promise((r) => setTimeout(r, 15));

      // Project tab keeps Data Leak Rules (proves the body rendered, not the loading
      // state) but drops the global-only sections.
      const projectTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(projectTree.includes("Data Leak Rules"));
      assert.ok(!projectTree.includes("Display & Controls"));
      assert.ok(!projectTree.includes("OpenCode Security Suite"));
      assert.ok(!projectTree.includes("Links"));
    });
  });

  it("routes project-tab RPC to the project directory and keeps global-only RPC on the session directory", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      // The session is rooted at /proj but its project worktree is /proj-worktree, so
      // the project tab's directory differs from the raw session directory — that is
      // what makes the routing assertion meaningful.
      const h = createHarness({
        sessions: {
          current: () => ({
            directory: "/proj",
            listedProject: { worktree: "/proj-worktree", name: "proj-worktree" },
          }),
        },
      });
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const lastCall = (method: string) => {
        const call = [...h.rpcOptsCalls].reverse().find((c) => c.method === method);
        assert.ok(call);
        return call;
      };
      const blockedEditor = () => {
        const inputs = h.renderedUi.filter(
          (c) => c.ui === "TextInput" && c.props.label === "Add Blocked websites (WebFetch)",
        );
        const input = inputs[inputs.length - 1];
        assert.ok(input);
        const addButton = h.renderedUi
          .slice(h.renderedUi.indexOf(input) + 1)
          .find((c) => c.ui === "Button" && c.props.children === "Add");
        assert.ok(addButton);
        return { input, addButton };
      };

      // Global tab: a saved field targets the session directory with scope "global".
      h.addedSettingsPages[0]!.render();
      const globalEditor = blockedEditor();
      (globalEditor.input.props.onInput as (v: string) => void)("global.example");
      (globalEditor.addButton.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      const globalSave = lastCall("updateConfig");
      assert.deepEqual(globalSave.opts, { location: { directory: "/proj" } });
      assert.equal((globalSave.args as { scope?: string }).scope, "global");

      // Switch to the current project tab via the ComposerPill row.
      const pill = h.addedPills[0]!.show({}) as { rows: Array<{ id: string; run?: () => void }> };
      pill.rows.find((r) => r.id === "project-settings")!.run?.();
      await new Promise((r) => setTimeout(r, 15));

      // Project tab: a saved field targets the project worktree directory, scope "project".
      h.addedSettingsPages[0]!.render();
      const projectEditor = blockedEditor();
      (projectEditor.input.props.onInput as (v: string) => void)("project.example");
      (projectEditor.addButton.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      const projectSave = lastCall("updateConfig");
      assert.deepEqual(projectSave.opts, { location: { directory: "/proj-worktree" } });
      assert.equal((projectSave.args as { scope?: string }).scope, "project");

      // Global-only RPC stays on the session directory even on a project tab.
      const freshPill = h.addedPills[0]!.show({}) as { rows: Array<{ id: string; run?: () => void }> };
      freshPill.rows.find((r) => r.id === "toggle")!.run?.();
      await new Promise((r) => setTimeout(r, 10));
      const toggle = lastCall("setEnabled");
      assert.deepEqual(toggle.opts, { location: { directory: "/proj" } });
    });
  });
});
