import {
  Command,
  ComposerPill,
  Plugin,
  SettingsPage,
  Style,
  TitlebarItem,
  type ComposerPillRow,
  type ComposerPillTone,
  type Context as GuiPluginContext,
  type IconName,
} from "@opencode/plugin/gui";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";

import { formatAuditLogEntry, type AuditLogFilter } from "./audit-log.js";
import { cloneConfig, createDefaultConfig, PRESETS, type LeakGuardConfig, type PresetId } from "./config.js";
import {
  formatListInput,
  formatRpcError,
  getOutdatedPlugins,
  LeakGuardRpc,
  parseListInput,
  type LeakGuardActionResult,
  type LeakGuardLogsPayload,
  type LeakGuardStatusPayload,
} from "./rpc.js";

const LEAK_GUARD_LINKS: ReadonlyArray<{
  title: string;
  description: string;
  icon: IconName;
  label: string;
  url: string;
}> = [
  {
    title: "GitHub repository",
    description: "Source code, releases, and documentation.",
    icon: "github",
    label: "Open GitHub",
    url: "https://github.com/bramvanoploo/opencode-leak-guard",
  },
  {
    title: "Issue tracker",
    description: "Report bugs or request new features.",
    icon: "circle-exclamation",
    label: "Open Issues",
    url: "https://github.com/bramvanoploo/opencode-leak-guard/issues",
  },
  {
    title: "npm package",
    description: "Published @bramvanoploo/opencode-leak-guard package on npmjs.",
    icon: "cube",
    label: "Open npm",
    url: "https://www.npmjs.com/package/@bramvanoploo/opencode-leak-guard",
  },
];

const DEFAULT_STATUS: LeakGuardStatusPayload = {
  enabled: true,
  configPath: "",
  projectConfigPath: "",
  auditLogPath: "",
  warnings: [],
  config: createDefaultConfig(),
  audit: {
    globalConfigPath: "",
    projectConfigPath: "",
    globalExists: false,
    projectExists: false,
    findings: [],
    highCount: 0,
    mediumCount: 0,
    infoCount: 0,
  },
  companions: [],
};

const AUDIT_SEVERITY_STYLES = {
  high: {
    bg: "rgba(185, 74, 72, 0.08)",
    bgActive: "rgba(185, 74, 72, 0.16)",
    border: "rgba(185, 74, 72, 0.25)",
    borderActive: "rgba(185, 74, 72, 0.65)",
    badge: "#d0605e",
  },
  medium: {
    bg: "rgba(194, 138, 43, 0.08)",
    bgActive: "rgba(194, 138, 43, 0.16)",
    border: "rgba(194, 138, 43, 0.25)",
    borderActive: "rgba(194, 138, 43, 0.65)",
    badge: "#c28a2b",
  },
  info: {
    bg: "rgba(130, 145, 165, 0.07)",
    bgActive: "rgba(130, 145, 165, 0.15)",
    border: "rgba(130, 145, 165, 0.22)",
    borderActive: "rgba(130, 145, 165, 0.55)",
    badge: "#8a99ad",
  },
} as const;

const ACTIVITY_OUTCOME_STYLES = {
  blocked: { bg: "rgba(185, 74, 72, 0.08)", border: "rgba(185, 74, 72, 0.25)", badge: "#d0605e" },
  redacted: { bg: "rgba(194, 138, 43, 0.08)", border: "rgba(194, 138, 43, 0.25)", badge: "#c28a2b" },
  warning: { bg: "rgba(194, 138, 43, 0.08)", border: "rgba(194, 138, 43, 0.25)", badge: "#c28a2b" },
  allowed: { bg: "rgba(63, 143, 91, 0.08)", border: "rgba(63, 143, 91, 0.25)", badge: "#3f8f5b" },
} as const;

const SEGMENT_TONES = {
  safe: { bg: "rgba(63, 143, 91, 0.16)", border: "rgba(63, 143, 91, 0.55)", color: "#3f8f5b" },
  caution: { bg: "rgba(194, 138, 43, 0.16)", border: "rgba(194, 138, 43, 0.55)", color: "#c28a2b" },
  open: { bg: "rgba(185, 74, 72, 0.16)", border: "rgba(185, 74, 72, 0.55)", color: "#d0605e" },
  neutral: { bg: "var(--surface-raised-base)", border: "var(--border-strong-base)", color: "inherit" },
} as const;

type SegmentTone = keyof typeof SEGMENT_TONES;

