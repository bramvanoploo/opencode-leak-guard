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

/** Raw DOM listeners attached through solid-js/web's module-level addEventListener. */
interface RawClick {
  el: unknown;
  handler: (e?: unknown) => void;
}

/** Recursively collect the text nodes under a mock element so we can match section titles. */
function collectText(node: unknown): string {
  if (typeof node === "string") return node;
  if (node && typeof node === "object") {
    const children = (node as { children?: unknown }).children;
    if (Array.isArray(children)) return children.map(collectText).join(" ");
  }
  return "";
}

/** Click the tab button (section sub-tab or any raw <button>) whose subtree contains `titleText`. */
function clickSectionTitle(rawClicks: RawClick[], titleText: string) {
  const entry = rawClicks.find((rc) => collectText(rc.el).includes(titleText));
  assert.ok(entry, `expected a clickable section title containing "${titleText}"`);
  entry.handler();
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
    rawClicks: RawClick[],
    clickDelegates: RawClick[],
  ) => Promise<void>,
) {
  const rawClicks: RawClick[] = [];
  // Solid compiles onClick on plain elements two ways: property-access handlers
  // use addEventListener, inline closures use a delegated `el.$$click`. Both are
  // recorded in rawClicks; clickDelegates keeps only the delegated ones for tests
  // that need to tell them apart.
  const clickDelegates: RawClick[] = [];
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
        const attrs: Record<string, string> = {};
        const node: Record<string, unknown> = {
          nodeType: 1,
          ...(html !== undefined ? { html } : {}),
          children,
          style,
          attrs,
          setAttribute: (k: string, v: string) => {
            attrs[k] = String(v);
          },
          removeAttribute: (k: string) => {
            delete attrs[k];
          },
          addEventListener: () => {},
        };
        let delegatedClick: ((e?: unknown) => void) | undefined;
        Object.defineProperty(node, "$$click", {
          get: () => delegatedClick,
          set: (fn: (e?: unknown) => void) => {
            delegatedClick = fn;
            if (fn) {
              clickDelegates.push({ el: node, handler: fn });
              rawClicks.push({ el: node, handler: fn });
            }
          },
          configurable: true,
        });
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
        setAttribute: (el: unknown, name: string, value: unknown) => {
          if (el && typeof el === "object" && "setAttribute" in el) {
            (el as { setAttribute: (k: string, v: string) => void }).setAttribute(name, String(value));
          }
        },
        addEventListener: (el: unknown, type: string, handler: (e?: unknown) => void) => {
          if (type === "click") rawClicks.push({ el, handler });
        },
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
    await fn(loadGui, tokens, rawClicks, clickDelegates);
  } finally {
    Module._load = originalLoad;
  }
}

