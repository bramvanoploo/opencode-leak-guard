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
import { createEffect, createSignal, For, type JSX, onCleanup, Show } from "solid-js";

import { type AuditLogFilter } from "./audit-log.js";

function formatLogTimestamp(ts: string): string {
  return ts.replace("T", " ").slice(0, 19);
}
import { cloneConfig, createDefaultConfig, PRESETS, type LeakGuardConfig, type PresetId } from "./config.js";
import {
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

const PRESET_COPY: Record<PresetId, string> = {
  balanced: "Blocks web search, remote links, integrations & push; guards web fetches and blocks secret leaks.",
  lockdown: "Blocks all web access and external links, and requires local or approved AI servers only.",
  "audit-only": "Allows all tools while still logging activity and checking your OpenCode config for risks.",
};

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

const PALETTE = {
  safe: { color: "#3f8f5b", rgb: "63, 143, 91" },
  caution: { color: "#c28a2b", rgb: "194, 138, 43" },
  danger: { color: "#d0605e", rgb: "185, 74, 72" },
  info: { color: "#8a99ad", rgb: "130, 145, 165" },
} as const;

const AUDIT_SEVERITY_STYLES = {
  high: {
    bg: `rgba(${PALETTE.danger.rgb}, 0.08)`,
    bgActive: `rgba(${PALETTE.danger.rgb}, 0.16)`,
    border: `rgba(${PALETTE.danger.rgb}, 0.25)`,
    borderActive: `rgba(${PALETTE.danger.rgb}, 0.65)`,
    badge: PALETTE.danger.color,
  },
  medium: {
    bg: `rgba(${PALETTE.caution.rgb}, 0.08)`,
    bgActive: `rgba(${PALETTE.caution.rgb}, 0.16)`,
    border: `rgba(${PALETTE.caution.rgb}, 0.25)`,
    borderActive: `rgba(${PALETTE.caution.rgb}, 0.65)`,
    badge: PALETTE.caution.color,
  },
  info: {
    bg: `rgba(${PALETTE.info.rgb}, 0.07)`,
    bgActive: `rgba(${PALETTE.info.rgb}, 0.15)`,
    border: `rgba(${PALETTE.info.rgb}, 0.22)`,
    borderActive: `rgba(${PALETTE.info.rgb}, 0.55)`,
    badge: PALETTE.info.color,
  },
} as const;

const ACTIVITY_OUTCOME_STYLES = {
  blocked: {
    bg: `rgba(${PALETTE.danger.rgb}, 0.08)`,
    border: `rgba(${PALETTE.danger.rgb}, 0.25)`,
    badge: PALETTE.danger.color,
  },
  redacted: {
    bg: `rgba(${PALETTE.caution.rgb}, 0.08)`,
    border: `rgba(${PALETTE.caution.rgb}, 0.25)`,
    badge: PALETTE.caution.color,
  },
  warning: {
    bg: `rgba(${PALETTE.caution.rgb}, 0.08)`,
    border: `rgba(${PALETTE.caution.rgb}, 0.25)`,
    badge: PALETTE.caution.color,
  },
  allowed: {
    bg: `rgba(${PALETTE.safe.rgb}, 0.08)`,
    border: `rgba(${PALETTE.safe.rgb}, 0.25)`,
    badge: PALETTE.safe.color,
  },
} as const;

const SEGMENT_TONES = {
  safe: {
    bg: `rgba(${PALETTE.safe.rgb}, 0.16)`,
    border: `rgba(${PALETTE.safe.rgb}, 0.55)`,
    color: PALETTE.safe.color,
  },
  caution: {
    bg: `rgba(${PALETTE.caution.rgb}, 0.16)`,
    border: `rgba(${PALETTE.caution.rgb}, 0.55)`,
    color: PALETTE.caution.color,
  },
  open: {
    bg: `rgba(${PALETTE.danger.rgb}, 0.16)`,
    border: `rgba(${PALETTE.danger.rgb}, 0.55)`,
    color: PALETTE.danger.color,
  },
  neutral: { bg: "var(--surface-raised-base)", border: "var(--border-strong-base)", color: "inherit" },
} as const;

const BADGE_TONES = {
  safe: {
    color: PALETTE.safe.color,
    bg: `rgba(${PALETTE.safe.rgb}, 0.14)`,
    border: `rgba(${PALETTE.safe.rgb}, 0.35)`,
  },
  caution: {
    color: PALETTE.caution.color,
    bg: `rgba(${PALETTE.caution.rgb}, 0.14)`,
    border: `rgba(${PALETTE.caution.rgb}, 0.35)`,
  },
  danger: {
    color: PALETTE.danger.color,
    bg: `rgba(${PALETTE.danger.rgb}, 0.14)`,
    border: `rgba(${PALETTE.danger.rgb}, 0.35)`,
  },
  neutral: {
    color: "inherit",
    bg: "var(--surface-raised-base)",
    border: "var(--border-weak-base)",
  },
} as const;

type BadgeTone = keyof typeof BADGE_TONES;
type SegmentTone = keyof typeof SEGMENT_TONES;

const ITEM_CARD_STYLE = {
  padding: "12px",
  "border-radius": "8px",
  border: "1px solid var(--border-weak-base)",
  background: "var(--surface-base)",
} as const;

function SettingsCard(props: {
  id?: string;
  border?: string;
  background?: string;
  children?: JSX.Element;
}) {
  // data-action mirrors id: settings-search entries reveal rows by data-action, not DOM id.
  return (
    <div
      id={props.id}
      data-action={props.id}
      style={{
        border: props.border ?? "1px solid var(--border-weak-base)",
        ...(props.background ? { background: props.background } : {}),
        "border-radius": "10px",
        padding: "16px",
        display: "flex",
        "flex-direction": "column",
        gap: "12px",
      }}
    >
      {props.children}
    </div>
  );
}

function StatusBadge(props: { tone: BadgeTone; label: string; dot?: boolean }) {
  const palette = () => BADGE_TONES[props.tone];
  return (
    <span
      style={{
        display: "inline-flex",
        "align-items": "center",
        "justify-content": "center",
        gap: "5px",
        "font-size": "11px",
        padding: "2px 8px",
        "border-radius": "999px",
        color: palette().color,
        background: palette().bg,
        border: `1px solid ${palette().border}`,
        "font-weight": 600,
        "white-space": "nowrap",
      }}
    >
      <Show when={props.dot}>
        <span
          style={{
            width: "6px",
            height: "6px",
            "border-radius": "999px",
            background: palette().color === "inherit" ? "currentColor" : palette().color,
            "flex-shrink": 0,
          }}
        />
      </Show>
      {props.label}
    </span>
  );
}

function InfoTip(props: { ui: GuiPluginContext["ui"]; text: string }) {
  const icon = () =>
    props.ui.Icon ? (
      <props.ui.Icon name="info" size="small" />
    ) : (
      <span style={{ "font-size": "11px", "font-weight": 600 }}>?</span>
    );
  const trigger = (
    <span
      tabindex="0"
      role="note"
      aria-label={props.text}
      style={{
        display: "inline-flex",
        "align-items": "center",
        "justify-content": "center",
        opacity: 0.6,
        cursor: "help",
        "vertical-align": "middle",
      }}
    >
      {icon()}
    </span>
  );
  return props.ui.Tooltip ? (
    <props.ui.Tooltip value={props.text}>{trigger}</props.ui.Tooltip>
  ) : (
    trigger
  );
}

function CalloutBanner(props: { tone: "danger" | "caution"; title?: string; message: string }) {
  const accent = () => PALETTE[props.tone];
  return (
    <div
      style={{
        "font-size": "12px",
        "line-height": "1.45",
        padding: "10px 12px",
        "border-radius": "8px",
        background: `rgba(${accent().rgb}, 0.08)`,
        border: `1px solid rgba(${accent().rgb}, 0.28)`,
        "border-left": `3px solid ${accent().color}`,
      }}
    >
      <Show when={props.title}>
        <strong style={{ color: accent().color }}>{props.title}: </strong>
      </Show>
      <span>{props.message}</span>
    </div>
  );
}

function StatPill(props: { label: string; value: string; tone?: BadgeTone }) {
  const dotColor = () =>
    props.tone && props.tone !== "neutral" ? BADGE_TONES[props.tone].color : undefined;
  return (
    <div
      style={{
        flex: "1 1 130px",
        padding: "8px 12px",
        "border-radius": "8px",
        border: "1px solid var(--border-weak-base)",
        background: "var(--surface-base)",
        display: "flex",
        "flex-direction": "column",
        gap: "2px",
      }}
    >
      <div style={{ "font-size": "11px", opacity: 0.68 }}>{props.label}</div>
      <div
        style={{
          display: "flex",
          "align-items": "center",
          gap: "6px",
          "font-size": "13px",
          "font-weight": 600,
        }}
      >
        <Show when={dotColor()}>
          <span
            style={{
              width: "7px",
              height: "7px",
              "border-radius": "999px",
              background: dotColor(),
              "flex-shrink": 0,
            }}
          />
        </Show>
        <span>{props.value}</span>
      </div>
    </div>
  );
}

function CollapsibleErrorNote(props: {
  ui: GuiPluginContext["ui"];
  error: string;
  monoFont?: string;
}) {
  const [open, setOpen] = createSignal(false);
  return (
    <div style={{ "margin-top": "6px" }}>
      <div style={{ display: "flex", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
        <StatusBadge tone="danger" label="Error" dot />
        <props.ui.Button
          variant="ghost"
          size="small"
          icon={open() ? "chevron-down" : "chevron-right"}
          onClick={() => setOpen((v) => !v)}
        >
          {open() ? "Hide error" : "View error"}
        </props.ui.Button>
      </div>
      <Show when={open()}>
        <div
          style={{
            "margin-top": "6px",
            padding: "8px 10px",
            "border-radius": "6px",
            border: `1px solid rgba(${PALETTE.danger.rgb}, 0.28)`,
            background: `rgba(${PALETTE.danger.rgb}, 0.08)`,
            color: PALETTE.danger.color,
            "font-size": "11px",
            "line-height": "1.45",
            "max-height": "160px",
            "overflow-y": "auto",
            "white-space": "pre-wrap",
            "word-break": "break-word",
            ...(props.monoFont ? { "font-family": props.monoFont } : {}),
          }}
        >
          {props.error}
        </div>
      </Show>
    </div>
  );
}

function CardHeader(props: {
  ui: GuiPluginContext["ui"];
  icon?: IconName;
  title: string;
  description?: string;
  badge?: { tone: BadgeTone; label: string; dot?: boolean };
  actions?: JSX.Element;
}) {
  return (
    <div
      style={{
        display: "flex",
        "justify-content": "space-between",
        "align-items": "flex-start",
        gap: "12px",
        "flex-wrap": "wrap",
      }}
    >
      <div style={{ flex: "1 1 240px" }}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
          <Show when={props.icon && props.ui.Icon}>
            <span style={{ display: "inline-flex", opacity: 0.85 }}>
              <props.ui.Icon name={props.icon!} size="normal" />
            </span>
          </Show>
          <div style={{ "font-weight": 600, "font-size": "14px" }}>{props.title}</div>
          <Show when={props.badge}>
            {(b) => <StatusBadge tone={b().tone} label={b().label} dot={b().dot} />}
          </Show>
        </div>
        <Show when={props.description}>
          <div style={{ "font-size": "12px", opacity: 0.72, "line-height": "1.45", "margin-top": "3px" }}>
            {props.description}
          </div>
        </Show>
      </div>
      <Show when={props.actions !== undefined}>
        <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
          {props.actions}
        </div>
      </Show>
    </div>
  );
}

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  tone?: SegmentTone;
  tooltip?: string;
}

function SegmentedControl<T extends string>(props: {
  ui?: GuiPluginContext["ui"];
  value: T;
  disabled?: boolean;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      style={{
        display: "inline-flex",
        gap: "3px",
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
          const button = (
            <button
              type="button"
              disabled={props.disabled}
              aria-pressed={active()}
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
                "white-space": "nowrap",
              }}
            >
              {opt.label}
            </button>
          );
          return opt.tooltip && props.ui?.Tooltip ? (
            <props.ui.Tooltip value={opt.tooltip}>{button}</props.ui.Tooltip>
          ) : (
            button
          );
        }}
      </For>
    </div>
  );
}