function SegmentedControl<T extends string>(props: {
  value: T;
  disabled?: boolean;
  options: readonly { value: T; label: string; tone?: SegmentTone }[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      style={{
        display: "inline-flex",
        gap: "4px",
        padding: "2px",
        "border-radius": "8px",
        border: "1px solid var(--border-weak-base)",
        background: "var(--surface-base)",
      }}
    >
      <For each={props.options}>
        {(opt) => {
          const active = () => props.value === opt.value;
          const t = SEGMENT_TONES[opt.tone ?? "neutral"];
          return (
            <button
              type="button"
              disabled={props.disabled}
              onClick={() => {
                if (!active()) props.onChange(opt.value);
              }}
              style={{
                padding: "4px 10px",
                "border-radius": "6px",
                "font-size": "12px",
                border: active() ? `1px solid ${t.border}` : "1px solid transparent",
                background: active() ? t.bg : "transparent",
                color: active() ? t.color : "inherit",
                opacity: active() ? 1 : 0.75,
                "font-weight": active() ? 600 : 400,
                cursor: props.disabled ? "default" : "pointer",
              }}
            >
              {opt.label}
            </button>
          );
        }}
      </For>
    </div>
  );
}

const TITLEBAR_PILL_CSS = `
button[aria-label^="Leak Guard active"],
button[aria-label^="Leak Guard active"] *,
button[title^="Leak Guard active"],
button[title^="Leak Guard active"] * {
  color: #3f8f5b !important;
}
button[aria-label^="Leak Guard active"],
button[title^="Leak Guard active"] {
  background-color: rgba(63, 143, 91, 0.12) !important;
  border-color: rgba(63, 143, 91, 0.28) !important;
}
button[aria-label^="Leak Guard warnings"],
button[aria-label^="Leak Guard warnings"] *,
button[title^="Leak Guard warnings"],
button[title^="Leak Guard warnings"] * {
  color: #c28a2b !important;
}
button[aria-label^="Leak Guard warnings"],
button[title^="Leak Guard warnings"] {
  background-color: rgba(194, 138, 43, 0.12) !important;
  border-color: rgba(194, 138, 43, 0.28) !important;
}
button[aria-label^="Leak Guard off"],
button[aria-label^="Leak Guard off"] *,
button[title^="Leak Guard off"],
button[title^="Leak Guard off"] * {
  color: #b94a48 !important;
}
button[aria-label^="Leak Guard off"],
button[title^="Leak Guard off"] {
  background-color: rgba(185, 74, 72, 0.12) !important;
  border-color: rgba(185, 74, 72, 0.28) !important;
}
`;

function isValidLlmEndpointUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:" &&
      parsed.protocol !== "ws:" &&
      parsed.protocol !== "wss:"
    ) {
      return false;
    }
    return parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function PolicyListEditorView(props: {
  ui: GuiPluginContext["ui"];
  monoFont: string;
  title: string;
  description: string;
  placeholder: string;
  emptyText: string;
  busy: () => boolean;
  items: () => string[];
  onSave: (next: string[]) => boolean | Promise<boolean>;
}) {
  const [draft, setDraft] = createSignal("");
  const addItem = async () => {
    if (props.busy()) return;
    const val = draft().trim();
    if (!val) return;
    const current = props.items();
    if (current.includes(val)) {
      setDraft("");
      return;
    }
    const saved = await props.onSave([...current, val]);
    if (saved !== false) {
      setDraft("");
    }
  };
  return (
    <props.ui.SettingsRow title={props.title} description={props.description}>
      <div
        style={{
          display: "flex",
          "flex-direction": "column",
          gap: "6px",
          width: "320px",
          "max-width": "100%",
          "box-sizing": "border-box",
        }}
      >
        <div
          style={{
            "max-height": "116px",
            "overflow-y": "auto",
            display: "flex",
            "flex-direction": "column",
            gap: "2px",
            padding: "6px 8px",
            background: "var(--surface-base)",
            border: "1px solid var(--border-weak-base)",
            "border-radius": "6px",
            "box-sizing": "border-box",
          }}
        >
          {props.items().length === 0 ? (
            <div style={{ opacity: "0.6", "font-size": "12px", padding: "2px 0" }}>
              {props.emptyText}
            </div>
          ) : (
            <For each={props.items()}>
              {(item) => (
                <div
                  style={{
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    gap: "8px",
                    "min-height": "24px",
                  }}
                >
                  <span
                    style={{
                      "font-family": props.monoFont,
                      "font-size": "12px",
                      "word-break": "break-all",
                      flex: "1",
                      "min-width": "0",
                    }}
                  >
                    {item}
                  </span>
                  <props.ui.Button
                    variant="ghost"
                    size="small"
                    disabled={props.busy()}
                    onClick={() =>
                      void props.onSave(props.items().filter((entry) => entry !== item))
                    }
                  >
                    ×
                  </props.ui.Button>
                </div>
              )}
            </For>
          )}
        </div>
        <div
          style={{
            display: "flex",
            "align-items": "center",
            gap: "6px",
            width: "100%",
            "box-sizing": "border-box",
          }}
        >
          <div style={{ flex: "1", "min-width": "0" }}>
            <props.ui.TextInput
              label={`Add ${props.title}`}
              placeholder={props.placeholder}
              value={draft()}
              disabled={props.busy()}
              onInput={setDraft}
              onSubmit={() => void addItem()}
            />
          </div>
          <props.ui.Button
            variant="neutral"
            disabled={props.busy()}
            onClick={() => void addItem()}
          >
            Add
          </props.ui.Button>
        </div>
      </div>
    </props.ui.SettingsRow>
  );
}