function createHarness(
  options: {
    statusImpl?: (input?: unknown, opts?: unknown) => Promise<LeakGuardStatusPayload>;
    sessions?: { current?: () => unknown; list?: () => unknown[] };
    projectConfigCount?: number;
    loadProjectConfig?: boolean;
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
  if (options.loadProjectConfig !== undefined) {
    statusPayload.config.loadProjectConfig = options.loadProjectConfig;
  }
  const launched: string[] = [];
  type CapturedToast = {
    title?: string;
    description?: string;
    variant?: string;
    duration?: number;
    actions?: Array<{ label: string; run: () => void }>;
  };
  const toasts: CapturedToast[] = [];
  const rpcCalls: string[] = [];
  // Per-call routing options (the 2nd RPC argument) so tests can assert which
  // directory each call targets — the client half of multi-instance RPC routing.
  const rpcOptsCalls: Array<{ method: string; args?: unknown; opts?: unknown }> = [];
  const record = (method: string, args?: unknown, opts?: unknown) => {
    rpcCalls.push(method);
    rpcOptsCalls.push({ method, args, opts });
  };
  const renderedUi: Array<{ ui: string; props: Record<string, unknown> }> = [];
  const addedSettingsPages: Array<{ title: string; render: (input?: { target?: string }) => unknown }> = [];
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
    saveCustomPreset: async (args: { name: string; config?: LeakGuardConfig; scope?: "global" | "project" }, opts?: unknown) => {
      record("saveCustomPreset", args, opts);
      return { ok: true, message: "Saved", status: statusPayload };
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
    countProjectConfigs: async (args: { directories?: string[] }, opts?: unknown) => {
      record("countProjectConfigs", args, opts);
      return { count: options.projectConfigCount ?? 0 };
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
    toast: { show: (opts: CapturedToast) => toasts.push(opts) },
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
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      mod.default.setup(h.buildCtx(tokens));

      await new Promise((r) => setTimeout(r, 15));

      assert.equal(h.addedSettingsPages.length, 1);
      assert.equal(h.addedSettingsPages[0]?.title, "Leak Guard");
      assert.equal(h.addedCommands.length, 2);
      assert.equal(h.addedPills.length, 1);
      assert.equal(h.addedTitlebarItems.length, 1);

      // Default render lands on the Settings & Info tab: display settings, suite, links.
      const infoTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      // Static JSX text is serialized inside the mock node's html property with entities encoded
      assert.ok(infoTree.includes("Settings & Info"));
      assert.ok(!infoTree.includes("Enable Leak Guard"));
      assert.ok(!infoTree.includes("Data Leak Rules"));
      assert.ok(infoTree.includes("Display & Controls"));
      assert.ok(infoTree.includes("Links"));
      // The configuration-file path in Display & Controls renders in the mono font.
      assert.ok(infoTree.includes('"font-family":"monospace"'));

      const tree = JSON.stringify(h.addedSettingsPages[0]!.render({ target: "channel-policies" }));
      assert.ok(tree.includes("Data Leak Rules"));
      assert.ok(tree.includes("AI Privacy & Secret Scanning"));
      assert.ok(tree.includes("OpenCode Security Check"));
      assert.ok(!tree.includes("Display & Controls"));

      // AI Privacy is not the default sub-tab; open it to reach the local-only switch.
      // renderedUi is NOT cleared here: the later "Open leak-guard.json" assertion needs the
      // Display & Controls components captured by the info-tab render above.
      clickSectionTitle(rawClicks, "AI Privacy & Secret Scanning");
      // Re-render without a target: the scope tab persists and the clicked sub-tab sticks.
      h.addedSettingsPages[0]!.render();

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

      // The per-scope enable toggle lives in the hero (Global tab after the
      // channel-policies render above); toggling off saves enabled:false with scope "global".
      const enableSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Enable Leak Guard",
      );
      assert.ok(enableSwitch, "enable toggle renders in the Global hero");
      assert.equal(enableSwitch.props.checked, true);
      (enableSwitch.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.rpcCalls.includes("setEnabled"));
      assert.equal(h.statusPayload.enabled, false);
      const setCall = [...h.rpcOptsCalls].reverse().find((c) => c.method === "setEnabled");
      assert.equal((setCall?.args as { scope?: string })?.scope, "global");

      // Search navigation: the enable entry lands on the Global hero, display entries on
      // Settings & Info, rule entries on global.
      const navToggle = JSON.stringify(h.addedSettingsPages[0]!.render({ target: "leak-guard-enabled" }));
      assert.ok(navToggle.includes("Enable Leak Guard"));
      assert.ok(navToggle.includes("Data Leak Rules"));
      assert.ok(!navToggle.includes("Display & Controls"));
      const navDisplay = JSON.stringify(h.addedSettingsPages[0]!.render({ target: "show-bubble" }));
      assert.ok(navDisplay.includes("Display & Controls"));
      assert.ok(!navDisplay.includes("Data Leak Rules"));
      const navGlobal = JSON.stringify(h.addedSettingsPages[0]!.render({ target: "channel-policies" }));
      assert.ok(navGlobal.includes("Data Leak Rules"));
      assert.ok(!navGlobal.includes("Display & Controls"));
    });
  });

  it("shows the right hero protection badge for each preset and secret-scan state", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const render = () => JSON.stringify(h.addedSettingsPages[0]!.render({ target: "channel-policies" }));

      // Audit-only blocks nothing → Unprotected (red).
      h.statusPayload.config.preset = "audit-only";
      h.statusPayload.config.llmGuard.secretScan = "block";
      let tree = render();
      assert.ok(tree.includes("Unprotected"));
      assert.ok(!tree.includes("Partially protected"));

      // Balanced allows guarded web fetches → Partially protected (orange).
      h.statusPayload.config.preset = "balanced";
      tree = render();
      assert.ok(tree.includes("Partially protected"));

      // Maximum lockdown with secret scanning on → Protected (green).
      h.statusPayload.config.preset = "lockdown";
      tree = render();
      assert.ok(tree.includes("Protected"));
      assert.ok(!tree.includes("Partially protected"));

      // Secret scanning off downgrades lockdown to Partially protected.
      h.statusPayload.config.llmGuard.secretScan = "off";
      tree = render();
      assert.ok(tree.includes("Partially protected"));
    });
  });

  it("maps Quick Protection Levels presets to protection-level card colors", async () => {
    await withMockedGuiModule(async (loadGui) => {
      const mod = loadGui() as unknown as {
        presetProtectionTone: (preset: { id: string; config: unknown }) => "safe" | "caution" | "danger";
      };
      assert.strictEqual(typeof mod.presetProtectionTone, "function");
      const tone = mod.presetProtectionTone;

      // Built-ins mirror the hero badge: lockdown=green, balanced=orange, audit-only=red.
      const none = {};
      assert.strictEqual(tone({ id: "lockdown", config: none }), "safe");
      assert.strictEqual(tone({ id: "balanced", config: none }), "caution");
      assert.strictEqual(tone({ id: "audit-only", config: none }), "danger");

      // Custom presets are always orange (caution), regardless of what they block.
      const auditLike = {
        websearch: { mode: "allow" },
        webfetch: { mode: "allow" },
        references: { mode: "allow" },
        integrations: { disabledIds: [] },
        skills: { mode: "allow" },
        push: { mode: "allow" },
        llmGuard: { secretScan: "off", localOnly: false },
      };
      assert.strictEqual(tone({ id: "custom-audit", config: auditLike }), "caution");

      const lockdownLike = {
        ...auditLike,
        webfetch: { mode: "block" },
        llmGuard: { secretScan: "on", localOnly: true },
      };
      assert.strictEqual(tone({ id: "custom-lock", config: lockdownLike }), "caution");

      const partial = { ...auditLike, websearch: { mode: "block" } };
      assert.strictEqual(tone({ id: "custom-partial", config: partial }), "caution");
    });
  });

  it("colors the bubble/header icon and scope toggle rows from the active preset, gray when disabled", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      const pill = () =>
        h.addedPills[0]!.show({}) as {
          label: string;
          tone?: string;
          rows: Array<{ id?: string; tone?: string }>;
        };
      const titlebar = () => h.addedTitlebarItems[0]!() as { label: string };

      // Built-in presets drive the icon color: lockdown=green, balanced=orange, audit-only=red.
      h.statusPayload.config.preset = "lockdown";
      assert.equal(pill().tone, "success");
      assert.equal(titlebar().label, "Leak Guard active");

      h.statusPayload.config.preset = "balanced";
      assert.equal(pill().tone, "warning");
      assert.equal(titlebar().label, "Leak Guard warnings");

      h.statusPayload.config.preset = "audit-only";
      assert.equal(pill().tone, "danger");
      assert.equal(titlebar().label, "Leak Guard (audit only)");

      // Custom presets are always orange.
      const customConfig = { ...createDefaultConfig(), preset: "custom:test" };
      h.statusPayload.config.customPresets = [{ id: "custom:test", name: "Test", config: customConfig }];
      h.statusPayload.config.preset = "custom:test";
      assert.equal(pill().tone, "warning");

      // Both guards disabled → gray icon (no tone), titlebar reports off.
      h.statusPayload.enabled = false;
      h.statusPayload.config.enabled = false;
      h.statusPayload.config.preset = "lockdown";
      assert.equal(pill().tone, undefined);
      assert.equal(titlebar().label, "Leak Guard off");

      // Scope toggle rows reflect their own preset color; gray when that scope is off.
      h.statusPayload.enabled = true;
      h.statusPayload.config.enabled = true;
      h.statusPayload.config.preset = "lockdown";
      h.statusPayload.projectEnabled = true;
      let rows = pill().rows;
      assert.equal(rows.find((r) => r.id === "toggle-project")?.tone, "success");
      assert.equal(rows.find((r) => r.id === "toggle-global")?.tone, "success");

      h.statusPayload.projectEnabled = false;
      rows = pill().rows;
      assert.equal(rows.find((r) => r.id === "toggle-project")?.tone, undefined);
      assert.equal(rows.find((r) => r.id === "toggle-global")?.tone, "success");
    });
  });

  it("project preset trumps global for the bubble/header icon while each toggle keeps its own color", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      // Project merged config is lockdown (project wins); global stays balanced.
      h.statusPayload.config = { ...createDefaultConfig(), preset: "lockdown", enabled: true };
      h.statusPayload.globalConfig = { ...createDefaultConfig(), preset: "balanced", enabled: true };
      h.statusPayload.enabled = true;
      h.statusPayload.projectEnabled = true;
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const pill = () =>
        h.addedPills[0]!.show({}) as {
          tone?: string;
          rows: Array<{ id?: string; tone?: string }>;
        };
      const titlebar = () => h.addedTitlebarItems[0]!() as { label: string };

      // The effective (project) preset drives the bubble/header icon: green, not global's orange.
      assert.equal(pill().tone, "success");
      assert.equal(titlebar().label, "Leak Guard active");

      // Each toggle row keeps its own scope's color: project=lockdown green, global=balanced orange.
      const rows = pill().rows;
      assert.equal(rows.find((r) => r.id === "toggle-project")?.tone, "success");
      assert.equal(rows.find((r) => r.id === "toggle-global")?.tone, "warning");
    });
  });

  it("falls back to the global preset color when the project is off but global is on", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      // Project disabled (merged enabled=false, still lockdown); global on at balanced.
      h.statusPayload.config = { ...createDefaultConfig(), preset: "lockdown", enabled: false };
      h.statusPayload.globalConfig = { ...createDefaultConfig(), preset: "balanced", enabled: true };
      h.statusPayload.enabled = false;
      h.statusPayload.projectEnabled = false;
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const pill = () =>
        h.addedPills[0]!.show({}) as {
          tone?: string;
          rows: Array<{ id?: string; tone?: string }>;
        };
      const titlebar = () => h.addedTitlebarItems[0]!() as { label: string };

      // Global governs when the project is off: balanced => orange, not gray.
      assert.equal(pill().tone, "warning");
      assert.equal(titlebar().label, "Leak Guard warnings");

      // Project toggle stays gray (off); global toggle keeps its own balanced orange.
      const rows = pill().rows;
      assert.equal(rows.find((r) => r.id === "toggle-project")?.tone, undefined);
      assert.equal(rows.find((r) => r.id === "toggle-global")?.tone, "warning");
    });
  });

  it("offers to switch to an identical preset instead of saving a duplicate", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      // Balanced policy, but the selected preset is lockdown: the config differs from the
      // selected preset (so the save button shows) yet is identical to the Balanced preset.
      h.statusPayload.config = { ...createDefaultConfig(), preset: "lockdown" };
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      // Global tab renders the hero with Quick Protection Levels + the save form.
      h.addedSettingsPages[0]!.render({ target: "global" });
      const openBtn = h.renderedUi.find(
        (c) => c.ui === "Button" && c.props.children === "Save current as preset",
      );
      assert.ok(openBtn);
      (openBtn.props.onClick as () => void)();

      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render({ target: "global" });
      const nameInput = h.renderedUi.find(
        (c) => c.ui === "TextInput" && c.props.label === "Custom preset name",
      );
      assert.ok(nameInput);
      (nameInput.props.onInput as (v: string) => void)("My Copy");
      const saveBtn = h.renderedUi.find(
        (c) => c.ui === "Button" && c.props.children === "Save preset",
      );
      assert.ok(saveBtn);
      (saveBtn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 15));

      // Identical config → no saveCustomPreset call, offer to switch instead.
      assert.equal(h.rpcCalls.includes("saveCustomPreset"), false);
      const offer = h.toasts.find((t) => t.description?.includes('matches the "Balanced"'));
      assert.ok(offer);
      const switchAction = offer?.actions?.find((a) => a.label === "Switch to Balanced");
      assert.ok(switchAction);
      switchAction!.run();
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(h.rpcCalls.includes("applyPreset:balanced"));
    });
  });

  it("RuleListEditor merges multi-entry paste and skips duplicates", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      // Data Leak Rules is collapsed by default; expand it to reach the rule editors.
      clickSectionTitle(rawClicks, "Data Leak Rules");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });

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
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness({ statusImpl: () => new Promise<LeakGuardStatusPayload>(() => {}) });
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      h.addedSettingsPages[0]!.render({ target: "show-bubble" });

      const bubbleSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Show prompt bubble",
      );
      assert.ok(bubbleSwitch);
      (bubbleSwitch.props.onChange as (checked: boolean) => void)(true);
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(!h.rpcCalls.includes("updateConfig"));
    });
  });

  it("validates Approved private AI servers and syncs ComposerPill & TitlebarItem", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.config.llmGuard.localOnly = true;
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      h.addedSettingsPages[0]!.render({ target: "ai-privacy" });
      // AI Privacy is collapsed by default; expand it to reach the private-server editor.
      clickSectionTitle(rawClicks, "AI Privacy & Secret Scanning");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render({ target: "ai-privacy" });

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

      // ComposerPill and TitlebarItem reflect protection state
      h.statusPayload.config.preset = "lockdown";
      h.statusPayload.config.llmGuard.secretScan = "block";
      const pillProtected = h.addedPills[0]!.show({}) as { label: string; tone: string };
      assert.equal(pillProtected.label, "Leak Guard");
      assert.equal(pillProtected.tone, "success");
      const titlebarProtected = h.addedTitlebarItems[0]!() as { label: string };
      assert.equal(titlebarProtected.label, "Leak Guard active");

      h.statusPayload.config.preset = "audit-only";
      const pillUnprotected = h.addedPills[0]!.show({}) as { label: string; tone: string };
      assert.equal(pillUnprotected.label, "Leak Guard (audit only)");
      assert.equal(pillUnprotected.tone, "danger");
      const titlebarUnprotected = h.addedTitlebarItems[0]!() as { label: string };
      assert.equal(titlebarUnprotected.label, "Leak Guard (audit only)");
    });
  });

  it("project tab renders the project view and hides the Settings & Info sections", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      // One companion makes "OpenCode Security Suite" render on the Settings & Info
      // tab, so hiding it on the project tab proves the tab gate, not an empty list.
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

      // Settings & Info tab shows display controls, the suite, and links.
      const infoTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(infoTree.includes("Display & Controls"));
      assert.ok(infoTree.includes("OpenCode Security Suite"));
      assert.ok(infoTree.includes("Links"));

      // Global tab keeps the rules but no longer carries the info-tab sections.
      const globalTree = JSON.stringify(h.addedSettingsPages[0]!.render({ target: "channel-policies" }));
      assert.ok(globalTree.includes("Data Leak Rules"));
      assert.ok(!globalTree.includes("Display & Controls"));
      assert.ok(!globalTree.includes("OpenCode Security Suite"));
      assert.ok(!globalTree.includes("Links"));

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

  it("bubble offers per-scope enable/disable toggles", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.projectEnabled = true;
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const pill = h.addedPills[0]!.show({}) as {
        rows: Array<{ id: string; label?: string; detail?: string; tone?: string; run?: () => void }>;
      };
      const projectRow = pill.rows.find((r) => r.id === "toggle-project");
      const globalRow = pill.rows.find((r) => r.id === "toggle-global");
      assert.ok(projectRow, "bubble shows the project enable/disable toggle");
      assert.ok(globalRow, "bubble shows the global enable/disable toggle");
      assert.equal(projectRow!.label, "Turn off Leak Guard for this project");
      assert.equal(projectRow!.detail, "On");
      assert.equal(projectRow!.tone, "warning", "enabled toggle icon takes its scope's preset color");
      assert.equal(globalRow!.label, "Turn off Leak Guard globally");
      assert.equal(globalRow!.detail, "On");
      assert.equal(globalRow!.tone, "warning", "enabled toggle icon takes its scope's preset color");
      const separatorTopIndex = pill.rows.findIndex((r) => r.id === "separator-top");
      assert.ok(separatorTopIndex >= 0, "separator row renders above the toggles");
      assert.ok(
        separatorTopIndex < pill.rows.findIndex((r) => r.id === "toggle-project"),
        "separator-top precedes the toggle rows",
      );

      projectRow!.run?.();
      await new Promise((r) => setTimeout(r, 15));
      const projectCall = [...h.rpcOptsCalls].reverse().find((c) => c.method === "setEnabled");
      assert.ok(projectCall);
      assert.equal((projectCall!.args as any).scope, "project");
      assert.equal((projectCall!.args as any).enabled, false);
      assert.equal((projectCall!.opts as any)?.location?.directory, "/proj");

      // The mock mutated the shared config object; restore the enabled state and
      // re-read the pill so the global toggle sees the enabled state again.
      h.statusPayload.enabled = true;
      h.statusPayload.config.enabled = true;
      const pill2 = h.addedPills[0]!.show({}) as {
        rows: Array<{ id: string; run?: () => void }>;
      };
      pill2.rows.find((r) => r.id === "toggle-global")!.run?.();
      await new Promise((r) => setTimeout(r, 15));
      const globalCall = [...h.rpcOptsCalls].reverse().find((c) => c.method === "setEnabled");
      assert.ok(globalCall);
      assert.equal((globalCall!.args as any).scope, "global");
      assert.equal((globalCall!.args as any).enabled, false);
    });
  });

  it("shows the gray icon state on disabled scope toggles", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      // Disable both scopes before the first status refresh so the bubble renders off.
      h.statusPayload.enabled = false;
      h.statusPayload.config.enabled = false;
      h.statusPayload.projectEnabled = false;
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const pill = h.addedPills[0]!.show({}) as {
        rows: Array<{ id: string; tone?: string; detail?: string }>;
      };
      const projectRow = pill.rows.find((r) => r.id === "toggle-project");
      const globalRow = pill.rows.find((r) => r.id === "toggle-global");
      assert.ok(projectRow, "bubble still shows the project toggle when disabled");
      assert.ok(globalRow, "bubble still shows the global toggle when disabled");
      assert.equal(projectRow!.tone, undefined, "disabled project toggle shows the gray icon");
      assert.equal(projectRow!.detail, "Off");
      assert.equal(globalRow!.tone, undefined, "disabled global toggle shows the gray icon");
      assert.equal(globalRow!.detail, "Off");
    });
  });

  it("keeps the project toggle off when only global is enabled", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      // Global enabled, but the project has no own enabled choice (projectEnabled undefined).
      h.statusPayload.enabled = true;
      h.statusPayload.config.enabled = true;
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const pill = h.addedPills[0]!.show({}) as {
        rows: Array<{ id: string; label?: string; detail?: string; tone?: string }>;
      };
      const projectRow = pill.rows.find((r) => r.id === "toggle-project");
      const globalRow = pill.rows.find((r) => r.id === "toggle-global");
      assert.ok(projectRow, "project toggle renders");
      assert.ok(globalRow, "global toggle renders");
      assert.equal(globalRow!.detail, "On", "global toggle is on");
      assert.equal(projectRow!.label, "Enable Leak Guard for this project");
      assert.equal(projectRow!.detail, "Off", "project toggle stays off when only global is enabled");
      assert.equal(projectRow!.tone, undefined, "off project toggle shows the gray icon");
    });
  });

  it("bubble menu shows the project preset row whenever project scope is active", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));
      const pill = h.addedPills[0]!.show({}) as {
        rows: Array<{ id: string; label?: string }>;
      };
      const row = Array.isArray(pill.rows) ? pill.rows.find((r) => r.id === "project-preset") : undefined;
      assert.ok(row, "project-preset row should render when project scope is active even without overrides");
      assert.ok((row?.label ?? "").startsWith("Project: "));
    });
  });

  it("promotes the project-management toggle and warns when disabling", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness({ projectConfigCount: 2 });
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      // The master switch lives in the AI Privacy section, always visible.
      h.addedSettingsPages[0]!.render({ target: "ai-privacy" });
      const toggle = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Load project leak-guard.json",
      );
      assert.ok(toggle, "AI Privacy shows the project-management toggle without any drawer");
      assert.equal(toggle!.props.checked, true);

      // Project scope tabs are visible while management is on.
      const folderTabs = h.renderedUi.filter(
        (c) => c.ui === "Icon" && c.props.name === "folder",
      );
      assert.ok(folderTabs.length >= 1, "project scope tab is visible");

      // Turning it off counts existing project configs and warns.
      (toggle!.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 15));

      const countCall = h.rpcOptsCalls.find((c) => c.method === "countProjectConfigs");
      assert.ok(countCall, "disabling counts existing project configs");
      const dirs = (countCall!.args as { directories?: string[] }).directories ?? [];
      assert.ok(dirs.includes("/proj"), "count targets the known project directory");

      const warn = h.toasts.find((t) => t.description?.includes("can no longer be managed"));
      assert.ok(warn, "disabling with existing configs warns");
      assert.ok(warn!.description?.includes("2 projects"), "warning names the affected count");
    });
  });

  it("hides per-project scope tabs when project management is off", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness({ loadProjectConfig: false });
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      h.addedSettingsPages[0]!.render();
      const folderTabs = h.renderedUi.filter(
        (c) => c.ui === "Icon" && c.props.name === "folder",
      );
      assert.equal(folderTabs.length, 0, "no project scope tabs when management is off");

      // The master switch itself stays reachable so it can be re-enabled.
      h.addedSettingsPages[0]!.render({ target: "ai-privacy" });
      const toggle = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Load project leak-guard.json",
      );
      assert.ok(toggle, "master switch remains available when management is off");
      assert.equal(toggle!.props.checked, false);
    });
  });

  it("hides the bubble's project toggle row when project management is off", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness({ loadProjectConfig: false });
      mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const pill = h.addedPills[0]!.show({}) as {
        rows: Array<{ id: string }>;
      };
      assert.ok(
        !pill.rows.some((r) => r.id === "toggle-project"),
        "no project enable/disable row when management is off",
      );
      assert.ok(
        pill.rows.some((r) => r.id === "toggle-global"),
        "the global enable/disable row stays",
      );
    });
  });

  it("routes project-tab RPC to the project directory and keeps global-only RPC on the session directory", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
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
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      // Data Leak Rules is collapsed by default; expand it once — the signal carries over to the project tab.
      clickSectionTitle(rawClicks, "Data Leak Rules");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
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
      // The bubble no longer carries a toggle; the header button is the
      // remaining global-scope toggle path.
      const titlebar = h.addedTitlebarItems[0]!() as { run?: () => void };
      titlebar.run?.();
      await new Promise((r) => setTimeout(r, 10));
      const toggle = lastCall("setEnabled");
      assert.deepEqual(toggle.opts, { location: { directory: "/proj" } });
    });
  });

  it("shows combined tool access toggles with a filter on every scope tab", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableTools = [
        { id: "bash", description: "Run shell commands" },
        { id: "codesearch" },
        { id: "mysearch" },
        { id: "websearch", description: "Search the web" },
      ];
      await mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 15));

      const findSwitch = (label: string) =>
        h.renderedUi.find((c) => c.ui === "Switch" && c.props.label === label);
      const findText = (label: string) =>
        h.renderedUi.find((c) => c.ui === "TextInput" && c.props.label === label);

      // Global tab: the combined list has Enabled + Search switches per tool. The
      // default balanced config treats websearch + codesearch as search, disables nothing.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      // Sub-tabs show one section at a time; exercise each section's controls
      // before switching to the next.
      clickSectionTitle(rawClicks, "Data Leak Rules");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.ok(findText("Maximum redirect hops"), "redirect limit editor renders on Global tab");

      // Redirect limit: an out-of-range Enter saves nothing; a valid value saves.
      const redirectInput = findText("Maximum redirect hops")!;
      const savesBefore = h.rpcCalls.filter((m) => m === "updateConfig").length;
      (redirectInput.props.onInput as (v: string) => void)("99");
      (redirectInput.props.onSubmit as (v: string) => void)("99");
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(
        h.rpcCalls.filter((m) => m === "updateConfig").length,
        savesBefore,
        "out-of-range redirect value is rejected",
      );
      assert.equal(h.statusPayload.config.webfetch.maxRedirects, 5, "rejected redirect value is not saved");
      (redirectInput.props.onInput as (v: string) => void)("10");
      (redirectInput.props.onSubmit as (v: string) => void)("10");
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(h.statusPayload.config.webfetch.maxRedirects, 10, "valid redirect value is saved");

      // Sub-tabs: opening Agent tools closes Data Leak Rules.
      clickSectionTitle(rawClicks, "Agent tools");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      const searchToggle = findSwitch("Use websearch for web or code search");
      assert.ok(searchToggle, "search switch renders on Global tab");
      assert.equal(searchToggle!.props.checked, true);
      assert.ok(findSwitch("bash enabled"), "enabled switch renders for every tool");
      assert.ok(findText("Filter tools"), "filter input renders on Global tab");

      // The list is alphabetical, not search-first: bash (not a search tool) is
      // listed before codesearch (search-enabled), which a search-first sort hoists up.
      const enabledOrder = h.renderedUi
        .filter(
          (c) =>
            c.ui === "Switch" && typeof c.props.label === "string" && (c.props.label as string).endsWith(" enabled"),
        )
        .map((c) => c.props.label as string);
      assert.ok(
        enabledOrder.indexOf("bash enabled") < enabledOrder.indexOf("codesearch enabled"),
        "tool list is sorted alphabetically, not search-first",
      );

      // Toggling search off removes the tool from blockedTools.
      (searchToggle!.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(
        !h.statusPayload.config.websearch.blockedTools.includes("websearch"),
        "toggled-off search tool is removed from the saved config",
      );
      const newSearchToggle = findSwitch("Use mysearch for web or code search")!;
      assert.equal(newSearchToggle.props.checked, false);
      (newSearchToggle.props.onChange as (checked: boolean) => void)(true);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(
        h.statusPayload.config.websearch.blockedTools.includes("mysearch"),
        "toggled-on search tool is added to the saved config",
      );

      // Toggling Enabled off disables the tool for the agent.
      const enabledToggle = findSwitch("bash enabled")!;
      assert.equal(enabledToggle.props.checked, true);
      (enabledToggle.props.onChange as (enabled: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(
        h.statusPayload.config.agents.disabledTools.includes("bash"),
        "disabled tool is saved to the config",
      );

      // Filter narrows the list to matching tools, then clears again.
      (findText("Filter tools")!.props.onInput as (v: string) => void)("bash");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.ok(findSwitch("bash enabled"), "matching tool still listed after filter");
      assert.ok(!findSwitch("websearch enabled"), "non-matching tool filtered out");
      (findText("Filter tools")!.props.onInput as (v: string) => void)("");

      // Project tab: the same combined toggles render (Agent tools is still open).
      const pill = h.addedPills[0]!.show({}) as { rows: Array<{ id: string; run?: () => void }> };
      pill.rows.find((r) => r.id === "project-settings")!.run?.();
      await new Promise((r) => setTimeout(r, 15));
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.ok(findSwitch("Use websearch for web or code search"), "search switch renders on Project tab");
      assert.ok(findSwitch("bash enabled"), "enabled switch renders on Project tab");
      // Sub-tabs: reopening Data Leak Rules closes Agent tools, so the redirect
      // editor gets its own render on the Project tab.
      clickSectionTitle(rawClicks, "Data Leak Rules");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.ok(findText("Maximum redirect hops"), "redirect limit editor renders on Project tab");
    });
  });

  it("renders individual integration toggles on Global and Project tabs", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.config.integrations = {
        disabledIds: [],
        connectDisabledIds: [],
        disabledConnectMethods: [],
      };
      h.statusPayload.globalConfig = {
        ...h.statusPayload.config,
        integrations: {
          disabledIds: [],
          connectDisabledIds: [],
          disabledConnectMethods: [],
        },
      };
      h.statusPayload.availableIntegrations = [
        { id: "mcp_ctx7", name: "context7", source: "mcp" },
        { id: "github", name: "github" },
      ];

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Global tab: toggle context7 OFF -> adds to global disabledIds.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      // Provider integrations is not the default sub-tab; open it to reach the integration toggles.
      clickSectionTitle(rawClicks, "Provider integrations");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      const globalSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Allow integration context7",
      );
      assert.ok(globalSwitch, "individual integration toggle renders on Global tab");
      assert.equal(globalSwitch.props.checked, true);
      (globalSwitch.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.statusPayload.config.integrations.disabledIds.includes("mcp_ctx7"));

      // Global tab: integration.connect per-integration toggle and connect method toggle work.
      const connectSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Allow connecting github",
      );
      assert.ok(connectSwitch, "per-integration connect toggle renders on Global tab");
      (connectSwitch.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.statusPayload.config.integrations.connectDisabledIds.includes("github"));

      // Global tab: Connection methods is another sub-tab; open it and toggle OAuth.
      assert.equal(
        h.renderedUi.find(
          (c) => c.ui === "Switch" && c.props.label === "Allow connect method OAuth sign-in",
        ),
        undefined,
      );
      clickSectionTitle(rawClicks, "Connection methods");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      await new Promise((r) => setTimeout(r, 10));

      const oauthMethodSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Allow connect method OAuth sign-in",
      );
      assert.ok(oauthMethodSwitch, "connect method toggle renders after expanding");
      (oauthMethodSwitch.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.statusPayload.config.integrations.disabledConnectMethods.includes("oauth"));

      // Sub-tabs: Connection methods closed Provider integrations; reopen it so the
      // per-project integration toggle below renders.
      clickSectionTitle(rawClicks, "Provider integrations");

      // Switch to project tab: github (still allowed globally) can be toggled OFF per project.
      const pill = h.addedPills[0]!.show({}) as { rows: Array<{ id: string; run?: () => void }> };
      pill.rows.find((r) => r.id === "project-settings")!.run?.();
      await new Promise((r) => setTimeout(r, 15));
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const projectGithubSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Allow integration github",
      );
      assert.ok(projectGithubSwitch, "individual integration toggle renders on Project tab");
      assert.equal(projectGithubSwitch.props.disabled, false);
      (projectGithubSwitch.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      const projectSave = [...h.rpcOptsCalls].reverse().find((c) => c.method === "updateConfig");
      assert.equal((projectSave?.args as { scope?: string })?.scope, "project");
    });
  });

  it("renders MCP server toggles on their sub-tab and updates mcp.disabledIds", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableMcpServers = [
        { id: "exa", name: "exa" },
        { id: "github", name: "github" },
      ];

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // MCP servers is not the default sub-tab: no toggles render yet.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      assert.equal(
        h.renderedUi.find((c) => c.ui === "Switch" && c.props.label === "Allow MCP server exa"),
        undefined,
      );

      clickSectionTitle(rawClicks, "MCP servers");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const mcpSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Allow MCP server exa",
      );
      assert.ok(mcpSwitch, "MCP server toggle renders after opening the sub-tab");
      assert.equal(mcpSwitch.props.checked, true, "MCP servers are on by default");

      (mcpSwitch.props.onChange as (checked: boolean) => void)(false);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.statusPayload.config.mcp.disabledIds.includes("exa"));
    });
  });

  it("turns all MCP servers on or off with the toggle-all buttons", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableMcpServers = [
        { id: "exa", name: "exa" },
        { id: "github", name: "github" },
      ];

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Render once so the sub-tab buttons register their click handlers.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      clickSectionTitle(rawClicks, "MCP servers");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const turnOff = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all off");
      assert.ok(turnOff, "MCP toggle-all-off button renders");
      (turnOff.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual([...h.statusPayload.config.mcp.disabledIds].sort(), ["exa", "github"]);

      const turnOn = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all on");
      assert.ok(turnOn, "MCP toggle-all-on button renders");
      (turnOn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(h.statusPayload.config.mcp.disabledIds, []);
    });
  });

  it("sandbox toggles render for local MCP servers and update mcp.sandboxedIds", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableMcpServers = [
        { id: "exa", name: "exa", local: true },
        { id: "github", name: "github", local: true },
      ];
      h.statusPayload.mcpSandbox = { available: true };

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Render once so the sub-tab buttons register, then open the MCP servers sub-tab.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      clickSectionTitle(rawClicks, "MCP servers");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const sandboxSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Sandbox MCP server exa",
      );
      assert.ok(sandboxSwitch, "per-server sandbox toggle renders for local servers");
      assert.equal(sandboxSwitch.props.checked, false, "sandboxes are off by default");
      assert.equal(sandboxSwitch.props.disabled, false, "sandbox toggle enabled when sandboxing is available");

      (sandboxSwitch.props.onChange as (checked: boolean) => void)(true);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(h.statusPayload.config.mcp.sandboxedIds.includes("exa"));

      // Toggle-all-sandboxes buttons act on the whole local list.
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      const sandboxAll = h.renderedUi.find(
        (c) => c.ui === "Button" && c.props.children === "Sandbox all local servers",
      );
      assert.ok(sandboxAll, "sandbox toggle-all-on button renders");
      (sandboxAll.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual([...h.statusPayload.config.mcp.sandboxedIds].sort(), ["exa", "github"]);

      const sandboxNone = h.renderedUi.find(
        (c) => c.ui === "Button" && c.props.children === "Remove all sandboxes",
      );
      assert.ok(sandboxNone, "sandbox toggle-all-off button renders");
      (sandboxNone.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(h.statusPayload.config.mcp.sandboxedIds, []);
    });
  });

  it("sandboxed LOCAL servers expand to a per-server network allowlist editor", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableMcpServers = [
        { id: "exa", name: "exa", local: true },
        { id: "github", name: "github", local: true },
        { id: "remote-srv", name: "remote-srv", local: false },
      ];
      h.statusPayload.mcpSandbox = { available: true };

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Render once so the sub-tab buttons register, then open the MCP servers sub-tab.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      clickSectionTitle(rawClicks, "MCP servers");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      // Local servers lead the list, each group alphabetical: exa, github (local),
      // then remote-srv (remote).
      const rowOrder = h.renderedUi
        .filter(
          (c) =>
            c.ui === "Switch" &&
            typeof c.props.label === "string" &&
            (c.props.label as string).startsWith("Allow MCP server "),
        )
        .map((c) => (c.props.label as string).replace("Allow MCP server ", ""));
      assert.deepEqual(rowOrder, ["exa", "github", "remote-srv"], "local MCP servers sort before remote");

      // Sandbox exa so its row becomes expandable.
      const sandboxSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Sandbox MCP server exa",
      );
      assert.ok(sandboxSwitch);
      (sandboxSwitch.props.onChange as (checked: boolean) => void)(true);
      await new Promise((r) => setTimeout(r, 10));

      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      // Only the sandboxed LOCAL server (exa) gets an expand chevron. github is
      // local but unsandboxed; remote-srv is remote — neither is expandable.
      const expandExa = h.renderedUi.find(
        (c) => c.ui === "Button" && c.props["aria-label"] === "Expand network allowlist for exa",
      );
      assert.ok(expandExa, "expand chevron renders for a sandboxed local server");
      assert.equal(
        h.renderedUi.find((c) => c.ui === "Button" && c.props["aria-label"] === "Expand network allowlist for github"),
        undefined,
        "no chevron for an unsandboxed local server",
      );
      assert.equal(
        h.renderedUi.find((c) => c.ui === "Button" && c.props["aria-label"] === "Expand network allowlist for remote-srv"),
        undefined,
        "no chevron for a remote server",
      );

      // Expand exa -> its allowlist editor (RuleListEditor) renders.
      (expandExa.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const addInput = h.renderedUi.find(
        (c) => c.ui === "TextInput" && c.props.label === "Add network allowlist for exa",
      );
      assert.ok(addInput, "allowlist editor renders after expanding");

      // Type a domain and submit -> it lands in mcp.sandboxAllowedDomains.exa.
      (addInput.props.onInput as (value: string) => void)("example.com");
      (addInput.props.onSubmit as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(
        h.statusPayload.config.mcp.sandboxAllowedDomains.exa?.includes("example.com"),
        "submitted domain is saved to the server's allowlist",
      );
    });
  });

  it("shows one section card at a time and switches on sub-tab clicks", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableMcpServers = [{ id: "exa", name: "exa" }];

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Data Leak Rules is the default sub-tab: its card renders.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      assert.ok(
        h.renderedUi.find((c) => c.ui === "TextInput" && c.props.label === "Maximum redirect hops"),
        "Data Leak Rules content renders on the default sub-tab",
      );

      // Switching sub-tabs shows the other section's card and hides this one.
      clickSectionTitle(rawClicks, "MCP servers");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.ok(
        h.renderedUi.find((c) => c.ui === "Switch" && c.props.label === "Allow MCP server exa"),
        "MCP servers content renders after switching sub-tab",
      );
      assert.equal(
        h.renderedUi.find((c) => c.ui === "TextInput" && c.props.label === "Maximum redirect hops"),
        undefined,
        "Data Leak Rules hidden while the MCP servers sub-tab is active",
      );

      // Previous/Next section arrow buttons step through sub-tabs like the main scope tab bar.
      const prevSection = rawClicks.find(
        (rc) => (rc.el as { attrs?: Record<string, string> }).attrs?.["aria-label"] === "Previous section",
      );
      const nextSection = rawClicks.find(
        (rc) => (rc.el as { attrs?: Record<string, string> }).attrs?.["aria-label"] === "Next section",
      );
      assert.ok(prevSection && nextSection, "sub-tab bar renders Previous/Next section arrow buttons");
      prevSection.handler(); // MCP servers -> Provider integrations
      h.renderedUi.length = 0;
      const prevTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(prevTree.includes("Turn third-party service integrations on or off."), "Previous arrow steps to Provider integrations");
      nextSection.handler(); // Provider integrations -> MCP servers
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.ok(
        h.renderedUi.find((c) => c.ui === "Switch" && c.props.label === "Allow MCP server exa"),
        "Next arrow steps back to MCP servers",
      );
    });
  });

  it("shows the RPC error when a project tab fails and ignores stale retries after switching tabs", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness({
        sessions: {
          current: () => ({ directory: "/proj" }),
          list: () => [
            { location: { directory: "/proj-broken", project: { directory: "/proj-broken", name: "broken-proj" } } },
            { location: { directory: "/proj-ok", project: { directory: "/proj-ok", name: "ok-proj" } } },
          ],
        },
        statusImpl: async (_input, opts) => {
          const dir = (opts as { location?: { directory?: string } } | undefined)?.location?.directory;
          if (dir === "/proj-broken") throw new Error("connection refused");
          return h.statusPayload;
        },
      });

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 15));
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });

      // Click the failing project tab, then switch to the healthy project tab while retries are pending.
      clickSectionTitle(rawClicks, "broken-proj");
      await new Promise((r) => setTimeout(r, 60));
      clickSectionTitle(rawClicks, "ok-proj");
      await new Promise((r) => setTimeout(r, 30));
      const okTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(okTree.includes("Enable Leak Guard"), "healthy project tab renders its hero");

      // Wait past broken-proj's retry window (2 × 400ms): stale retries must not blank out ok-proj.
      await new Promise((r) => setTimeout(r, 900));
      const stillOkTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(stillOkTree.includes("Enable Leak Guard"), "stale retry did not overwrite the active project tab");
      assert.ok(!stillOkTree.includes("Loading this project"), "active project tab did not drop back to loading");

      // Stay on broken-proj through its retries: the real RPC error message renders in the banner.
      clickSectionTitle(rawClicks, "broken-proj");
      await new Promise((r) => setTimeout(r, 900));
      const errorTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(errorTree.includes("Leak Guard status unavailable"), "unavailable banner renders after retries fail");
      assert.ok(
        errorTree.includes("Could not load this project's Leak Guard status: connection refused"),
        "banner displays the formatted RPC error",
      );
    });
  });

  it("settings-search targets open their sub-tab on the Global tab", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const mod = loadGui();
      const h = createHarness();

      await mod.default.setup(h.buildCtx(tokens));
      await new Promise((r) => setTimeout(r, 10));

      // Jumping to the "AI privacy" search entry lands on Global with that sub-tab open.
      const tree = JSON.stringify(h.addedSettingsPages[0]!.render({ target: "ai-privacy" }));
      assert.ok(tree.includes("Scan outgoing prompts for secrets"), "AI Privacy card renders for its search target");
      assert.ok(!tree.includes("Maximum redirect hops"), "other sections stay hidden");
      assert.ok(!tree.includes("Display & Controls"), "info-tab sections stay hidden");
    });
  });

  it("clicking an MCP row's title or subtitle toggles its allowlist panel", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks, clickDelegates) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableMcpServers = [{ id: "exa", name: "exa", local: true }];
      h.statusPayload.mcpSandbox = { available: true };

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      clickSectionTitle(rawClicks, "MCP servers");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      // Sandbox exa so its row becomes expandable.
      const sandboxSwitch = h.renderedUi.find(
        (c) => c.ui === "Switch" && c.props.label === "Sandbox MCP server exa",
      );
      assert.ok(sandboxSwitch);
      (sandboxSwitch.props.onChange as (checked: boolean) => void)(true);
      await new Promise((r) => setTimeout(r, 10));

      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      // Click the row's title text -> panel opens. (The title span is the first
      // delegated-click element containing the server name.)
      const titleClick = clickDelegates.find((rc) => collectText(rc.el).includes("exa"));
      assert.ok(titleClick, "row title is clickable");
      titleClick.handler();
      await new Promise((r) => setTimeout(r, 10));
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.ok(
        h.renderedUi.find((c) => c.ui === "TextInput" && c.props.label === "Add network allowlist for exa"),
        "title click opens the allowlist panel",
      );

      // Click the row's subtitle -> panel closes.
      const subtitleClick = clickDelegates.find(
        (rc) => collectText(rc.el).includes("Enabled and sandboxed in this scope."),
      );
      assert.ok(subtitleClick, "row subtitle is clickable");
      subtitleClick.handler();
      await new Promise((r) => setTimeout(r, 10));
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();
      assert.equal(
        h.renderedUi.find((c) => c.ui === "TextInput" && c.props.label === "Add network allowlist for exa"),
        undefined,
        "subtitle click closes the allowlist panel",
      );
    });
  });

  it("turns all integrations on or off, never disabling configured inference servers", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableIntegrations = [
        { id: "github", name: "github" },
        { id: "slack", name: "slack" },
        { id: "ollama", name: "ollama" },
      ];
      h.statusPayload.configuredInferenceServers = { providerIds: ["ollama"], baseUrls: [] };

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Render once so the sub-tab buttons register their click handlers.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      clickSectionTitle(rawClicks, "Provider integrations");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const turnOff = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all off");
      assert.ok(turnOff, "integration toggle-all-off button renders");
      (turnOff.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      // ollama is a configured inference server, so it stays out of the disabled lists.
      assert.deepEqual([...h.statusPayload.config.integrations.disabledIds].sort(), ["github", "slack"]);
      assert.deepEqual([...h.statusPayload.config.integrations.connectDisabledIds].sort(), ["github", "slack"]);

      const turnOn = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all on");
      assert.ok(turnOn, "integration toggle-all-on button renders");
      (turnOn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(h.statusPayload.config.integrations.disabledIds, []);
      assert.deepEqual(h.statusPayload.config.integrations.connectDisabledIds, []);
    });
  });

  it("turns all agent tools on or off with the toggle-all buttons", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      h.statusPayload.availableTools = [
        { id: "websearch", description: "search the web" },
        { id: "bash", description: "run a shell command" },
      ];

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Render once so the sub-tab buttons register their click handlers.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      clickSectionTitle(rawClicks, "Agent tools");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const turnOff = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all off");
      assert.ok(turnOff, "agent tools toggle-all-off button renders");
      (turnOff.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual([...h.statusPayload.config.agents.disabledTools].sort(), ["bash", "websearch"]);

      const turnOn = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all on");
      assert.ok(turnOn, "agent tools toggle-all-on button renders");
      (turnOn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(h.statusPayload.config.agents.disabledTools, []);
    });
  });

  it("turns all connection methods on or off with the toggle-all buttons", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      // Render once so the sub-tab buttons register their click handlers.
      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      clickSectionTitle(rawClicks, "Connection methods");
      h.renderedUi.length = 0;
      h.addedSettingsPages[0]!.render();

      const turnOff = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all off");
      assert.ok(turnOff, "connection methods toggle-all-off button renders");
      (turnOff.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(
        [...h.statusPayload.config.integrations.disabledConnectMethods].sort(),
        ["command", "env", "external", "key", "oauth"],
      );

      const turnOn = h.renderedUi.find((c) => c.ui === "Button" && c.props.children === "Turn all on");
      assert.ok(turnOn, "connection methods toggle-all-on button renders");
      (turnOn.props.onClick as () => void)();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(h.statusPayload.config.integrations.disabledConnectMethods, []);
    });
  });

  it("shows Modified from preset badge for changed options and renders custom presets on both tabs", async () => {
    await withMockedGuiModule(async (loadGui, tokens, rawClicks) => {
      const mod = loadGui();
      const h = createHarness();
      // Balanced preset has websearch.mode = "prompt"; change it to "allow" to trigger Modified badge.
      h.statusPayload.config.preset = "balanced";
      h.statusPayload.config.websearch.mode = "allow";
      h.statusPayload.globalConfig = {
        ...h.statusPayload.config,
        customPresets: [
          {
            id: "custom:team-baseline",
            name: "Team Baseline",
            description: "Custom saved protection preset.",
            config: { ...h.statusPayload.config, preset: "custom:team-baseline" },
          },
        ],
      };
      // A project-scoped preset lives in the merged config, not the global one.
      h.statusPayload.config.customPresets = [
        {
          id: "custom:project-only",
          name: "Project Only",
          description: "Custom saved protection preset.",
          config: { ...h.statusPayload.config, preset: "custom:project-only" },
        },
      ];

      await mod.default.setup(h.buildCtx(tokens) as never);
      await new Promise((r) => setTimeout(r, 10));

      h.addedSettingsPages[0]!.render({ target: "channel-policies" });
      // Data Leak Rules is collapsed by default; expand it so the modified-row badge renders.
      clickSectionTitle(rawClicks, "Data Leak Rules");
      h.renderedUi.length = 0;
      const globalTree = JSON.stringify(
        h.addedSettingsPages[0]!.render({ target: "channel-policies" }),
      );
      assert.ok(globalTree.includes("Modified from preset"));
      assert.ok(globalTree.includes("Team Baseline"));
      // The global tab lists only global presets.
      assert.ok(!globalTree.includes("Project Only"));
      assert.ok(globalTree.includes("Save current as preset"));

      // When config matches the selected preset exactly, Save current as preset is hidden.
      h.statusPayload.config.websearch.mode = "prompt";
      h.statusPayload.globalConfig!.websearch.mode = "prompt";
      const unmodifiedTree = JSON.stringify(
        h.addedSettingsPages[0]!.render({ target: "channel-policies" }),
      );
      assert.ok(!unmodifiedTree.includes("Save current as preset"));

      // Switch to project tab: Quick Protection Levels and custom presets are also available.
      const pill = h.addedPills[0]!.show({}) as { rows: Array<{ id: string; run?: () => void }> };
      pill.rows.find((r) => r.id === "project-settings")!.run?.();
      await new Promise((r) => setTimeout(r, 15));
      const projectTree = JSON.stringify(h.addedSettingsPages[0]!.render());
      assert.ok(projectTree.includes("Quick Protection Levels"));
      assert.ok(projectTree.includes("Team Baseline"));
      // The project tab also lists the project-scoped presets from the merged config.
      assert.ok(projectTree.includes("Project Only"));
    });
  });
});