function SettingRow(props: {
  ui?: GuiPluginContext["ui"];
  id?: string;
  title: string;
  description?: string;
  descriptionFont?: string;
  tip?: string;
  divided?: boolean;
  children?: unknown;
}) {
  // data-action mirrors id: settings-search entries reveal rows by data-action, not DOM id.
  return (
    <div
      id={props.id}
      data-action={props.id}
      style={{
        display: "flex",
        "justify-content": "space-between",
        "align-items": "center",
        "font-size": "13px",
        gap: "12px",
        "flex-wrap": "wrap",
        ...(props.divided
          ? { "padding-top": "10px", "border-top": "1px solid var(--border-weak-base)" }
          : {}),
      }}
    >
      <div style={{ flex: "1 1 240px" }}>
        <div style={{ display: "flex", "align-items": "center", gap: "6px", "font-weight": 500, "flex-wrap": "wrap" }}>
          <span>{props.title}</span>
          <Show when={props.tip && props.ui}>
            <InfoTip ui={props.ui!} text={props.tip!} />
          </Show>
        </div>
        <Show when={props.description}>
          <div
            style={{
              "font-size": "12px",
              opacity: 0.72,
              "line-height": "1.4",
              "margin-top": "2px",
              ...(props.descriptionFont ? { "font-family": props.descriptionFont } : {}),
            }}
          >
            {props.description}
          </div>
        </Show>
      </div>
      <Show when={props.children !== undefined}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
          {props.children as never}
        </div>
      </Show>
    </div>
  );
}