export default Plugin.define({
  setup(ctx) {
    const [status, setStatus] = createSignal<LeakGuardStatusPayload>(DEFAULT_STATUS);
    const [busy, setBusy] = createSignal(false);
    const [logs, setLogs] = createSignal<LeakGuardLogsPayload | null>(null);
    const [logFilter, setLogFilter] = createSignal<AuditLogFilter>("all");
    const [auditSeverityFilter, setAuditSeverityFilter] = createSignal<"all" | "high" | "medium" | "info">("all");
    const [auditSearch, setAuditSearch] = createSignal("");
    const [auditExpanded, setAuditExpanded] = createSignal(false);
    const [logsExpanded, setLogsExpanded] = createSignal(false);
    const [deniedDomainsDraft, setDeniedDomainsDraft] = createSignal<string | null>(null);

    const rpc = () =>
      ctx.client.rpc(LeakGuardRpc as never) as unknown as Record<
        string,
        (input: unknown, opts?: unknown) => Promise<unknown>
      >;
    const rpcOptions = () => {
      const dir = ctx.sessions.current()?.directory;
      return dir ? { location: { directory: dir } } : {};
    };

    const refreshStatus = async () => {
      try {
        const next = (await rpc().status({}, rpcOptions())) as LeakGuardStatusPayload;
        setStatus(next);
      } catch {
        // Ignore transient startup RPC errors.
      }
    };

    const refreshLogs = async (filter = logFilter()) => {
      try {
        const next = (await rpc().logs({ filter }, rpcOptions())) as LeakGuardLogsPayload;
        setLogs(next);
      } catch {
        // Ignore
      }
    };

    const runAction = async (label: string, fn: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      try {
        const res = (await fn()) as LeakGuardActionResult;
        if (res?.status) setStatus(res.status);
        ctx.toast.show({
          title: "Leak Guard",
          description: res.message || label,
          variant: res.ok ? "success" : "error",
          duration: 3000,
        });
        await refreshLogs();
        return Boolean(res?.ok ?? true);
      } catch (error) {
        ctx.toast.show({
          title: label,
          description: formatRpcError(error),
          variant: "error",
          duration: 5000,
        });
        return false;
      } finally {
        setBusy(false);
      }
    };

    const updateField = (mutate: (draft: LeakGuardConfig) => void, label: string): Promise<boolean> => {
      const draft = cloneConfig(status().config);
      mutate(draft);
      return runAction(label, () => rpc().updateConfig({ config: draft }, rpcOptions()));
    };

    const toggleEnabled = () => {
      if (busy()) return;
      const nextEnabled = !status().enabled;
      void runAction(
        nextEnabled ? "Enable Leak Guard" : "Pause Leak Guard",
        () => rpc().setEnabled({ enabled: nextEnabled }, rpcOptions()),
      );
    };

    createEffect(() => {
      void refreshStatus();
      void refreshLogs();
      const timer = setInterval(() => {
        void refreshStatus();
      }, 15000);
      onCleanup(() => clearInterval(timer));
    });

    ctx.add(Style, TITLEBAR_PILL_CSS);

    ctx.add(SettingsPage, {
      id: ctx.id,
      title: "Leak Guard",
      icon: "shield",
      entries: [
        {
          id: "show-bubble",
          title: "Show prompt bubble",
          description: "Show the Leak Guard bubble above the prompt input",
        },
        {
          id: "show-header-button",
          title: "Show header toggle button",
          description: "Show the Leak Guard toggle button in the window header",
        },
      ],
      render: () => {
        const s = () => status();
        const cfg = () => status().config;
        const audit = () => status().audit;
        const companions = () => status().companions ?? [];
        const missingCompanions = () => companions().filter((c) => !c.installed);
        const outdatedPlugins = () => getOutdatedPlugins(status());
        const filteredFindings = () => {
          const sev = auditSeverityFilter();
          const q = auditSearch().trim().toLowerCase();
          return audit().findings.filter((f) => {
            if (sev !== "all" && (f.severity as string) !== sev) return false;
            if (!q) return true;
            return (
              f.key.toLowerCase().includes(q) ||
              f.message.toLowerCase().includes(q) ||
              f.severity.toLowerCase().includes(q) ||
              f.scope.toLowerCase().includes(q) ||
              f.current.toLowerCase().includes(q) ||
              f.recommended.toLowerCase().includes(q)
            );
          });
        };

        return (
          <div style={{ display: "flex", "flex-direction": "column", gap: "16px", padding: "12px 0" }}>
            {/* Status & Presets */}
            <div style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px" }}>
              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px" }}>
                <div>
                  <div style={{ "font-weight": 600, "font-size": "14px" }}>Leak Guard Protection</div>
                  <div style={{ "font-size": "12px", opacity: 0.75 }}>
                    Closes websearch, webfetch redirects, remote Git references, integrations, push notifications, and LLM secret leaks.
                  </div>
                </div>
                <ctx.ui.Button
                  variant={s().enabled ? "neutral" : "contrast"}
                  disabled={busy()}
                  onClick={toggleEnabled}
                >
                  {s().enabled ? "Pause" : "Enable"}
                </ctx.ui.Button>
              </div>

              <div style={{ display: "flex", gap: "8px", "margin-top": "12px", "flex-wrap": "wrap" }}>
                <For each={PRESETS}>
                  {(preset) => (
                    <ctx.ui.Button
                      variant={cfg().preset === preset.id ? "contrast" : "neutral"}
                      size="small"
                      disabled={busy()}
                      onClick={() =>
                        void runAction(`Apply ${preset.name}`, () =>
                          rpc().applyPreset({ preset: preset.id as PresetId }, rpcOptions()),
                        )
                      }
                    >
                      {preset.name}
                    </ctx.ui.Button>
                  )}
                </For>
              </div>
            </div>

            {/* Interface */}
            <ctx.ui.SettingsSection title="Interface">
              <ctx.ui.SettingsRow
                id="show-bubble"
                title="Show prompt bubble"
                description="Show the Leak Guard bubble above the prompt input with protection status and quick actions."
              >
                <ctx.ui.Switch
                  label="Show prompt bubble"
                  hideLabel
                  checked={cfg().showBubble}
                  disabled={busy()}
                  onChange={(checked) =>
                    updateField(
                      (d) => {
                        d.showBubble = checked;
                      },
                      checked ? "Show prompt bubble" : "Hide prompt bubble",
                    )
                  }
                />
              </ctx.ui.SettingsRow>
              <ctx.ui.SettingsRow
                id="show-header-button"
                title="Show header toggle button"
                description="Show the Leak Guard toggle button in the window header to enable or pause Leak Guard."
              >
                <ctx.ui.Switch
                  label="Show header toggle button"
                  hideLabel
                  checked={cfg().showHeaderButton}
                  disabled={busy()}
                  onChange={(checked) =>
                    updateField(
                      (d) => {
                        d.showHeaderButton = checked;
                      },
                      checked ? "Show header toggle button" : "Hide header toggle button",
                    )
                  }
                />
              </ctx.ui.SettingsRow>
            </ctx.ui.SettingsSection>

            {/* Companion Sandboxes */}
            <Show when={companions().length > 0}>
              <div
                style={{
                  border:
                    missingCompanions().length > 0
                      ? "1px solid rgba(194, 138, 43, 0.45)"
                      : "1px solid var(--border-weak-base)",
                  background:
                    missingCompanions().length > 0
                      ? "rgba(194, 138, 43, 0.06)"
                      : "transparent",
                  "border-radius": "10px",
                  padding: "14px",
                  display: "flex",
                  "flex-direction": "column",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
                  <div>
                    <div style={{ "font-weight": 600, "font-size": "14px" }}>
                      Companion Sandbox Plugins
                    </div>
                    <div style={{ "font-size": "12px", opacity: 0.85, "margin-top": "2px" }}>
                      <Show
                        when={missingCompanions().length > 0}
                        fallback="Both companion sandbox plugins are installed alongside Leak Guard."
                      >
                        <strong>Strongly recommended:</strong> Leak Guard stops network and secret leaks, but it does not restrict what files, shell commands, or MCP tools the agent can run. Install these companion sandboxes to gain real control over what the agent can and cannot do.
                      </Show>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
                    <ctx.ui.Button
                      variant="neutral"
                      size="small"
                      disabled={busy()}
                      onClick={() =>
                        void runAction("Check for plugin updates", async () => {
                          const next = (await rpc().checkUpdates({}, rpcOptions())) as LeakGuardStatusPayload;
                          const count = getOutdatedPlugins(next).length;
                          return {
                            ok: true,
                            message:
                              count > 0
                                ? `${count} plugin update(s) available.`
                                : "All installed security plugins are up to date.",
                            status: next,
                          };
                        })
                      }
                    >
                      Check Updates
                    </ctx.ui.Button>
                    <Show when={status().selfUpdate?.updateAvailable}>
                      <ctx.ui.Button
                        variant="contrast"
                        size="small"
                        disabled={busy()}
                        onClick={() =>
                          void runAction("Update opencode-leak-guard", () =>
                            rpc().updatePlugin({ id: "opencode-leak-guard" }, rpcOptions()),
                          )
                        }
                      >
                        Update Leak Guard (v{status().selfUpdate?.latestVersion})
                      </ctx.ui.Button>
                    </Show>
                    <Show when={outdatedPlugins().length > 1}>
                      <ctx.ui.Button
                        variant="contrast"
                        size="small"
                        disabled={busy()}
                        onClick={() =>
                          void runAction("Update all security plugins", () =>
                            rpc().updatePlugin({ id: "all" }, rpcOptions()),
                          )
                        }
                      >
                        Update All
                      </ctx.ui.Button>
                    </Show>
                    <Show when={missingCompanions().length > 1}>
                      <ctx.ui.Button
                        variant="contrast"
                        size="small"
                        disabled={busy()}
                        onClick={() =>
                          void runAction("Install companion sandboxes", () =>
                            rpc().installCompanion({ id: "all" }, rpcOptions()),
                          )
                        }
                      >
                        Install Both
                      </ctx.ui.Button>
                    </Show>
                  </div>
                </div>

                <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                  <For each={companions()}>
                    {(comp) => {
                      const badge = () =>
                        comp.failedError
                          ? { label: "Failed", color: "#d0605e", bg: "rgba(185, 74, 72, 0.14)", border: "rgba(185, 74, 72, 0.35)" }
                          : comp.pendingRestart
                            ? { label: "Restart OpenCode", color: "#c28a2b", bg: "rgba(194, 138, 43, 0.14)", border: "rgba(194, 138, 43, 0.35)" }
                            : comp.installed
                              ? { label: "Installed", color: "#3f8f5b", bg: "rgba(63, 143, 91, 0.14)", border: "rgba(63, 143, 91, 0.35)" }
                              : { label: "Not installed", color: "#c28a2b", bg: "rgba(194, 138, 43, 0.14)", border: "rgba(194, 138, 43, 0.35)" };

                      return (
                        <div
                          style={{
                            display: "flex",
                            "justify-content": "space-between",
                            "align-items": "center",
                            gap: "12px",
                            padding: "10px",
                            "border-radius": "8px",
                            border: "1px solid var(--border-weak-base)",
                            background: "var(--surface-base)",
                            "flex-wrap": "wrap",
                          }}
                        >
                          <div style={{ flex: "1 1 260px" }}>
                            <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                              <strong style={{ "font-size": "13px" }}>{comp.title}</strong>
                              <span
                                style={{
                                  "font-size": "11px",
                                  padding: "2px 7px",
                                  "border-radius": "999px",
                                  color: badge().color,
                                  background: badge().bg,
                                  border: `1px solid ${badge().border}`,
                                  "font-weight": 600,
                                }}
                              >
                                {badge().label}
                              </span>
                            </div>
                            <div style={{ "font-size": "12px", opacity: 0.8, "margin-top": "3px" }}>
                              {comp.installed ? comp.summary : comp.recommendation}
                            </div>
                            <Show when={comp.failedError}>
                              <div style={{ "font-size": "11px", color: "#d0605e", "margin-top": "3px" }}>
                                {comp.failedError}
                              </div>
                            </Show>
                          </div>

                          <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                            <Show when={comp.updateAvailable && comp.latestVersion}>
                              <ctx.ui.Button
                                variant="contrast"
                                size="small"
                                disabled={busy()}
                                onClick={() =>
                                  void runAction(`Update ${comp.title}`, () =>
                                    rpc().updatePlugin({ id: comp.id }, rpcOptions()),
                                  )
                                }
                              >
                                Update to v{comp.latestVersion}
                              </ctx.ui.Button>
                            </Show>
                            <ctx.ui.Button
                              variant="neutral"
                              size="small"
                              icon="github"
                              onClick={() => void ctx.system.openExternal(comp.repoUrl)}
                            >
                              GitHub
                            </ctx.ui.Button>
                            <ctx.ui.Button
                              variant="neutral"
                              size="small"
                              icon="cube"
                              onClick={() => void ctx.system.openExternal(comp.npmUrl)}
                            >
                              npm
                            </ctx.ui.Button>
                            <Show when={!comp.installed}>
                              <ctx.ui.Button
                                variant="contrast"
                                size="small"
                                disabled={busy()}
                                onClick={() =>
                                  void runAction(`Install ${comp.title}`, () =>
                                    rpc().installCompanion({ id: comp.id }, rpcOptions()),
                                  )
                                }
                              >
                                Install {comp.title}
                              </ctx.ui.Button>
                            </Show>
                          </div>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>
            </Show>

            {/* Policy Controls */}
            <div style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px", display: "flex", "flex-direction": "column", gap: "10px" }}>
              <div style={{ "font-weight": 600, "font-size": "14px" }}>Channel Policies</div>

              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "font-size": "13px", gap: "12px", "flex-wrap": "wrap" }}>
                <span>WebSearch / CodeSearch</span>
                <SegmentedControl
                  value={cfg().websearch.mode}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "prompt", label: "Prompt", tone: "caution" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.websearch.mode = v; }, "Update websearch mode")}
                />
              </div>

              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "font-size": "13px", gap: "12px", "flex-wrap": "wrap" }}>
                <span>WebFetch Redirect Guard</span>
                <SegmentedControl
                  value={cfg().webfetch.mode}
                  disabled={busy()}
                  options={[
                    { value: "redirect-guard", label: "Redirect Guard", tone: "safe" },
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.webfetch.mode = v; }, "Update webfetch mode")}
                />
              </div>

              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "font-size": "13px", gap: "12px", "flex-wrap": "wrap" }}>
                <span>Remote Git References</span>
                <SegmentedControl
                  value={cfg().references.mode}
                  disabled={busy()}
                  options={[
                    { value: "block-remote", label: "Block Remote", tone: "safe" },
                    { value: "allowlist", label: "Allowlist", tone: "caution" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.references.mode = v; }, "Update references mode")}
                />
              </div>

              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "font-size": "13px", gap: "12px", "flex-wrap": "wrap" }}>
                <span>Integrations</span>
                <SegmentedControl
                  value={cfg().integrations.mode}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "allowlist", label: "Allowlist", tone: "caution" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.integrations.mode = v; }, "Update integrations mode")}
                />
              </div>

              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "font-size": "13px", gap: "12px", "flex-wrap": "wrap" }}>
                <span>Push Notifications</span>
                <SegmentedControl
                  value={cfg().push.mode}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "redact", label: "Redact Secrets", tone: "caution" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.push.mode = v; }, "Update push mode")}
                />
              </div>

              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "font-size": "13px", gap: "12px", "flex-wrap": "wrap" }}>
                <span>LLM Outbound Secret Scan</span>
                <SegmentedControl
                  value={cfg().llmGuard.secretScan}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "redact", label: "Redact", tone: "caution" },
                    { value: "off", label: "Off", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.llmGuard.secretScan = v; }, "Update secret scan")}
                />
              </div>

              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "font-size": "13px", gap: "12px", "flex-wrap": "wrap" }}>
                <span>Local-Only LLM Endpoints</span>
                <SegmentedControl
                  value={cfg().llmGuard.localOnly ? "on" : "off"}
                  disabled={busy()}
                  options={[
                    { value: "on", label: "On", tone: "safe" },
                    { value: "off", label: "Off", tone: "neutral" },
                  ]}
                  onChange={(v) => updateField((d) => { d.llmGuard.localOnly = v === "on"; }, "Toggle localOnly")}
                />
              </div>

              <Show when={cfg().llmGuard.localOnly}>
                <PolicyListEditorView
                  ui={ctx.ui}
                  monoFont={ctx.appearance.font("mono")}
                  busy={busy}
                  title="Allowed LLM Endpoints"
                  description="Specific URLs (with optional port) permitted even when Local-Only LLM Endpoints is enabled."
                  placeholder="e.g. https://nas.local:8080 or https://10.0.0.200"
                  emptyText="No allowed LLM endpoints configured"
                  items={() => cfg().llmGuard.allowedBaseUrls}
                  onSave={(entries) => {
                    const invalid = entries.find((entry) => !isValidLlmEndpointUrl(entry));
                    if (invalid) {
                      ctx.toast.show({
                        title: "Leak Guard",
                        description: `Invalid endpoint URL "${invalid}" (must include http://, https://, ws://, or wss://)`,
                        variant: "error",
                        duration: 4000,
                      });
                      return false;
                    }
                    return updateField(
                      (d) => {
                        d.llmGuard.allowedBaseUrls = entries;
                      },
                      "Update allowed LLM endpoints",
                    );
                  }}
                />
              </Show>

              <label style={{ display: "flex", "flex-direction": "column", gap: "4px", "font-size": "12px" }}>
                <span>WebFetch Denied Domains (comma-separated)</span>
                <input
                  type="text"
                  value={deniedDomainsDraft() ?? formatListInput(cfg().webfetch.deniedDomains)}
                  onFocus={() => setDeniedDomainsDraft(formatListInput(cfg().webfetch.deniedDomains))}
                  onInput={(e) => setDeniedDomainsDraft(e.currentTarget.value)}
                  onBlur={(e) => {
                    const nextDomains = parseListInput(e.currentTarget.value);
                    setDeniedDomainsDraft(null);
                    void updateField((d) => {
                      d.webfetch.deniedDomains = nextDomains;
                    }, "Update denied domains");
                  }}
                  placeholder="e.g. pastebin.com, *.ngrok.io"
                />
              </label>
            </div>

            {/* Settings hardening audit */}
            <div style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px" }}>
              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px" }}>
                <button
                  type="button"
                  onClick={() => setAuditExpanded((v) => !v)}
                  style={{
                    display: "flex",
                    "align-items": "center",
                    gap: "8px",
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    color: "inherit",
                    "text-align": "left",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ "font-size": "12px", opacity: 0.75 }}>{auditExpanded() ? "▾" : "▸"}</span>
                  <div>
                    <div style={{ "font-weight": 600, "font-size": "14px" }}>
                      Settings hardening audit ({audit().highCount} high, {audit().mediumCount} medium)
                    </div>
                    <div style={{ "font-size": "12px", opacity: 0.75 }}>{audit().globalConfigPath}</div>
                  </div>
                </button>
                <ctx.ui.Button
                  variant="neutral"
                  disabled={busy()}
                  onClick={() =>
                    void runAction("Harden opencode.json", () =>
                      rpc().applyHardening({}, rpcOptions()),
                    )
                  }
                >
                  Apply Hardened Config
                </ctx.ui.Button>
              </div>

              <Show when={auditExpanded()}>
                <Show
                  when={audit().findings.length > 0}
                  fallback={
                    <div style={{ "margin-top": "10px", "font-size": "12px", color: "#3f8f5b" }}>
                      No opencode.json hardening issues found.
                    </div>
                  }
                >
                  <div style={{ display: "flex", gap: "8px", "margin-top": "10px", "align-items": "center", "flex-wrap": "wrap" }}>
                    <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
                      <For
                        each={[
                          { id: "all", label: `All (${audit().findings.length})` },
                          { id: "high", label: `High (${audit().highCount})` },
                          { id: "medium", label: `Medium (${audit().mediumCount})` },
                          { id: "info", label: `Info (${audit().infoCount})` },
                        ] as const}
                      >
                        {(btn) => {
                          const active = () => auditSeverityFilter() === btn.id;
                          const sevStyle = btn.id === "all" ? undefined : AUDIT_SEVERITY_STYLES[btn.id];
                          return (
                            <button
                              type="button"
                              onClick={() => setAuditSeverityFilter(btn.id)}
                              style={{
                                padding: "4px 8px",
                                "border-radius": "6px",
                                "font-size": "12px",
                                background: sevStyle ? (active() ? sevStyle.bgActive : sevStyle.bg) : undefined,
                                border: sevStyle
                                  ? `1px solid ${active() ? sevStyle.borderActive : sevStyle.border}`
                                  : active()
                                    ? "1px solid var(--border-strong-base)"
                                    : "1px solid var(--border-weak-base)",
                                color: sevStyle && active() ? sevStyle.badge : undefined,
                                "font-weight": active() ? 600 : 400,
                                cursor: "pointer",
                              }}
                            >
                              {btn.label}
                            </button>
                          );
                        }}
                      </For>
                    </div>
                    <input
                      type="text"
                      placeholder="Filter findings..."
                      value={auditSearch()}
                      onInput={(e) => setAuditSearch(e.currentTarget.value)}
                      style={{
                        flex: "1 1 160px",
                        "min-width": "140px",
                        padding: "4px 8px",
                        "border-radius": "6px",
                        border: "1px solid var(--border-weak-base)",
                        "font-size": "12px",
                      }}
                    />
                  </div>
                  <div
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "6px",
                      "margin-top": "8px",
                      height: "360px",
                      overflow: "auto",
                    }}
                  >
                    <Show
                      when={filteredFindings().length > 0}
                      fallback={<div style={{ "font-size": "12px", opacity: 0.65 }}>No matching findings.</div>}
                    >
                      <For each={filteredFindings()}>
                        {(f) => {
                          const sevStyle = AUDIT_SEVERITY_STYLES[f.severity as keyof typeof AUDIT_SEVERITY_STYLES] ?? AUDIT_SEVERITY_STYLES.info;
                          return (
                            <div
                              style={{
                                "font-size": "12px",
                                padding: "6px 8px",
                                "border-radius": "6px",
                                background: sevStyle.bg,
                                border: `1px solid ${sevStyle.border}`,
                                "border-left": `3px solid ${sevStyle.badge}`,
                              }}
                            >
                              <strong style={{ color: sevStyle.badge }}>[{f.severity.toUpperCase()}]</strong>{" "}
                              <strong>{f.key}</strong>: {f.message}{" "}
                              <span style={{ opacity: 0.75 }}>(current: {f.current} → recommended: {f.recommended})</span>
                            </div>
                          );
                        }}
                      </For>
                    </Show>
                  </div>
                </Show>
              </Show>
            </div>

            {/* Activity Log */}
            <div style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px" }}>
              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                <button
                  type="button"
                  onClick={() => setLogsExpanded((v) => !v)}
                  style={{
                    display: "flex",
                    "align-items": "center",
                    gap: "8px",
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    color: "inherit",
                    "font-weight": 600,
                    "font-size": "14px",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ "font-size": "12px", opacity: 0.75 }}>{logsExpanded() ? "▾" : "▸"}</span>
                  <span>Activity Log ({logs()?.entries.length ?? 0})</span>
                </button>
                <Show when={logsExpanded()}>
                  <div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
                    <SegmentedControl
                      value={logFilter()}
                      options={[
                        { value: "all", label: "All" },
                        { value: "blocked", label: "Blocked", tone: "open" },
                        { value: "redacted", label: "Redacted", tone: "caution" },
                        { value: "allowed", label: "Allowed", tone: "safe" },
                      ]}
                      onChange={(next) => {
                        setLogFilter(next);
                        void refreshLogs(next);
                      }}
                    />
                    <ctx.ui.Button
                      variant="neutral"
                      size="small"
                      disabled={busy()}
                      onClick={() =>
                        void runAction("Clear logs", async () => {
                          await rpc().clearLogs({}, rpcOptions());
                          return { ok: true, message: "Cleared activity log.", status: status() };
                        })
                      }
                    >
                      Clear
                    </ctx.ui.Button>
                  </div>
                </Show>
              </div>
              <Show when={logsExpanded()}>
                <div
                  style={{
                    display: "flex",
                    "flex-direction": "column",
                    gap: "4px",
                    "margin-top": "8px",
                    height: "220px",
                    overflow: "auto",
                    "font-family": "monospace",
                    "font-size": "11px",
                  }}
                >
                  <Show
                    when={(logs()?.entries.length ?? 0) > 0}
                    fallback={<div style={{ opacity: 0.65 }}>No recorded events yet.</div>}
                  >
                    <For each={logs()?.entries ?? []}>
                      {(entry) => {
                        const outStyle = ACTIVITY_OUTCOME_STYLES[entry.outcome] ?? ACTIVITY_OUTCOME_STYLES.warning;
                        return (
                          <div
                            style={{
                              padding: "4px 8px",
                              "border-radius": "6px",
                              background: outStyle.bg,
                              border: `1px solid ${outStyle.border}`,
                              "border-left": `3px solid ${outStyle.badge}`,
                            }}
                          >
                            <span style={{ opacity: 0.7 }}>{entry.ts}</span>{" "}
                            <strong style={{ color: outStyle.badge }}>[{entry.outcome}]</strong>{" "}
                            <span>{entry.category}: {entry.target} — {entry.reason}</span>
                          </div>
                        );
                      }}
                    </For>
                  </Show>
                </div>
              </Show>
            </div>

            {/* Links */}
            <ctx.ui.SettingsSection title="Links">
              <For each={LEAK_GUARD_LINKS}>
                {(link) => (
                  <ctx.ui.SettingsRow title={link.title} description={link.description}>
                    <ctx.ui.Button
                      variant="neutral"
                      icon={link.icon}
                      onClick={() => void ctx.system.openExternal(link.url)}
                    >
                      {link.label}
                    </ctx.ui.Button>
                  </ctx.ui.SettingsRow>
                )}
              </For>
            </ctx.ui.SettingsSection>
          </div>
        );
      },
    });

    ctx.add(ComposerPill, {
      id: "leak-guard",
      show: (input) => {
        const s = status();
        if (!s.config.showBubble) return undefined;

        const tone: ComposerPillTone = !s.enabled
          ? "danger"
          : s.audit.highCount > 0
            ? "warning"
            : "success";

        const missingCompanions = (s.companions ?? []).filter((c) => !c.installed);
        const rows: ComposerPillRow[] = [
          ...(missingCompanions.length > 0
            ? [
                {
                  id: "companions-missing",
                  label: `Install ${missingCompanions.map((c) => c.title).join(" & ")}`,
                  tone: "warning" as const,
                  run: () => ctx.layout.settings(ctx.id),
                },
              ]
            : []),
          {
            id: "websearch",
            label: `WebSearch: ${s.config.websearch.mode}`,
            tone: s.config.websearch.mode === "allow" ? "warning" : "success",
          },
          {
            id: "webfetch",
            label: `WebFetch: ${s.config.webfetch.mode}`,
            tone: s.config.webfetch.mode === "allow" ? "warning" : "success",
          },
          {
            id: "llm-scan",
            label: `LLM Secret Scan: ${s.config.llmGuard.secretScan}`,
            tone: s.config.llmGuard.secretScan === "off" ? "warning" : "success",
          },
          {
            id: "audit",
            label: `opencode.json: ${s.audit.highCount} high, ${s.audit.mediumCount} medium`,
            tone: s.audit.highCount > 0 ? "warning" : "success",
          },
          {
            id: "toggle",
            label: s.enabled ? "Pause Leak Guard" : "Enable Leak Guard",
            icon: "shield",
            tone: s.enabled ? "warning" : "success",
            run: toggleEnabled,
          },
          {
            id: "settings",
            label: "Leak Guard settings...",
            icon: "settings-gear",
            run: () => ctx.layout.settings(ctx.id),
          },
        ];

        return {
          id: "leak-guard",
          label: s.enabled
            ? s.audit.highCount > 0
              ? `Leak Guard (${s.audit.highCount} audit)`
              : "Leak Guard"
            : "Leak Guard (off)",
          icon: "shield",
          tone,
          rows,
        };
      },
    });

    ctx.add(TitlebarItem, () => {
      const s = status();
      if (!s.config.showHeaderButton) return undefined;

      const label = !s.enabled
        ? "Leak Guard off"
        : s.audit.highCount > 0
          ? `Leak Guard warnings (${s.audit.highCount})`
          : "Leak Guard active";

      return {
        id: "leak-guard",
        label,
        title: label,
        icon: "shield" as const,
        busy: busy(),
        pressed: s.enabled,
        run: toggleEnabled,
      };
    });

    ctx.add(Command, {
      id: "leak-guard.harden",
      title: "Leak Guard: Harden opencode.json",
      description: "Apply recommended security settings to opencode.json",
      run: () => void runAction("Harden opencode.json", () => rpc().applyHardening({}, rpcOptions())),
    });

    ctx.add(Command, {
      id: "leak-guard.toggle",
      title: "Leak Guard: Toggle enabled/paused",
      description: "Enable or pause Leak Guard runtime hooks",
      run: toggleEnabled,
    });
  },
});