const TITLEBAR_PILL_CSS = `
.opencode-scope-tablist {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.opencode-scope-tablist::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}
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

function RuleListEditor(props: {
  ui: GuiPluginContext["ui"];
  monoFont: string;
  title: string;
  description: string;
  tip?: string;
  placeholder: string;
  emptyText: string;
  divided?: boolean;
  splitCommas?: boolean;
  busy: () => boolean;
  items: () => string[];
  onSave: (next: string[]) => boolean | Promise<boolean>;
}) {
  const [draft, setDraft] = createSignal("");
  const addItem = async () => {
    if (props.busy()) return;
    const raw = draft().trim();
    if (!raw) return;
    const entries = props.splitCommas === false ? [raw] : parseListInput(raw);
    if (entries.length === 0) return;
    const current = props.items();
    const merged = [...current];
    let added = false;
    for (const val of entries) {
      if (!merged.includes(val)) {
        merged.push(val);
        added = true;
      }
    }
    if (!added) {
      setDraft("");
      return;
    }
    const saved = await props.onSave(merged);
    if (saved !== false) {
      setDraft("");
    }
  };
  return (
    <SettingRow
      ui={props.ui}
      title={props.title}
      description={props.description}
      tip={props.tip}
      divided={props.divided}
    >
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
          <Show
            when={props.items().length > 0}
            fallback={
              <div style={{ opacity: "0.6", "font-size": "12px", padding: "2px 0" }}>
                {props.emptyText}
              </div>
            }
          >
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
          </Show>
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
            size="small"
            disabled={props.busy()}
            onClick={() => void addItem()}
          >
            Add
          </props.ui.Button>
        </div>
      </div>
    </SettingRow>
  );
}

function projectDisplayName(dir: string, explicitName?: string): string {
  if (explicitName && explicitName.trim()) return explicitName.trim();
  const normalized = dir.replace(/\/+$/, "");
  const parts = normalized.split("/");
  return parts[parts.length - 1] || normalized || "Project";
}

interface KnownProjectEntry {
  directory: string;
  name: string;
  isCurrent: boolean;
}

function collectKnownProjects(ctx: GuiPluginContext): KnownProjectEntry[] {
  const seen = new Set<string>();
  const out: KnownProjectEntry[] = [];
  const current = ctx.sessions?.current?.();
  const currentDir =
    current?.listedProject?.worktree || current?.project?.worktree || current?.directory;

  const addProject = (dir: unknown, name?: string, isCurrent = false): void => {
    if (typeof dir !== "string" || !dir.trim()) return;
    const normalized = dir.replace(/\/+$/, "") || "/";
    if (seen.has(normalized)) return;
    seen.add(normalized);
    out.push({
      directory: normalized,
      name: projectDisplayName(normalized, name),
      isCurrent,
    });
  };

  if (currentDir) {
    addProject(currentDir, current?.listedProject?.name ?? current?.project?.name, true);
  }

  for (const session of ctx.sessions?.list?.() ?? []) {
    const loc = session.location as { directory?: string; project?: { directory?: string; name?: string } } | undefined;
    addProject(loc?.project?.directory ?? loc?.directory, loc?.project?.name, false);
  }

  const serversApi = (ctx as unknown as { servers?: { list?: () => Array<{ data?: { project?: Array<{ worktree?: string; name?: string }> } }> } }).servers;
  for (const server of serversApi?.list?.() ?? []) {
    const projects = Array.isArray(server?.data?.project) ? server.data.project : [];
    for (const proj of projects) {
      addProject(proj?.worktree, proj?.name, false);
    }
  }

  return out;
}

export default Plugin.define({
  setup(ctx) {
    const [status, setStatus] = createSignal<LeakGuardStatusPayload>(DEFAULT_STATUS);
    const [busy, setBusy] = createSignal(false);
    const [logs, setLogs] = createSignal<LeakGuardLogsPayload | null>(null);
    const [logFilter, setLogFilter] = createSignal<AuditLogFilter>("all");
    const [logQuery, setLogQuery] = createSignal("");
    const [auditSeverityFilter, setAuditSeverityFilter] = createSignal<"all" | "high" | "medium" | "info">("all");
    const [auditSearch, setAuditSearch] = createSignal("");
    const [auditExpanded, setAuditExpanded] = createSignal(false);
    const [logsExpanded, setLogsExpanded] = createSignal(false);
    const [advancedOpen, setAdvancedOpen] = createSignal(false);
    const [activeTab, setActiveTab] = createSignal<string>("global");
    const [tabStatusState, setTabStatusState] = createSignal<
      { dir: string; state: "loading" | "ok" | "error"; payload?: LeakGuardStatusPayload } | undefined
    >(undefined);

    const knownProjects = () => collectKnownProjects(ctx);
    const currentProject = () => knownProjects().find((p) => p.isCurrent);
    const currentProjectDir = () => currentProject()?.directory ?? ctx.sessions.current()?.directory;
    // A tab whose project left the session list is no longer a project tab; it
    // renders the global view instead of hanging on a stale per-tab state.
    const isProjectTab = () =>
      activeTab() !== "global" && knownProjects().some((p) => p.directory === activeTab());
    // The Global tab and the current project are served by the global status
    // fetch; every other project tab has its own per-tab fetch state.
    const servesFromGlobalStatus = (tab: string) => tab === "global" || tab === currentProjectDir();
    // Single source of truth for what the active tab can render. A project tab
    // must never silently show another project's status: if its OpenCode
    // instance is unreachable, say so instead of falling back.
    const tabStatusView = ():
      | { state: "ready"; payload: LeakGuardStatusPayload }
      | { state: "loading" }
      | { state: "error" } => {
      const tab = activeTab();
      // Global, the current project, and orphaned tabs (project gone from the
      // session list) are served by the global status; real project tabs have
      // their own per-tab fetch state.
      if (!isProjectTab() || servesFromGlobalStatus(tab)) return { state: "ready", payload: status() };
      const ts = tabStatusState();
      if (ts?.dir === tab && ts.state === "ok" && ts.payload) return { state: "ready", payload: ts.payload };
      if (ts?.dir === tab && ts.state === "error") return { state: "error" };
      return { state: "loading" };
    };
    const displayedStatus = (): LeakGuardStatusPayload => {
      const view = tabStatusView();
      return view.state === "ready" ? view.payload : DEFAULT_STATUS;
    };
    const hasProjectOverrides = () => (status().projectOverrideKeys ?? []).length > 0;
    const openSettingsScope = (scope: string) => {
      setActiveTab(scope);
      if (!servesFromGlobalStatus(scope)) void refreshTabStatus(scope);
      ctx.layout.settings(ctx.id);
    };

    const monoFont = () => ctx.appearance?.font("mono") ?? "monospace";

    const rpc = () =>
      ctx.client.rpc(LeakGuardRpc as never) as unknown as Record<
        string,
        (input: unknown, opts?: unknown) => Promise<unknown>
      >;
    const rpcOptions = (directoryOverride?: string) => {
      const dir = directoryOverride ?? ctx.sessions.current()?.directory;
      return dir ? { location: { directory: dir } } : {};
    };
    const targetRpcOptions = () =>
      isProjectTab() ? rpcOptions(activeTab()) : rpcOptions();

    const refreshTabStatus = async (directory: string) => {
      const prev = tabStatusState();
      if (!prev || prev.dir !== directory) setTabStatusState({ dir: directory, state: "loading" });
      try {
        const next = (await rpc().status({}, rpcOptions(directory))) as LeakGuardStatusPayload;
        setTabStatusState({ dir: directory, state: "ok", payload: next });
      } catch {
        setTabStatusState({ dir: directory, state: "error" });
      }
    };

    const refreshStatus = async () => {
      try {
        const next = (await rpc().status({}, rpcOptions())) as LeakGuardStatusPayload;
        setStatus(next);
        const tab = activeTab();
        if (!servesFromGlobalStatus(tab)) {
          await refreshTabStatus(tab);
        }
      } catch {
        // Ignore transient startup RPC errors.
      }
    };

    const refreshLogs = async (filter = logFilter()) => {
      try {
        const next = (await rpc().logs({ filter }, targetRpcOptions())) as LeakGuardLogsPayload;
        setLogs(next);
      } catch {
        // Ignore
      }
    };

    const runAction = async (label: string, fn: () => Promise<unknown>): Promise<boolean> => {
      if (busy()) return false;
      setBusy(true);
      try {
        const res = (await fn()) as LeakGuardActionResult;
        if (res?.status) {
          if (isProjectTab() && !servesFromGlobalStatus(activeTab())) {
            setTabStatusState({ dir: activeTab(), state: "ok", payload: res.status });
          } else {
            setStatus(res.status);
          }
        }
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
      // Before the first status lands, status().config is still defaults; saving it would clobber the saved config.
      if (busy() || !status().configPath) return Promise.resolve(false);
      const s = displayedStatus();
      const base = isProjectTab() ? s.config : (s.globalConfig ?? s.config);
      const draft = cloneConfig(base);
      mutate(draft);
      const scope = isProjectTab() ? "project" : "global";
      return runAction(label, () => rpc().updateConfig({ config: draft, scope }, targetRpcOptions()));
    };

    const resetAllProjectOverrides = (): Promise<boolean> =>
      runAction("Reset project overrides", () =>
        rpc().updateConfig({ scope: "project", resetAll: true }, targetRpcOptions()),
      );

    const setEnabled = (nextEnabled: boolean) => {
      if (busy()) return;
      void runAction(
        nextEnabled ? "Enable Leak Guard" : "Pause Leak Guard",
        () => rpc().setEnabled({ enabled: nextEnabled }, rpcOptions()),
      );
    };

    const toggleEnabled = () => setEnabled(!status().enabled);

    const openConfigFile = async (overridePath?: string) => {
      const path = overridePath ?? status().configPath;
      if (!path) return;
      try {
        if (ctx.desktop) {
          await ctx.desktop.launch(path);
          return;
        }
        await ctx.system.copy(path);
        ctx.toast.show({
          title: "Leak Guard",
          description: `Copied config path: ${path}`,
          duration: 3000,
        });
      } catch (error) {
        ctx.toast.show({
          title: "Leak Guard",
          description: `Could not open ${path}: ${formatRpcError(error)}`,
          variant: "error",
          duration: 5000,
        });
      }
    };

    void refreshStatus();
    void refreshLogs();

    let effectInitialized = false;
    createEffect(() => {
      void ctx.sessions.current()?.directory;
      if (effectInitialized) {
        void refreshStatus();
        void refreshLogs();
      }
      effectInitialized = true;
      const timer = setInterval(() => {
        void refreshStatus();
      }, 15000);
      (timer as { unref?: () => void }).unref?.();
      onCleanup(() => clearInterval(timer));
    });

    const getProtectionState = (s: LeakGuardStatusPayload): {
      label: string;
      tone: BadgeTone;
      pillTone: ComposerPillTone;
      pillLabel: string;
      titlebarLabel: string;
    } => {
      if (!s.enabled) {
        return {
          label: "Paused",
          tone: "danger",
          pillTone: "danger",
          pillLabel: "Leak Guard (off)",
          titlebarLabel: "Leak Guard off",
        };
      }
      if (s.config.preset === "audit-only" || s.config.llmGuard.secretScan === "off") {
        return {
          label: "Partially protected",
          tone: "caution",
          pillTone: "warning",
          pillLabel: "Leak Guard (partial)",
          titlebarLabel: "Leak Guard warnings (partial)",
        };
      }
      if (s.audit.highCount > 0) {
        return {
          label: "Action recommended",
          tone: "caution",
          pillTone: "warning",
          pillLabel: `Leak Guard (${s.audit.highCount} audit)`,
          titlebarLabel: `Leak Guard warnings (${s.audit.highCount})`,
        };
      }
      return {
        label: "Protected",
        tone: "safe",
        pillTone: "success",
        pillLabel: "Leak Guard",
        titlebarLabel: "Leak Guard active",
      };
    };

    ctx.add(Style, TITLEBAR_PILL_CSS);

    ctx.add(SettingsPage, {
      id: ctx.id,
      title: "Leak Guard",
      icon: "shield",
      entries: [
        {
          id: "leak-guard-enabled",
          title: "Enable Leak Guard",
          description: "Stop secrets and private data from leaking to the internet",
        },
        {
          id: "channel-policies",
          title: "Data leak rules",
          description: "Control web search, web fetch, remote Git links, integrations, and notifications",
        },
        {
          id: "ai-privacy",
          title: "AI privacy & secret scanning",
          description: "Scan outgoing prompts for API keys and optionally restrict to local AI servers",
        },
        {
          id: "security-check",
          title: "OpenCode security check",
          description: "Audit and harden opencode.json settings in one click",
        },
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
        const s = () => displayedStatus();
        const isUnconfiguredProjectTab = () =>
          isProjectTab() &&
          !s().projectConfigExists &&
          (s().projectOverrideKeys ?? []).length === 0;
        // Project tabs render the merged config so editors match what updateField saves and the safe merge enforces.
        const cfg = () =>
          isProjectTab()
            ? s().config
            : (s().globalConfig ?? s().config);
        const audit = () => s().audit;
        const companions = () => s().companions ?? [];
        const missingCompanions = () => companions().filter((c) => !c.installed);
        // The suite is the companions plus Leak Guard itself; derive it so the badge follows the plugin list.
        const suiteTotal = () => companions().length + 1;
        const outdatedPlugins = () => getOutdatedPlugins(s());
        const selectTab = (tab: string) => {
          setActiveTab(tab);
          if (!servesFromGlobalStatus(tab)) {
            void refreshTabStatus(tab);
          }
          void refreshLogs();
        };
        const projects = () => knownProjects();

        const heroBadge = (): { label: string; tone: BadgeTone } => {
          if (isProjectTab()) {
            if (isUnconfiguredProjectTab()) return { label: "Not configured", tone: "neutral" };
            const count = (s().projectOverrideKeys ?? []).length;
            return count > 0
              ? { label: `${count} overridden`, tone: "caution" }
              : { label: "No overrides", tone: "neutral" };
          }
          return getProtectionState(s());
        };

        const secretScanStatus = (): { label: string; tone: BadgeTone } => {
          if (isUnconfiguredProjectTab()) return { label: "Not set", tone: "neutral" };
          const mode = cfg().llmGuard.secretScan;
          if (mode === "block") return { label: "Blocking secrets", tone: "safe" };
          if (mode === "redact") return { label: "Hiding secrets", tone: "caution" };
          return { label: "Scanning off", tone: "danger" };
        };

        const auditStatus = (): { label: string; tone: BadgeTone } => {
          const { highCount, mediumCount } = audit();
          if (highCount > 0) return { label: `${highCount} high · ${mediumCount} medium`, tone: "danger" };
          if (mediumCount > 0) return { label: `${mediumCount} medium`, tone: "caution" };
          return { label: "All checks passed", tone: "safe" };
        };

        const RuleList = (
          p: Omit<Parameters<typeof RuleListEditor>[0], "ui" | "monoFont" | "busy">,
        ) => (
          <RuleListEditor
            ui={ctx.ui}
            monoFont={monoFont()}
            busy={busy}
            title={p.title}
            description={p.description}
            tip={p.tip}
            placeholder={p.placeholder}
            emptyText={p.emptyText}
            divided={p.divided}
            splitCommas={p.splitCommas}
            items={p.items}
            onSave={p.onSave}
          />
        );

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

        const filteredLogEntries = () => {
          const entries = logs()?.entries ?? [];
          const q = logQuery().trim().toLowerCase();
          if (!q) return entries;
          return entries.filter(
            (e) =>
              e.category.toLowerCase().includes(q) ||
              e.target.toLowerCase().includes(q) ||
              e.reason.toLowerCase().includes(q) ||
              e.outcome.toLowerCase().includes(q),
          );
        };

        const activePresetLabel = () => {
          const id = cfg().preset;
          return PRESETS.find((p) => p.id === id)?.name ?? "Custom";
        };

        const scopeTabStyle = (active: boolean) => ({
          display: "inline-flex",
          "align-items": "center",
          gap: "6px",
          padding: "7px 12px",
          "font-size": "12px",
          "font-weight": active ? "600" : "500",
          "line-height": "1.2",
          "white-space": "nowrap" as const,
          "flex-shrink": "0",
          cursor: "pointer",
          "border-radius": "7px 7px 0 0",
          border: active ? "1px solid var(--border-weak-base)" : "1px solid transparent",
          "border-bottom": active
            ? "1px solid var(--surface-base, var(--background-base))"
            : "1px solid transparent",
          "margin-bottom": "-1px",
          background: active ? "var(--surface-base, var(--background-base))" : "transparent",
          color: "inherit",
          opacity: active ? 1 : 0.72,
        });
        let tablistRef: HTMLDivElement | undefined;
        const tabIds = () => ["global", ...projects().map((p) => p.directory)];
        const activeTabIndex = () => {
          const idx = tabIds().indexOf(activeTab());
          return idx >= 0 ? idx : 0;
        };
        const stepTab = (delta: -1 | 1) => {
          const ids = tabIds();
          const nextIdx = activeTabIndex() + delta;
          if (nextIdx < 0 || nextIdx >= ids.length) return;
          selectTab(ids[nextIdx]);
          const tabs = tablistRef?.querySelectorAll?.('[role="tab"]');
          const target = tabs?.[nextIdx] as HTMLElement | undefined;
          target?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
        };
        // Scope tabs: Global + per-project (single scrollable line with prev/next buttons).
        // Rendered inside the hero card, and above the loading/error fallback so a
        // project tab that failed to load can still navigate away.
        const scopeTabBar = () => (
          <div
            style={{
              display: "flex",
              "align-items": "center",
              gap: "4px",
              "border-bottom": "1px solid var(--border-weak-base)",
            }}
          >
            <button
              type="button"
              aria-label="Previous tab"
              disabled={activeTabIndex() <= 0}
              onClick={() => stepTab(-1)}
              style={{
                display: "inline-flex",
                "align-items": "center",
                "justify-content": "center",
                padding: "6px 8px",
                border: "none",
                background: "transparent",
                color: "inherit",
                cursor: activeTabIndex() <= 0 ? "default" : "pointer",
                opacity: activeTabIndex() <= 0 ? 0.3 : 0.8,
                "flex-shrink": 0,
              }}
            >
              <ctx.ui.Icon name="chevron-left" size="small" />
            </button>
            <div
              ref={tablistRef}
              role="tablist"
              class="opencode-scope-tablist"
              onWheel={(e) => {
                if (e.deltaY !== 0 && e.deltaX === 0) {
                  e.currentTarget.scrollLeft += e.deltaY;
                  e.preventDefault();
                }
              }}
              style={{
                display: "flex",
                "align-items": "flex-end",
                gap: "2px",
                flex: "1 1 auto",
                "min-width": 0,
                "flex-wrap": "nowrap",
                "overflow-x": "auto",
                "overflow-y": "hidden",
                "scrollbar-width": "none",
                "padding-top": "2px",
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab() === "global"}
                style={scopeTabStyle(activeTab() === "global")}
                onClick={() => selectTab("global")}
              >
                <ctx.ui.Icon name="settings-gear" size="small" />
                <span>Global</span>
              </button>
              <For each={projects()}>
                {(proj) => (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab() === proj.directory}
                    style={scopeTabStyle(activeTab() === proj.directory)}
                    onClick={() => selectTab(proj.directory)}
                  >
                    <ctx.ui.Icon name="folder" size="small" />
                    <span>{proj.isCurrent ? `${proj.name} (Current)` : proj.name}</span>
                  </button>
                )}
              </For>
            </div>
            <button
              type="button"
              aria-label="Next tab"
              disabled={activeTabIndex() >= tabIds().length - 1}
              onClick={() => stepTab(1)}
              style={{
                display: "inline-flex",
                "align-items": "center",
                "justify-content": "center",
                padding: "6px 8px",
                border: "none",
                background: "transparent",
                color: "inherit",
                cursor: activeTabIndex() >= tabIds().length - 1 ? "default" : "pointer",
                opacity: activeTabIndex() >= tabIds().length - 1 ? 0.3 : 0.8,
                "flex-shrink": 0,
              }}
            >
              <ctx.ui.Icon name="chevron-right" size="small" />
            </button>
          </div>
        );
        return (
          <div style={{ display: "flex", "flex-direction": "column", gap: "14px", padding: "12px 0" }}>
            <Show
              when={tabStatusView().state === "ready"}
              fallback={
                <>
                  {scopeTabBar()}
                  {tabStatusView().state === "error" ? (
                    <SettingsCard>
                      <CardHeader
                        ui={ctx.ui}
                        icon="shield"
                        title="Leak Guard status unavailable"
                        description="Could not load this project's Leak Guard status. Its OpenCode instance may not be running."
                        actions={
                          <ctx.ui.Button
                            variant="neutral"
                            size="small"
                            icon="refresh"
                            onClick={() => {
                              void refreshStatus();
                            }}
                          >
                            Retry
                          </ctx.ui.Button>
                        }
                      />
                    </SettingsCard>
                  ) : (
                    <SettingsCard>
                      <CardHeader
                        ui={ctx.ui}
                        icon="shield"
                        title="Leak Guard"
                        badge={{ label: "Loading", tone: "neutral" }}
                        description="Loading this project's Leak Guard status…"
                      />
                    </SettingsCard>
                  )}
                </>
              }
            >

            {/* 1. Status Hero & Presets */}
            <SettingsCard>
              {scopeTabBar()}
              <CardHeader
                ui={ctx.ui}
                icon="shield"
                title="Leak Guard"
                badge={{ ...heroBadge(), dot: heroBadge().tone !== "neutral" }}
                description="Stops API keys, passwords, and private data from leaking through web searches, web fetches, integrations, or AI requests."
                actions={
                  <ctx.ui.Tooltip value="Refresh Leak Guard status and audit">
                    <ctx.ui.Button
                      variant="neutral"
                      size="small"
                      icon="refresh"
                      disabled={busy()}
                      onClick={() => {
                        void refreshStatus();
                        void refreshLogs();
                      }}
                    >
                      Refresh
                    </ctx.ui.Button>
                  </ctx.ui.Tooltip>
                }
              />

              <Show when={!isProjectTab() && s().configError}>
                <CalloutBanner
                  tone="danger"
                  title="Configuration error"
                  message={s().configError!}
                />
              </Show>

              <Show when={s().warnings.length > 0}>
                <CalloutBanner
                  tone="caution"
                  title="Notice"
                  message={s().warnings.join(" ")}
                />
              </Show>

              <Show when={isProjectTab()}>
                <div
                  style={{
                    padding: "12px",
                    "border-radius": "8px",
                    border: `1px solid rgba(${PALETTE.info.rgb}, 0.35)`,
                    background: `rgba(${PALETTE.info.rgb}, 0.06)`,
                    display: "flex",
                    "flex-direction": "column",
                    gap: "8px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      "justify-content": "space-between",
                      "align-items": "center",
                      gap: "12px",
                      "flex-wrap": "wrap",
                    }}
                  >
                    <div style={{ flex: "1 1 240px" }}>
                      <div style={{ display: "flex", "align-items": "center", gap: "8px", "font-weight": 600, "font-size": "13px" }}>
                        <span>
                          {isUnconfiguredProjectTab() ? "No project-level configuration: " : "Project overrides: "}
                          {projectDisplayName(
                            activeTab(),
                            projects().find((p) => p.directory === activeTab())?.name,
                          )}
                        </span>
                        <StatusBadge
                          tone={(s().projectOverrideKeys ?? []).length > 0 ? "caution" : "neutral"}
                          label={
                            isUnconfiguredProjectTab()
                              ? "Not configured"
                              : (s().projectOverrideKeys ?? []).length > 0
                                ? `${s().projectOverrideKeys!.length} overridden`
                                : "Inheriting global"
                          }
                        />
                      </div>
                      <div
                        style={{
                          "font-size": "11px",
                          opacity: 0.72,
                          "margin-top": "3px",
                          "font-family": monoFont(),
                        }}
                      >
                        {isUnconfiguredProjectTab()
                          ? `No ${s().projectConfigPath || ".opencode/leak-guard.json"} yet — inherits all Global settings.`
                          : s().projectConfigPath || `${activeTab()}/.opencode/leak-guard.json`}
                      </div>
                    </div>
                    <Show when={(s().projectOverrideKeys ?? []).length > 0}>
                      <ctx.ui.Button
                        variant="neutral"
                        size="small"
                        disabled={busy()}
                        onClick={() => void resetAllProjectOverrides()}
                      >
                        Reset all overrides
                      </ctx.ui.Button>
                    </Show>
                  </div>
                  <Show when={!(s().globalConfig ?? s().config).loadProjectConfig}>
                    <div style={{ "font-size": "12px", color: PALETTE.caution.color }}>
                      Per-project overrides are currently disabled in Global settings (Load per-project leak-guard.json is off).
                    </div>
                  </Show>
                </div>
              </Show>

              <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                <StatPill
                  label="Protection level"
                  value={
                    isProjectTab()
                      ? isUnconfiguredProjectTab() || (s().projectOverrideKeys ?? []).length === 0
                        ? "No overrides"
                        : "Project overrides"
                      : s().enabled
                        ? activePresetLabel()
                        : "Paused"
                  }
                  tone={
                    isProjectTab()
                      ? heroBadge().tone
                      : !s().enabled
                        ? "danger"
                        : cfg().preset === "audit-only"
                          ? "caution"
                          : "safe"
                  }
                />
                <StatPill
                  label="Secret scanning"
                  value={secretScanStatus().label}
                  tone={secretScanStatus().tone}
                />
                <Show when={!isProjectTab()}>
                  <StatPill
                    label="Config security check"
                    value={auditStatus().label}
                    tone={auditStatus().tone}
                  />
                </Show>
              </div>

              <Show when={!isProjectTab()}>
                <SettingRow
                  ui={ctx.ui}
                  id="leak-guard-enabled"
                  title="Enable Leak Guard"
                  description="Keep outbound leak protection and secret scanning active."
                  divided
                >
                  <ctx.ui.Switch
                    label="Enable Leak Guard"
                    hideLabel
                    checked={s().enabled}
                    disabled={busy()}
                    onChange={setEnabled}
                  />
                </SettingRow>

                {/* Protection Level Presets */}
                <div style={{ "padding-top": "10px", "border-top": "1px solid var(--border-weak-base)" }}>
                  <div style={{ "font-size": "12px", "font-weight": 600, "margin-bottom": "8px", opacity: 0.8 }}>
                    Quick Protection Levels
                  </div>
                  <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                    <For each={PRESETS}>
                      {(preset) => {
                        const summary = PRESET_COPY[preset.id];
                        const isActive = () => cfg().preset === preset.id;
                        const presetTone = preset.id === "audit-only" ? "caution" : "safe";
                        const presetPalette = PALETTE[presetTone];
                        return (
                          <button
                            type="button"
                            disabled={busy()}
                            onClick={() =>
                              void runAction(`Apply ${preset.name}`, () =>
                                rpc().applyPreset(
                                  { preset: preset.id as PresetId },
                                  targetRpcOptions(),
                                ),
                              )
                            }
                            style={{
                              flex: "1 1 180px",
                              "text-align": "left",
                              padding: "10px 12px",
                              "border-radius": "8px",
                              border: isActive()
                                ? `1px solid rgba(${presetPalette.rgb}, 0.55)`
                                : "1px solid var(--border-weak-base)",
                              background: isActive()
                                ? `rgba(${presetPalette.rgb}, 0.08)`
                                : "var(--surface-base)",
                              color: "inherit",
                              cursor: busy() ? "default" : "pointer",
                              display: "flex",
                              "flex-direction": "column",
                              gap: "4px",
                            }}
                          >
                            <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
                              <strong style={{ "font-size": "12px" }}>{preset.name}</strong>
                              <Show when={isActive()}>
                                <StatusBadge tone={presetTone} label="Active" />
                              </Show>
                            </div>
                            <div style={{ "font-size": "11px", opacity: 0.75, "line-height": "1.35" }}>
                              {summary}
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </div>
              </Show>
            </SettingsCard>

            {/* 2. Data Leak Rules */}
            <SettingsCard id="channel-policies">
              <CardHeader
                ui={ctx.ui}
                icon="sliders"
                title="Data Leak Rules"
                description="Choose how OpenCode handles web searches, web links, external services, and notifications."
              />

              <SettingRow
                ui={ctx.ui}
                title="Web & code search"
                description="Control whether the AI can send search queries to external web or code search engines."
                divided
              >
                <SegmentedControl
                  ui={ctx.ui}
                  value={cfg().websearch.mode}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe", tooltip: "Block all web and code search tools" },
                    { value: "prompt", label: "Ask first", tone: "caution", tooltip: "Ask your permission before each search" },
                    { value: "allow", label: "Allow", tone: "open", tooltip: "Allow searches without asking" },
                  ]}
                  onChange={(v) => updateField((d) => { d.websearch.mode = v; }, "Update websearch mode")}
                />
              </SettingRow>

              <SettingRow
                ui={ctx.ui}
                title="Web page fetching"
                description="Control how the AI opens web pages. 'Safe redirects' stops links from redirecting to blocked or private sites."
                tip="Some websites redirect to internal network addresses or tracking URLs. Safe redirects checks every hop before following it."
                divided
              >
                <SegmentedControl
                  ui={ctx.ui}
                  value={cfg().webfetch.mode}
                  disabled={busy()}
                  options={[
                    { value: "redirect-guard", label: "Safe redirects", tone: "safe" },
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.webfetch.mode = v; }, "Update webfetch mode")}
                />
              </SettingRow>

              <RuleList
                title="Blocked websites (WebFetch)"
                description="Websites that OpenCode is never allowed to fetch (supports wildcards like *.ngrok.io)."
                placeholder="e.g. pastebin.com or *.ngrok.io"
                emptyText="No blocked websites configured"
                divided
                items={() => cfg().webfetch.deniedDomains}
                onSave={(entries) =>
                  updateField(
                    (d) => {
                      d.webfetch.deniedDomains = entries;
                    },
                    "Update denied domains",
                  )
                }
              />

              <SettingRow
                ui={ctx.ui}
                title="Remote Git links"
                description="Control whether OpenCode can fetch code or files from external Git repositories."
                divided
              >
                <SegmentedControl
                  ui={ctx.ui}
                  value={cfg().references.mode}
                  disabled={busy()}
                  options={[
                    { value: "block-remote", label: "Block remote", tone: "safe" },
                    { value: "allowlist", label: "Allowlist", tone: "caution" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.references.mode = v; }, "Update references mode")}
                />
              </SettingRow>

              <Show when={!isProjectTab() && cfg().references.mode === "allowlist"}>
                <RuleList
                  title="Allowed remote Git URLs"
                  description="Only these remote Git URLs or prefixes will be permitted."
                  placeholder="e.g. https://github.com/my-org/"
                  emptyText="No remote Git URLs allowed yet"
                  items={() => cfg().references.allowedUrls}
                  onSave={(entries) =>
                    updateField(
                      (d) => {
                        d.references.allowedUrls = entries;
                      },
                      "Update allowed remote Git URLs",
                    )
                  }
                />
              </Show>

              <SettingRow
                ui={ctx.ui}
                title="External integrations"
                description="Control third-party service integrations connected to OpenCode."
                divided
              >
                <SegmentedControl
                  ui={ctx.ui}
                  value={cfg().integrations.mode}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "allowlist", label: "Allowlist", tone: "caution" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.integrations.mode = v; }, "Update integrations mode")}
                />
              </SettingRow>

              <Show when={!isProjectTab() && cfg().integrations.mode === "allowlist"}>
                <RuleList
                  title="Allowed integrations"
                  description="Only integrations matching these IDs will be allowed."
                  placeholder="e.g. linear or github"
                  emptyText="No integrations allowed yet"
                  items={() => cfg().integrations.allowedIds}
                  onSave={(entries) =>
                    updateField(
                      (d) => {
                        d.integrations.allowedIds = entries;
                      },
                      "Update allowed integrations",
                    )
                  }
                />
              </Show>

              <SettingRow
                ui={ctx.ui}
                title="Push notifications"
                description="Stop private code or API keys from appearing in push notifications."
                divided
              >
                <SegmentedControl
                  ui={ctx.ui}
                  value={cfg().push.mode}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "redact", label: "Hide secrets", tone: "caution" },
                    { value: "allow", label: "Allow", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.push.mode = v; }, "Update push mode")}
                />
              </SettingRow>
            </SettingsCard>

            {/* 3. AI Privacy & Secret Scanning */}
            <SettingsCard id="ai-privacy">
              <CardHeader
                ui={ctx.ui}
                icon="key"
                title="AI Privacy & Secret Scanning"
                badge={{ ...secretScanStatus(), dot: true }}
                description="Protects API keys, passwords, and private tokens before anything is sent to an AI model."
              />

              <SettingRow
                ui={ctx.ui}
                title="Scan outgoing prompts for secrets"
                description="Automatically catches API keys, private keys, and access tokens before they leave your computer."
                tip="Choose 'Block' to stop the message entirely, or 'Redact' to replace detected secrets with placeholders so the message can still go through."
                divided
              >
                <SegmentedControl
                  ui={ctx.ui}
                  value={cfg().llmGuard.secretScan}
                  disabled={busy()}
                  options={[
                    { value: "block", label: "Block", tone: "safe" },
                    { value: "redact", label: "Redact", tone: "caution" },
                    { value: "off", label: "Off", tone: "open" },
                  ]}
                  onChange={(v) => updateField((d) => { d.llmGuard.secretScan = v; }, "Update secret scan")}
                />
              </SettingRow>

              <SettingRow
                ui={ctx.ui}
                title="Local-only AI models"
                description="Block cloud AI providers and only allow AI servers running on your computer or approved private servers."
                divided
              >
                <ctx.ui.Switch
                  label="Local-only AI models"
                  hideLabel
                  checked={cfg().llmGuard.localOnly}
                  disabled={busy()}
                  onChange={(checked) =>
                    updateField(
                      (d) => {
                        d.llmGuard.localOnly = checked;
                      },
                      "Toggle local-only AI models",
                    )
                  }
                />
              </SettingRow>

              <Show when={!isProjectTab() && cfg().llmGuard.localOnly}>
                <RuleList
                  title="Approved private AI servers"
                  description="Specific server URLs (with optional port) allowed while Local-only AI models is turned on."
                  tip="Must start with http://, https://, ws://, or wss:// (for example, http://localhost:11434 or https://nas.local:8080)."
                  placeholder="e.g. https://nas.local:8080 or http://localhost:11434"
                  emptyText="No approved private AI servers configured"
                  divided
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
                      "Update approved private AI servers",
                    );
                  }}
                />
              </Show>

              {/* Advanced leak guard options */}
              <div style={{ "padding-top": "10px", "border-top": "1px solid var(--border-weak-base)" }}>
                <ctx.ui.Button
                  variant="ghost"
                  size="small"
                  icon={advancedOpen() ? "chevron-down" : "chevron-right"}
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                >
                  Advanced protection options
                </ctx.ui.Button>

                <Show when={advancedOpen()}>
                  <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "margin-top": "10px" }}>
                    <SettingRow
                      ui={ctx.ui}
                      title="Block private network IPs in WebFetch"
                      description="Prevent web fetches from accessing localhost, your home router, or internal company networks."
                      tip="Protects against SSRF attacks where a malicious link tries to read internal network services."
                    >
                      <ctx.ui.Switch
                        label="Block private IPs in WebFetch"
                        hideLabel
                        checked={cfg().webfetch.blockPrivateIps}
                        disabled={busy()}
                        onChange={(checked) =>
                          updateField(
                            (d) => {
                              d.webfetch.blockPrivateIps = checked;
                            },
                            "Update block private IPs",
                          )
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      ui={ctx.ui}
                      title="Skills access"
                      description="Control whether OpenCode can load agent skills."
                      divided
                    >
                      <SegmentedControl
                        ui={ctx.ui}
                        value={cfg().skills.mode}
                        disabled={busy()}
                        options={[
                          { value: "block", label: "Block", tone: "safe" },
                          { value: "allowlist", label: "Allowlist", tone: "caution" },
                          { value: "allow", label: "Allow", tone: "open" },
                        ]}
                        onChange={(v) => updateField((d) => { d.skills.mode = v; }, "Update skills mode")}
                      />
                    </SettingRow>

                    <Show when={!isProjectTab() && cfg().skills.mode === "allowlist"}>
                      <RuleList
                        title="Allowed skills"
                        description="Only skills matching these IDs can be loaded."
                        placeholder="e.g. code-review"
                        emptyText="No skills allowed yet"
                        items={() => cfg().skills.allowedIds}
                        onSave={(entries) =>
                          updateField(
                            (d) => {
                              d.skills.allowedIds = entries;
                            },
                            "Update allowed skills",
                          )
                        }
                      />
                    </Show>

                    <RuleList
                      title="Custom secret patterns (regex)"
                      description="Add extra regular expressions to detect company-specific keys or internal tokens."
                      placeholder="e.g. ACME_KEY_[A-Z0-9]{16}"
                      emptyText="Using built-in secret detectors only"
                      splitCommas={false}
                      divided
                      items={() => cfg().llmGuard.customPatterns}
                      onSave={(entries) =>
                        updateField(
                          (d) => {
                            d.llmGuard.customPatterns = entries;
                          },
                          "Update custom secret patterns",
                        )
                      }
                    />

                    <Show when={!isProjectTab()}>
                      <SettingRow
                        ui={ctx.ui}
                        title="Load per-project leak-guard.json"
                        description="Allow projects to add stricter rules via .opencode/leak-guard.json (projects can never weaken global safety)."
                        divided
                      >
                        <ctx.ui.Switch
                          label="Load project leak-guard.json"
                          hideLabel
                          checked={cfg().loadProjectConfig}
                          disabled={busy()}
                          onChange={(checked) =>
                            updateField(
                              (d) => {
                                d.loadProjectConfig = checked;
                              },
                              "Update load project config",
                            )
                          }
                        />
                      </SettingRow>
                    </Show>
                  </div>
                </Show>
              </div>
            </SettingsCard>

            {/* 4. OpenCode Security Check (Hardening Audit) */}
              <SettingsCard id="security-check">
              <CardHeader
                ui={ctx.ui}
                icon="checklist"
                title="OpenCode Security Check"
                badge={{ ...auditStatus(), dot: true }}
                description="Checks opencode.json for risky settings and applies safe defaults in one click (a backup is saved automatically)."
                actions={
                  <>
                    <ctx.ui.Tooltip value="Update opencode.json with recommended secure defaults (creates a .bak backup first)">
                      <ctx.ui.Button
                        variant={audit().highCount + audit().mediumCount > 0 ? "contrast" : "neutral"}
                        size="small"
                        disabled={busy()}
                        onClick={() =>
                          void runAction("Harden opencode.json", () =>
                            rpc().applyHardening({}, targetRpcOptions()),
                          )
                        }
                      >
                        Apply Hardened Config
                      </ctx.ui.Button>
                    </ctx.ui.Tooltip>
                    <ctx.ui.Button
                      variant="neutral"
                      size="small"
                      icon={auditExpanded() ? "chevron-down" : "chevron-right"}
                      onClick={() => setAuditExpanded((v) => !v)}
                    >
                      {auditExpanded() ? "Hide details" : `Details (${audit().findings.length})`}
                    </ctx.ui.Button>
                  </>
                }
              />

              <Show when={auditExpanded()}>
                <div style={{ "padding-top": "8px", "border-top": "1px solid var(--border-weak-base)" }}>
                  <Show when={audit().globalConfigPath}>
                    <div
                      style={{
                        "font-size": "11px",
                        opacity: 0.7,
                        "font-family": monoFont(),
                        "margin-bottom": "8px",
                        "word-break": "break-all",
                      }}
                    >
                      {`Checked: ${audit().globalConfigPath}`}
                    </div>
                  </Show>
                  <Show
                    when={audit().findings.length > 0}
                    fallback={
                      <div style={{ "font-size": "12px", color: PALETTE.safe.color }}>
                        No opencode.json hardening issues found.
                      </div>
                    }
                  >
                    <div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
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
                      <div style={{ flex: "1 1 160px", "min-width": "140px" }}>
                        <ctx.ui.TextInput
                          label="Filter security findings"
                          placeholder="Search findings..."
                          value={auditSearch()}
                          onInput={setAuditSearch}
                        />
                      </div>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        "flex-direction": "column",
                        gap: "6px",
                        "margin-top": "8px",
                        "max-height": "320px",
                        overflow: "auto",
                      }}
                    >
                      <Show
                        when={filteredFindings().length > 0}
                        fallback={<div style={{ "font-size": "12px", opacity: 0.65 }}>No matching findings.</div>}
                      >
                        <For each={filteredFindings()}>
                          {(f) => {
                            const sevStyle =
                              AUDIT_SEVERITY_STYLES[f.severity as keyof typeof AUDIT_SEVERITY_STYLES] ??
                              AUDIT_SEVERITY_STYLES.info;
                            return (
                              <div
                                style={{
                                  "font-size": "12px",
                                  padding: "6px 10px",
                                  "border-radius": "6px",
                                  background: sevStyle.bg,
                                  border: `1px solid ${sevStyle.border}`,
                                  "border-left": `3px solid ${sevStyle.badge}`,
                                }}
                              >
                                <strong style={{ color: sevStyle.badge }}>[{f.severity.toUpperCase()}]</strong>{" "}
                                <strong>{f.key}</strong>: {f.message}{" "}
                                <span style={{ opacity: 0.75 }}>
                                  (current: {f.current} → recommended: {f.recommended})
                                </span>
                              </div>
                            );
                          }}
                        </For>
                      </Show>
                    </div>
                  </Show>
                </div>
              </Show>
            </SettingsCard>

            {/* 5. Activity Log (consistent collapsible card across all 3 plugins) */}
            <SettingsCard>
              <div
                style={{
                  display: "flex",
                  "justify-content": "space-between",
                  "align-items": "center",
                  gap: "12px",
                  "flex-wrap": "wrap",
                }}
              >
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
                    cursor: "pointer",
                    "text-align": "left",
                  }}
                >
                  <span style={{ "font-size": "12px", opacity: 0.7 }}>{logsExpanded() ? "▾" : "▸"}</span>
                  <Show when={ctx.ui.Icon}>
                    <span style={{ display: "inline-flex", opacity: 0.85 }}>
                      <ctx.ui.Icon name="console" size="normal" />
                    </span>
                  </Show>
                  <span style={{ "font-weight": 600, "font-size": "14px" }}>Activity Log</span>
                  <StatusBadge tone="neutral" label={`${logs()?.entries.length ?? 0} events`} />
                </button>
                <ctx.ui.Button
                  variant="neutral"
                  size="small"
                  icon={logsExpanded() ? "chevron-down" : "chevron-right"}
                  onClick={() => setLogsExpanded((v) => !v)}
                >
                  {logsExpanded() ? "Hide log" : "View log"}
                </ctx.ui.Button>
              </div>

              <Show when={logsExpanded()}>
                <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                  <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                    <SegmentedControl
                      ui={ctx.ui}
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
                    <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                      <ctx.ui.Button
                        variant="neutral"
                        size="small"
                        icon="refresh"
                        disabled={busy()}
                        onClick={() => void refreshLogs()}
                      >
                        Refresh
                      </ctx.ui.Button>
                      <ctx.ui.Button
                        variant="ghost"
                        size="small"
                        disabled={busy() || (logs()?.entries.length ?? 0) === 0}
                        onClick={() =>
                          void runAction("Clear logs", async () => {
                            await rpc().clearLogs({}, targetRpcOptions());
                            return { ok: true, message: "Cleared activity log.", status: displayedStatus() };
                          })
                        }
                      >
                        Clear log
                      </ctx.ui.Button>
                    </div>
                  </div>
                  <div style={{ width: "100%", "max-width": "420px" }}>
                    <ctx.ui.TextInput
                      label="Filter leak guard log"
                      placeholder="Search activity log..."
                      value={logQuery()}
                      onInput={setLogQuery}
                    />
                  </div>
                  <div
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "4px",
                      height: "220px",
                      overflow: "auto",
                      "font-family": monoFont(),
                      "font-size": "11px",
                    }}
                  >
                    <Show
                      when={filteredLogEntries().length > 0}
                      fallback={
                        <div style={{ opacity: 0.65, padding: "4px 0" }}>
                          {logQuery().trim()
                            ? `No log entries match "${logQuery().trim()}".`
                            : "No recorded events yet."}
                        </div>
                      }
                    >
                      <For each={filteredLogEntries()}>
                        {(entry) => {
                          const outStyle = ACTIVITY_OUTCOME_STYLES[entry.outcome] ?? ACTIVITY_OUTCOME_STYLES.warning;
                          return (
                            <div
                              style={{
                                padding: "5px 8px",
                                "border-radius": "6px",
                                background: outStyle.bg,
                                border: `1px solid ${outStyle.border}`,
                                "border-left": `3px solid ${outStyle.badge}`,
                              }}
                            >
                              <span style={{ opacity: 0.7 }}>{formatLogTimestamp(entry.ts)}</span>{" "}
                              <strong style={{ color: outStyle.badge }}>[{entry.outcome}]</strong>{" "}
                              <span>{entry.category}: {entry.target} — {entry.reason}</span>
                            </div>
                          );
                        }}
                      </For>
                    </Show>
                  </div>
                </div>
              </Show>
            </SettingsCard>

            {/* Global-only sections: display controls, companion suite, and links make no sense per-project. */}
            <Show when={!isProjectTab()}>
            {/* 6. Display & Controls (identical across all 3 plugins) */}
              <SettingsCard>
              <CardHeader
                ui={ctx.ui}
                icon="appearance"
                title="Display & Controls"
                description="Choose where quick shortcuts appear in OpenCode and open the raw configuration file."
              />

              <SettingRow
                ui={ctx.ui}
                id="show-bubble"
                title="Show prompt bubble"
                description={
                  isProjectTab()
                    ? "Global setting — change it from the Global tab."
                    : "Show the Leak Guard status bubble above the prompt box for quick status and actions."
                }
                divided
              >
                <ctx.ui.Switch
                  label="Show prompt bubble"
                  hideLabel
                  checked={cfg().showBubble}
                  disabled={busy() || isProjectTab()}
                  onChange={(checked) =>
                    updateField(
                      (d) => {
                        d.showBubble = checked;
                      },
                      checked ? "Show prompt bubble" : "Hide prompt bubble",
                    )
                  }
                />
              </SettingRow>

              <SettingRow
                ui={ctx.ui}
                id="show-header-button"
                title="Show header toggle button"
                description={
                  isProjectTab()
                    ? "Global setting — change it from the Global tab."
                    : "Show the Leak Guard button in the window header to quickly enable or pause protection."
                }
                divided
              >
                <ctx.ui.Switch
                  label="Show header toggle button"
                  hideLabel
                  checked={cfg().showHeaderButton}
                  disabled={busy() || isProjectTab()}
                  onChange={(checked) =>
                    updateField(
                      (d) => {
                        d.showHeaderButton = checked;
                      },
                      checked ? "Show header toggle button" : "Hide header toggle button",
                    )
                  }
                />
              </SettingRow>

              <SettingRow
                ui={ctx.ui}
                title="Configuration file"
                description={s().configPath || "~/.config/opencode/leak-guard.json"}
                descriptionFont={monoFont()}
                divided
              >
                <ctx.ui.Button
                  variant="neutral"
                  size="small"
                  icon="open-file"
                  disabled={!s().configPath}
                  onClick={() => void openConfigFile(s().configPath)}
                >
                  Open leak-guard.json
                </ctx.ui.Button>
              </SettingRow>
            </SettingsCard>

            {/* 7. OpenCode Security Suite (identical across all 3 plugins) */}
            <Show when={companions().length > 0}>
              <SettingsCard
                border={
                  missingCompanions().length > 0
                    ? `1px solid rgba(${PALETTE.caution.rgb}, 0.45)`
                    : undefined
                }
                background={
                  missingCompanions().length > 0
                    ? `rgba(${PALETTE.caution.rgb}, 0.05)`
                    : undefined
                }
              >
                <CardHeader
                  ui={ctx.ui}
                  icon="shield"
                  title="OpenCode Security Suite"
                  badge={
                    missingCompanions().length === 0
                      ? { label: `Complete (${suiteTotal()}/${suiteTotal()})`, tone: "safe", dot: true }
                      : { label: `${suiteTotal() - missingCompanions().length}/${suiteTotal()} installed`, tone: "caution" }
                  }
                  description={
                    missingCompanions().length > 0
                      ? "Leak Guard stops network and secret leaks. Add the companion plugins below to also protect your files, terminal commands, and MCP servers."
                      : `All ${suiteTotal()} security plugins are installed and working together.`
                  }
                  actions={
                    <>
                      <ctx.ui.Button
                        variant="neutral"
                        size="small"
                        disabled={busy()}
                        onClick={() =>
                          void runAction("Check for plugin updates", async () => {
                            const next = (await rpc().checkUpdates({}, targetRpcOptions())) as LeakGuardStatusPayload;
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
                      <Show when={s().selfUpdate?.updateAvailable}>
                        <ctx.ui.Button
                          variant="contrast"
                          size="small"
                          disabled={busy()}
                          onClick={() =>
                            void runAction("Update opencode-leak-guard", () =>
                              rpc().updatePlugin({ id: "opencode-leak-guard" }, targetRpcOptions()),
                            )
                          }
                        >
                          Update Leak Guard (v{s().selfUpdate?.latestVersion})
                        </ctx.ui.Button>
                      </Show>
                      <Show when={outdatedPlugins().length > 1}>
                        <ctx.ui.Button
                          variant="contrast"
                          size="small"
                          disabled={busy()}
                          onClick={() =>
                            void runAction("Update all security plugins", () =>
                              rpc().updatePlugin({ id: "all" }, targetRpcOptions()),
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
                              rpc().installCompanion({ id: "all" }, targetRpcOptions()),
                            )
                          }
                        >
                          Install Both
                        </ctx.ui.Button>
                      </Show>
                    </>
                  }
                />

                <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                  <For each={companions()}>
                    {(comp) => {
                      const badge = (): { label: string; tone: BadgeTone } =>
                        comp.failedError
                          ? { label: "Failed", tone: "danger" }
                          : comp.pendingRestart
                            ? { label: "Restart OpenCode", tone: "caution" }
                            : comp.installed
                              ? { label: "Installed", tone: "safe" }
                              : { label: "Not installed", tone: "caution" };

                      return (
                        <div
                          style={{
                            ...ITEM_CARD_STYLE,
                            display: "flex",
                            "justify-content": "space-between",
                            "align-items": "center",
                            gap: "12px",
                            "flex-wrap": "wrap",
                          }}
                        >
                          <div style={{ flex: "1 1 260px" }}>
                            <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                              <strong style={{ "font-size": "13px" }}>{comp.title}</strong>
                              <StatusBadge tone={badge().tone} label={badge().label} dot />
                              <Show when={comp.installedVersion}>
                                <span style={{ "font-size": "11px", opacity: 0.6 }}>
                                  v{comp.installedVersion}
                                </span>
                              </Show>
                            </div>
                            <div style={{ "font-size": "12px", opacity: 0.78, "margin-top": "3px", "line-height": "1.4" }}>
                              {comp.installed ? comp.summary : comp.recommendation}
                            </div>
                            <Show when={comp.failedError}>
                              <CollapsibleErrorNote ui={ctx.ui} error={comp.failedError!} monoFont={monoFont()} />
                            </Show>
                          </div>

                          <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
                            <Show when={comp.updateAvailable && comp.latestVersion}>
                              <ctx.ui.Button
                                variant="contrast"
                                size="small"
                                disabled={busy()}
                                onClick={() =>
                                  void runAction(`Update ${comp.title}`, () =>
                                    rpc().updatePlugin({ id: comp.id }, targetRpcOptions()),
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
                                    rpc().installCompanion({ id: comp.id }, targetRpcOptions()),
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
              </SettingsCard>
            </Show>

            {/* 8. Links */}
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
            </Show>
            </Show>
          </div>
        );
      },
    });

    ctx.add(ComposerPill, {
      id: "leak-guard",
      show: (_input) => {
        const s = status();
        if (!s.config.showBubble) return undefined;

        const protection = getProtectionState(s);
        const tone = protection.pillTone;

        const missingCompanions = (s.companions ?? []).filter((c) => !c.installed);
        const globalCfg = s.globalConfig ?? s.config;
        const hasGlobalAuditWarning = s.audit.findings.some(
          (f) => f.scope === "global" && (f.severity === "high" || f.severity === "medium"),
        );
        const hasProjectAuditWarning = s.audit.findings.some(
          (f) => f.scope === "project" && (f.severity === "high" || f.severity === "medium"),
        );
        const globalWarningReason = s.configError
          ? "Config error"
          : hasGlobalAuditWarning
            ? "Audit warnings"
            : globalCfg.preset === "audit-only"
              ? "Audit-only"
              : globalCfg.llmGuard.secretScan === "off"
                ? "Scan off"
                : undefined;
        const projectWarningReason = (s.warnings ?? []).length > 0
          ? "Config warning"
          : hasProjectAuditWarning
            ? "Audit warnings"
            : undefined;
        const globalHasWarning = Boolean(globalWarningReason);
        const projectHasWarning = Boolean(projectWarningReason);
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
            icon: "shield" as const,
            tone: s.enabled ? "danger" : "success",
            run: () => setEnabled(!s.enabled),
          },
          ...(currentProjectDir()
            ? [
                {
                  id: "project-settings",
                  label: "Project settings...",
                  icon: "folder" as const,
                  ...(projectHasWarning ? { tone: "warning" as const } : {}),
                  ...(projectWarningReason
                    ? { detail: projectWarningReason }
                    : hasProjectOverrides()
                      ? { detail: "Overridden" }
                      : {}),
                  run: () => openSettingsScope(currentProjectDir()!),
                },
                {
                  id: "settings",
                  label: "Global settings...",
                  icon: "settings-gear" as const,
                  ...(globalHasWarning ? { tone: "warning" as const } : {}),
                  ...(globalWarningReason ? { detail: globalWarningReason } : {}),
                  run: () => openSettingsScope("global"),
                },
              ]
            : [
                {
                  id: "settings",
                  label: "Leak Guard settings...",
                  icon: "settings-gear" as const,
                  ...(globalHasWarning ? { tone: "warning" as const } : {}),
                  ...(globalWarningReason ? { detail: globalWarningReason } : {}),
                  run: () => openSettingsScope("global"),
                },
              ]),
        ];

        return {
          label: protection.pillLabel,
          icon: "shield" as const,
          tone,
          rows,
        };
      },
    });

    ctx.add(TitlebarItem, () => {
      const s = status();
      if (!s.config.showHeaderButton) return undefined;

      const label = getProtectionState(s).titlebarLabel;
      const scopeNote = hasProjectOverrides() ? " (Global + Project overrides)" : "";

      return {
        id: "leak-guard",
        label,
        title: `${label}${scopeNote}`,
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
