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
import {
  cloneConfig,
  countPresetDeviations,
  createDefaultConfig,
  findPresetByName,
  getPresetById,
  INTEGRATION_CONNECT_METHODS,
  isRecord,
  PRESETS,
  type CustomPresetDefinition,
  type IntegrationConnectMethodType,
  type LeakGuardConfig,
  type PresetId,
} from "./config.js";
import {
  formatRpcError,
  getOutdatedPlugins,
  LeakGuardRpc,
  parseListInput,
  type AvailableIntegrationInfo,
  type AvailableMcpServerInfo,
  type LeakGuardActionResult,
  type LeakGuardLogsPayload,
  type LeakGuardStatusPayload,
  type LeakGuardToolInfo,
} from "./rpc.js";

const CONNECT_METHOD_META: ReadonlyArray<{
  type: IntegrationConnectMethodType;
  title: string;
  description: string;
}> = [
  {
    type: "oauth",
    title: "OAuth sign-in",
    description: "Allow connecting integrations via browser OAuth login.",
  },
  {
    type: "key",
    title: "API key",
    description: "Allow connecting integrations by entering an API key.",
  },
  {
    type: "command",
    title: "CLI command",
    description: "Allow connecting integrations that run a local login command.",
  },
  {
    type: "external",
    title: "External credential",
    description: "Allow connecting integrations backed by an external credential source.",
  },
  {
    type: "env",
    title: "Environment variable",
    description: "Allow connecting integrations using environment variables.",
  },
];

function isIntegrationConnectAllowedInScope(
  id: string,
  config: LeakGuardConfig,
  configuredProviderIds: ReadonlySet<string>,
): boolean {
  if (!isIntegrationAllowedInScope(id, config, configuredProviderIds)) return false;
  const lower = id.toLowerCase();
  if (configuredProviderIds.has(lower)) return true;
  return !config.integrations.connectDisabledIds.some((d) => d.toLowerCase() === lower);
}

function isIntegrationAllowedInScope(
  id: string,
  config: LeakGuardConfig,
  configuredProviderIds: ReadonlySet<string>,
): boolean {
  const lower = id.toLowerCase();
  if (configuredProviderIds.has(lower)) return true;
  if (config.integrations.disabledIds.some((d) => d.toLowerCase() === lower)) return false;
  return true;
}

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
  balanced: "Guards web fetches & remote links, asks before searches, and hides secrets — integrations, skills & cloud AI stay usable.",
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

// Maps a preset to the protection-level color used by its Quick Protection Levels card.
// Built-ins mirror the hero badge; custom presets are always orange (caution).
export function presetProtectionTone(preset: { id: string; config: CustomPresetDefinition["config"] }): "safe" | "caution" | "danger" {
  if (preset.id === "lockdown") return "safe";
  if (preset.id === "balanced") return "caution";
  if (preset.id === "audit-only") return "danger";
  return "caution";
}

// Resolves the protection tone of the preset a config selects. Drives the bubble/header
// icon color and the per-scope toggle rows, so each reflects its own active preset.
function resolvePresetTone(cfg: LeakGuardConfig): "safe" | "caution" | "danger" {
  const preset = getPresetById(cfg.preset ?? "balanced", cfg.customPresets ?? []);
  return preset ? presetProtectionTone(preset) : "caution";
}

// Maps a protection tone to a composer-pill tone. The inactive/gray state has no pill
// tone; callers omit the tone (undefined) so the host renders the muted gray icon.
function toneToPillTone(tone: "safe" | "caution" | "danger"): ComposerPillTone {
  return tone === "safe" ? "success" : tone === "caution" ? "warning" : "danger";
}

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

// Sub-tabs of the Global/project tabs: the former collapsible sections, one
// card shown at a time under the hero. Ids double as SettingsCard ids so
// settings-search targets land on the right sub-tab.
const SECTION_TABS: Array<{ id: string; label: string }> = [
  { id: "channel-policies", label: "Data Leak Rules" },
  { id: "integrations", label: "Provider integrations" },
  { id: "mcp-servers", label: "MCP servers" },
  { id: "agent-tools", label: "Agent tools" },
  { id: "connection-methods", label: "Connection methods" },
  { id: "ai-privacy", label: "AI Privacy & Secret Scanning" },
  { id: "security-check", label: "OpenCode Security Check" },
  { id: "activity-log", label: "Activity Log" },
];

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
  const titleRow = (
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
  );
  const descriptionRow = (
    <Show when={props.description}>
      <div style={{ "font-size": "12px", opacity: 0.72, "line-height": "1.45", "margin-top": "3px" }}>
        {props.description}
      </div>
    </Show>
  );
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
        {titleRow}
        {descriptionRow}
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

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((val, i) => val === sortedB[i]);
}

function sameDomainMap(a: Record<string, string[]>, b: Record<string, string[]>): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every((key) => sameStringList(a[key] ?? [], b[key] ?? []));
}

type PresetPolicyFields = Pick<
  LeakGuardConfig,
  "websearch" | "webfetch" | "references" | "integrations" | "mcp" | "skills" | "agents" | "push" | "llmGuard"
>;

// True when two configs differ in any protection policy field (ignores preset/enabled/UI prefs).
function presetPolicyDiffer(a: PresetPolicyFields, b: PresetPolicyFields): boolean {
  return (
    a.websearch.mode !== b.websearch.mode ||
    !sameStringList(a.websearch.blockedTools, b.websearch.blockedTools) ||
    a.webfetch.mode !== b.webfetch.mode ||
    a.webfetch.maxRedirects !== b.webfetch.maxRedirects ||
    a.webfetch.blockPrivateIps !== b.webfetch.blockPrivateIps ||
    !sameStringList(a.webfetch.allowedDomains, b.webfetch.allowedDomains) ||
    !sameStringList(a.webfetch.deniedDomains, b.webfetch.deniedDomains) ||
    a.references.mode !== b.references.mode ||
    !sameStringList(a.references.allowedUrls, b.references.allowedUrls) ||
    !sameStringList(a.integrations.disabledIds, b.integrations.disabledIds) ||
    !sameStringList(a.integrations.connectDisabledIds, b.integrations.connectDisabledIds) ||
    !sameStringList(a.integrations.disabledConnectMethods, b.integrations.disabledConnectMethods) ||
    !sameStringList(a.mcp.disabledIds, b.mcp.disabledIds) ||
    !sameStringList(a.mcp.sandboxedIds, b.mcp.sandboxedIds) ||
    !sameDomainMap(a.mcp.sandboxAllowedDomains, b.mcp.sandboxAllowedDomains) ||
    a.skills.mode !== b.skills.mode ||
    !sameStringList(a.skills.allowedIds, b.skills.allowedIds) ||
    !sameStringList(a.agents.disabledTools, b.agents.disabledTools) ||
    a.push.mode !== b.push.mode ||
    a.llmGuard.secretScan !== b.llmGuard.secretScan ||
    a.llmGuard.localOnly !== b.llmGuard.localOnly ||
    !sameStringList(a.llmGuard.customPatterns, b.llmGuard.customPatterns) ||
    !sameStringList(a.llmGuard.allowedProviders, b.llmGuard.allowedProviders) ||
    !sameStringList(a.llmGuard.allowedBaseUrls, b.llmGuard.allowedBaseUrls)
  );
}

function SettingRow(props: {
  ui?: GuiPluginContext["ui"];
  id?: string;
  title: string;
  description?: string;
  descriptionFont?: string;
  tip?: string;
  modified?: boolean;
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
          <Show when={props.modified}>
            <StatusBadge tone="caution" label="Modified from preset" />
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
  color: #808080 !important;
}
button[aria-label^="Leak Guard off"],
button[title^="Leak Guard off"] {
  background-color: rgba(128, 128, 128, 0.12) !important;
  border-color: rgba(128, 128, 128, 0.28) !important;
}
button[aria-label^="Leak Guard (audit only)"],
button[aria-label^="Leak Guard (audit only)"] *,
button[title^="Leak Guard (audit only)"],
button[title^="Leak Guard (audit only)"] * {
  color: #b94a48 !important;
}
button[aria-label^="Leak Guard (audit only)"],
button[title^="Leak Guard (audit only)"] {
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
  modified?: boolean;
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
      modified={props.modified}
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
    // Sub-tab of the Global/project tabs: the only section card shown at a time.
    // Persists across scope switches, just as the old accordion's open section did.
    const [activeSubTab, setActiveSubTab] = createSignal<string>(SECTION_TABS[0].id);
    const [savePresetOpen, setSavePresetOpen] = createSignal(false);
    const [savePresetName, setSavePresetName] = createSignal("");
    // Redirect-hops field draft: null follows the saved config, a string means mid-edit.
    const [redirectsDraft, setRedirectsDraft] = createSignal<string | null>(null);
    const [redirectsInvalid, setRedirectsInvalid] = createSignal(false);
    const [toolFilter, setToolFilter] = createSignal("");
    const [toolAccessFilter, setToolAccessFilter] = createSignal<"all" | "enabled" | "disabled">("all");
    const [toolSearchFilter, setToolSearchFilter] = createSignal<"all" | "search" | "no-search">("all");
    const [integrationFilter, setIntegrationFilter] = createSignal("");
    const [integrationAccessFilter, setIntegrationAccessFilter] = createSignal<"all" | "allowed" | "blocked">("all");
    const [mcpFilter, setMcpFilter] = createSignal("");
    // Which sandboxed MCP server rows have their network-allowlist panel open.
    const [expandedMcpRows, setExpandedMcpRows] = createSignal<Set<string>>(new Set());
    const [activeTab, setActiveTab] = createSignal<string>("info");
    const [tabStatusState, setTabStatusState] = createSignal<
      { dir: string; state: "loading" | "ok" | "error"; payload?: LeakGuardStatusPayload; error?: string } | undefined
    >(undefined);

    const knownProjects = () => collectKnownProjects(ctx);
    const currentProject = () => knownProjects().find((p) => p.isCurrent);
    const currentProjectDir = () => currentProject()?.directory ?? ctx.sessions.current()?.directory;
    // Master switch for per-project management. When off, project tabs and the
    // bubble's project row are hidden and project edits are blocked.
    const projectManagementEnabled = () =>
      (status().globalConfig ?? status().config).loadProjectConfig;
    // A tab whose project left the session list is no longer a project tab; it
    // renders the global view instead of hanging on a stale per-tab state.
    const isProjectTab = () =>
      activeTab() !== "global" && knownProjects().some((p) => p.directory === activeTab());
    const isInfoTab = () => activeTab() === "info";
    // The Settings & Info, Global, and current-project tabs are served by the
    // global status fetch; every other project tab has its own per-tab fetch state.
    const servesFromGlobalStatus = (tab: string) =>
      tab === "global" || tab === "info" || tab === currentProjectDir();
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
    // The active project tab's last fetch error, shown verbatim in the error
    // banner so the user sees the real reason (e.g. a rejected RPC) instead of a guess.
    const tabStatusError = (): string | undefined => {
      const ts = tabStatusState();
      return ts?.dir === activeTab() && ts.state === "error" ? ts.error : undefined;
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

    // A per-project instance can blip while it starts or is busy; retry a couple of
    // times before surfacing the error so a transient failure doesn't stick until the
    // user presses Retry.
    let tabStatusSeq = 0;
    const refreshTabStatus = async (directory: string, attempt = 0, seq = ++tabStatusSeq) => {
      if (seq !== tabStatusSeq || activeTab() !== directory) return;
      const prev = tabStatusState();
      if (!prev || prev.dir !== directory) setTabStatusState({ dir: directory, state: "loading" });
      try {
        const next = (await rpc().status({}, rpcOptions(directory))) as LeakGuardStatusPayload;
        if (seq !== tabStatusSeq || activeTab() !== directory) return;
        setTabStatusState({ dir: directory, state: "ok", payload: next });
      } catch (error) {
        if (seq !== tabStatusSeq || activeTab() !== directory) return;
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          await refreshTabStatus(directory, attempt + 1, seq);
          return;
        }
        setTabStatusState({ dir: directory, state: "error", error: formatRpcError(error) });
      }
    };

    const refreshStatus = async () => {
      const tab = activeTab();
      try {
        const next = (await rpc().status({}, rpcOptions())) as LeakGuardStatusPayload;
        setStatus(next);
      } catch {
        // Ignore transient startup RPC errors for the global status.
      }
      // Refresh the project tab even if the global fetch blipped, so a transient
      // global error can't leave a project tab stuck on its error banner.
      if (!servesFromGlobalStatus(tab)) {
        await refreshTabStatus(tab);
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

    // Strict 0-20 parse: rejects "", "07", "1.5", and "1e3" instead of guessing.
    const commitRedirects = (raw: string): void => {
      const trimmed = raw.trim();
      const hops = Number(trimmed);
      if (!Number.isInteger(hops) || hops < 0 || hops > 20 || String(hops) !== trimmed) {
        setRedirectsInvalid(true);
        return;
      }
      setRedirectsInvalid(false);
      void updateField((d) => {
        d.webfetch.maxRedirects = hops;
      }, "Update max redirect hops");
    };

    const resetAllProjectOverrides = (): Promise<boolean> =>
      runAction("Reset project overrides", () =>
        rpc().updateConfig({ scope: "project", resetAll: true }, targetRpcOptions()),
      );

    const setEnabled = (nextEnabled: boolean, scope: "global" | "project") => {
      if (busy()) return;
      // A global-scope call stays on the session directory even from a project
      // tab; only project-scope calls target the tab's worktree.
      const opts = scope === "project" ? targetRpcOptions() : rpcOptions();
      void runAction(
        nextEnabled ? "Enable Leak Guard" : "Turn off Leak Guard",
        () => rpc().setEnabled({ enabled: nextEnabled, scope }, opts),
      );
    };

    // Bubble scope toggles target the session's own project/global config, not the open settings tab.
    const setScopeEnabled = (scope: "global" | "project", enabled: boolean) => {
      if (busy()) return;
      const opts = scope === "project" ? rpcOptions(currentProjectDir()) : rpcOptions();
      void runAction(
        enabled ? "Enable Leak Guard" : "Turn off Leak Guard",
        () => rpc().setEnabled({ enabled, scope }, opts),
      );
    };

    // Turning project management off warns when known projects still have a
    // project config: those files can no longer be managed from this plugin.
    const handleLoadProjectConfigToggle = async (checked: boolean): Promise<void> => {
      let affected = 0;
      if (!checked) {
        const directories = collectKnownProjects(ctx).map((p) => p.directory);
        try {
          const res = await rpc().countProjectConfigs({ directories }, rpcOptions());
          if (isRecord(res) && typeof res.count === "number") affected = res.count;
        } catch {
          // Counting is best-effort; the toggle still applies.
        }
      }
      const saved = await updateField(
        (d) => {
          d.loadProjectConfig = checked;
        },
        "Update load project config",
      );
      if (saved && affected > 0) {
        ctx.toast.show({
          title: "Leak Guard",
          description: `Existing project configurations in ${affected} project${affected === 1 ? "" : "s"} can no longer be managed from this plugin.`,
          icon: "warning",
          duration: 5000,
        });
      }
    };

    // The header pill and commands stay global: they are session-level controls.
    const toggleEnabled = () => setEnabled(!status().enabled, "global");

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

    // Project management off ⇒ per-project tabs are hidden; if the active tab was
    // a project, fall back to Global so no project config stays on screen.
    createEffect(() => {
      const tab = activeTab();
      if (tab !== "global" && tab !== "info" && !projectManagementEnabled()) {
        setActiveTab("global");
      }
    });

    const getProtectionState = (s: LeakGuardStatusPayload): {
      label: string;
      tone: BadgeTone;
      pillTone: ComposerPillTone | undefined;
      pillLabel: string;
      titlebarLabel: string;
    } => {
      const globalCfg = s.globalConfig ?? s.config;
      // Hero badge (label/tone) stays state-based: it describes the actual protection
      // posture (secret scan, audit findings), not only the selected preset.
      let label: string;
      let tone: BadgeTone;
      if (!(s.enabled || globalCfg.enabled)) {
        label = "Disabled";
        tone = "danger";
      } else if (s.config.preset === "audit-only") {
        label = "Unprotected";
        tone = "danger";
      } else if (s.config.llmGuard.secretScan === "off" || s.config.preset === "balanced") {
        label = "Partially protected";
        tone = "caution";
      } else if (s.audit.highCount > 0) {
        label = "Action recommended";
        tone = "caution";
      } else {
        label = "Protected";
        tone = "safe";
      }
      // Bubble/header icon color follows the ACTIVE preset across scopes: the project-merged
      // config governs while the guard is on (s.enabled); when the project is off but global is
      // on, global governs; gray (no tone) only when both scopes are off.
      const toneCfg = s.globalConfig ?? s.config;
      const guardOn = s.enabled || toneCfg.enabled;
      const activeTone = guardOn ? resolvePresetTone(s.enabled ? s.config : toneCfg) : null;
      const pillTone = activeTone ? toneToPillTone(activeTone) : undefined;
      const pillLabel =
        activeTone === "danger" ? "Leak Guard (audit only)"
        : activeTone === "caution" ? "Leak Guard (partial)"
        : "Leak Guard";
      const titlebarLabel =
        activeTone === "safe" ? "Leak Guard active"
        : activeTone === "caution" ? "Leak Guard warnings"
        : activeTone === "danger" ? "Leak Guard (audit only)"
        : "Leak Guard off";
      return { label, tone, pillTone, pillLabel, titlebarLabel };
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
          description: "Audit opencode.json for risky settings",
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
      render: (input) => {
        const target = input?.target;
        if (target) {
          const owningTab =
            target === "show-bubble" || target === "show-header-button"
              ? "info"
              : "global";
          if (activeTab() !== owningTab) setActiveTab(owningTab);
          // Section entries land on their sub-tab so the revealed card is rendered.
          if (SECTION_TABS.some((tab) => tab.id === target)) setActiveSubTab(target);
        }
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
          // A redirect draft typed for one scope must not leak into another tab.
          setRedirectsDraft(null);
          setRedirectsInvalid(false);
          if (!servesFromGlobalStatus(tab)) {
            void refreshTabStatus(tab);
          }
          void refreshLogs();
        };
        const projects = () => knownProjects();
        // Project management off hides every per-project tab; the master switch
        // itself lives on the Settings & Info tab so it can always be turned back on.
        const visibleProjects = () => (projectManagementEnabled() ? projects() : []);

        const heroBadge = (): { label: string; tone: BadgeTone } => {
          if (isProjectTab()) {
            if (isUnconfiguredProjectTab()) return { label: "Not configured", tone: "neutral" };
            if (!s().enabled) return { label: "Disabled", tone: "danger" };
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
            modified={p.modified}
            placeholder={p.placeholder}
            emptyText={p.emptyText}
            divided={p.divided}
            splitCommas={p.splitCommas}
            items={p.items}
            onSave={p.onSave}
          />
        );

        // Every tool the agent knows about, for the toggle lists below. The server
        // unions configured blocked/disabled tools back into the registry list, so
        // already-blocked tools stay visible and toggleable.
        const toolOptions = (): LeakGuardToolInfo[] => s().availableTools ?? [];

        // The search block-list is enforced by removing or prompting the tool, so it
        // only makes sense for tools that actually search. Tools carry no "is search"
        // flag, so treat a tool as search-like when its name or description says "search".
        const isSearchLikeTool = (tool: LeakGuardToolInfo): boolean =>
          tool.id.toLowerCase().includes("search") || (tool.description ?? "").toLowerCase().includes("search");

        // Two-button row that turns every item in a toggle list on or off at once.
        const ToggleAllRow = (p: { onAll: () => void; onNone: () => void; allLabel?: string; noneLabel?: string }) => (
          <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
            <ctx.ui.Button variant="ghost" size="small" disabled={busy()} onClick={p.onAll}>
              {p.allLabel ?? "Turn all on"}
            </ctx.ui.Button>
            <ctx.ui.Button variant="ghost" size="small" disabled={busy()} onClick={p.onNone}>
              {p.noneLabel ?? "Turn all off"}
            </ctx.ui.Button>
          </div>
        );

        const ToolAccessList = (p: {
          tools: () => LeakGuardToolInfo[];
          disabled: () => string[];
          search: () => string[];
          showSearch: () => boolean;
          onSetEnabled: (id: string, enabled: boolean) => void;
          onSetSearch: (id: string, search: boolean) => void;
          onToggleAllEnabled?: (enabled: boolean) => void;
        }) => {
          // Filter + sort in one pass; <For> re-runs this only when a filter,
          // the tool list, or the enabled set actually changes.
          const visible = () => {
            const q = toolFilter().trim().toLowerCase();
            const access = toolAccessFilter();
            const searchFilter = p.showSearch() ? toolSearchFilter() : "all";
            const disabledSet = new Set(p.disabled());
            return p.tools()
              .filter((t) => {
                if (q && !t.id.toLowerCase().includes(q) && !(t.description ?? "").toLowerCase().includes(q)) {
                  return false;
                }
                if (access === "enabled" && disabledSet.has(t.id)) return false;
                if (access === "disabled" && !disabledSet.has(t.id)) return false;
                if (searchFilter === "search" && !isSearchLikeTool(t)) return false;
                if (searchFilter === "no-search" && isSearchLikeTool(t)) return false;
                return true;
              })
              .sort((a, b) => a.id.localeCompare(b.id));
          };
          return (
            <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
              <div style={{ display: "flex", "align-items": "flex-end", gap: "8px", "flex-wrap": "wrap" }}>
                <div style={{ flex: "1 1 180px", "min-width": "0" }}>
                  <ctx.ui.TextInput
                    label="Filter tools"
                    placeholder="Filter tools by name or description"
                    value={toolFilter()}
                    disabled={busy()}
                    onInput={(v: string) => setToolFilter(v)}
                  />
                </div>
                <SegmentedControl
                  ui={ctx.ui}
                  value={toolAccessFilter()}
                  options={[
                    { value: "all", label: "All" },
                    { value: "enabled", label: "Enabled" },
                    { value: "disabled", label: "Disabled" },
                  ]}
                  onChange={(v) => setToolAccessFilter(v)}
                />
                <Show when={p.showSearch()}>
                  <SegmentedControl
                    ui={ctx.ui}
                    value={toolSearchFilter()}
                    options={[
                      { value: "all", label: "All" },
                      { value: "search", label: "Search" },
                      { value: "no-search", label: "Not search" },
                    ]}
                    onChange={(v) => setToolSearchFilter(v)}
                  />
                </Show>
              </div>
              <Show when={p.onToggleAllEnabled}>
                <ToggleAllRow
                  onAll={() => p.onToggleAllEnabled!(true)}
                  onNone={() => p.onToggleAllEnabled!(false)}
                />
              </Show>
              <div
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "10px",
                  padding: "0 10px",
                  "font-size": "11px",
                  "font-weight": 600,
                  opacity: 0.55,
                }}
              >
                <div style={{ flex: "1" }}>Tool</div>
                <div style={{ width: "72px", "flex-shrink": "0", "text-align": "center" }}>Enabled</div>
                <Show when={p.showSearch()}>
                  <div style={{ width: "72px", "flex-shrink": "0", "text-align": "center" }}>Search</div>
                </Show>
              </div>
              <div
                style={{
                  "max-height": "260px",
                  "overflow-y": "auto",
                  display: "flex",
                  "flex-direction": "column",
                  padding: "4px 0",
                  background: "var(--surface-base)",
                  border: "1px solid var(--border-weak-base)",
                  "border-radius": "6px",
                  "box-sizing": "border-box",
                }}
              >
                <Show
                  when={visible().length > 0}
                  fallback={
                    <div style={{ opacity: 0.6, "font-size": "12px", padding: "6px 10px" }}>
                      {toolFilter() || toolAccessFilter() !== "all" || (p.showSearch() && toolSearchFilter() !== "all")
                        ? "No tools match the filter"
                        : "No tools available to list"}
                    </div>
                  }
                >
                  <For each={visible()}>
                    {(tool) => (
                      <div
                        style={{
                          display: "flex",
                          "align-items": "center",
                          gap: "10px",
                          padding: "7px 10px",
                          "border-bottom": "1px solid var(--border-weak-base)",
                        }}
                      >
                        <div style={{ flex: "1", "min-width": "0" }}>
                          <div
                            style={{
                              "font-family": monoFont(),
                              "font-size": "12px",
                              "font-weight": 500,
                              "word-break": "break-all",
                            }}
                          >
                            {tool.id}
                          </div>
                          <Show when={tool.description}>
                            <div style={{ "font-size": "11px", opacity: 0.72, "line-height": "1.4", "margin-top": "2px" }}>
                              {tool.description}
                            </div>
                          </Show>
                        </div>
                        <div style={{ width: "72px", "flex-shrink": "0", display: "flex", "justify-content": "center" }}>
                          <ctx.ui.Switch
                            label={`${tool.id} enabled`}
                            hideLabel
                            checked={!p.disabled().includes(tool.id)}
                            disabled={busy()}
                            onChange={(enabled) => p.onSetEnabled(tool.id, enabled)}
                          />
                        </div>
                        <Show when={p.showSearch()}>
                          <div style={{ width: "72px", "flex-shrink": "0", display: "flex", "justify-content": "center" }}>
                            <Show when={isSearchLikeTool(tool)}>
                              <ctx.ui.Switch
                                label={`Use ${tool.id} for web or code search`}
                                hideLabel
                                checked={p.search().includes(tool.id)}
                                disabled={busy()}
                                onChange={(search) => p.onSetSearch(tool.id, search)}
                              />
                            </Show>
                          </div>
                        </Show>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            </div>
          );
        };

        // Merge seen integrations with any configured-but-not-yet-seen IDs, then
        // apply the name filter and All/Allowed/Blocked access filter.
        const visibleIntegrations = (): AvailableIntegrationInfo[] => {
          const byId = new Map<string, AvailableIntegrationInfo>();
          for (const item of displayedStatus().availableIntegrations ?? []) {
            byId.set(item.id, item);
          }
          for (const id of [
            ...cfg().integrations.disabledIds,
            ...cfg().integrations.connectDisabledIds,
          ]) {
            if (!byId.has(id)) {
              byId.set(id, { id, name: id });
            }
          }
          const q = integrationFilter().trim().toLowerCase();
          const access = integrationAccessFilter();
          const providerIds = new Set(
            (displayedStatus().configuredInferenceServers?.providerIds ?? []).map((p) => p.toLowerCase()),
          );
          return Array.from(byId.values())
            .filter((item) => {
              if (q && !item.name.toLowerCase().includes(q) && !item.id.toLowerCase().includes(q)) {
                return false;
              }
              if (access !== "all") {
                const allowed = isIntegrationAllowedInScope(item.id, cfg(), providerIds);
                if (access === "allowed" && !allowed) return false;
                if (access === "blocked" && allowed) return false;
              }
              return true;
            })
            .sort((a, b) => a.name.localeCompare(b.name));
        };

        const allMcps = (): AvailableMcpServerInfo[] => {
          const byId = new Map<string, AvailableMcpServerInfo>();
          for (const item of displayedStatus().availableMcpServers ?? []) {
            byId.set(item.id, item);
          }
          for (const id of cfg().mcp.disabledIds) {
            if (!byId.has(id)) byId.set(id, { id, name: id });
          }
          return Array.from(byId.values());
        };

        const visibleMcps = (): AvailableMcpServerInfo[] => {
          const q = mcpFilter().trim().toLowerCase();
          return allMcps()
            .filter(
              (item) =>
                !q ||
                item.name.toLowerCase().includes(q) ||
                item.id.toLowerCase().includes(q),
            )
            // Local servers lead the list; within each group, alphabetical.
            .sort((a, b) => (a.local === true ? 0 : 1) - (b.local === true ? 0 : 1) || a.name.localeCompare(b.name));
        };

        const localMcpIds = (): string[] =>
          allMcps()
            .filter((item) => item.local === true)
            .map((item) => item.id);

        const mcpSandboxAvailable = (): boolean => displayedStatus().mcpSandbox?.available === true;

        const mcpSandboxWarning = (): string | undefined => displayedStatus().mcpSandbox?.warning;

        const isMcpSandboxed = (id: string): boolean =>
          cfg().mcp.sandboxedIds.some((entry) => entry.toLowerCase() === id.toLowerCase());

        // This server's network allowlist (domains/IPs it may reach when sandboxed).
        const mcpAllowedDomains = (id: string): string[] => {
          const lower = id.toLowerCase();
          for (const [key, domains] of Object.entries(cfg().mcp.sandboxAllowedDomains)) {
            if (key.toLowerCase() === lower) return domains;
          }
          return [];
        };

        // A row expands to show its allowlist only when it is a sandboxed LOCAL server.
        const isMcpRowExpandable = (id: string, local: boolean): boolean =>
          local && isMcpSandboxed(id);

        const isMcpRowExpanded = (id: string): boolean => expandedMcpRows().has(id);

        const toggleMcpRowExpanded = (id: string): void => {
          setExpandedMcpRows((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        };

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

        const customPresets = (): CustomPresetDefinition[] => {
          const global = s().globalConfig?.customPresets ?? cfg().customPresets ?? [];
          if (!isProjectTab()) return global;
          // Project tab: union the global list with the merged config's presets
          // (the project's own committed presets), deduped by id.
          const byId = new Map<string, CustomPresetDefinition>();
          for (const p of global) byId.set(p.id, p);
          for (const p of cfg().customPresets ?? []) byId.set(p.id, p);
          return [...byId.values()];
        };

        const allPresets = (): Array<{
          id: string;
          name: string;
          description: string;
          isCustom: boolean;
          config: CustomPresetDefinition["config"];
        }> => [
          ...PRESETS.map((p) => ({ ...p, isCustom: false })),
          ...customPresets().map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description ?? "Custom saved protection preset.",
            isCustom: true,
            config: p.config,
          })),
        ];

        const selectedPresetConfig = () => {
          const id = cfg().preset;
          return (allPresets().find((p) => p.id === id) ?? allPresets()[0]!).config;
        };

        const isConfigModifiedFromPreset = () => presetPolicyDiffer(cfg(), selectedPresetConfig());

        const activePresetLabel = () => {
          const id = cfg().preset;
          return allPresets().find((p) => p.id === id)?.name ?? "Custom";
        };

        const handleSaveCustomPreset = async () => {
          const name = savePresetName().trim();
          if (!name) {
            ctx.toast.show({
              title: "Leak Guard",
              description: "Please enter a preset name.",
              variant: "error",
              duration: 3000,
            });
            return;
          }
          if (findPresetByName(name, customPresets())) {
            ctx.toast.show({
              title: "Leak Guard",
              description: `A preset named "${name}" already exists.`,
              variant: "error",
              duration: 4000,
            });
            return;
          }
          const identical = allPresets().find((p) => !presetPolicyDiffer(cfg(), p.config));
          if (identical) {
            ctx.toast.show({
              title: "Leak Guard",
              description: `This configuration matches the "${identical.name}" preset.`,
              variant: "default",
              duration: 8000,
              actions: [
                {
                  label: `Switch to ${identical.name}`,
                  run: () => {
                    void runAction(`Apply ${identical.name}`, () =>
                      rpc().applyPreset(
                        { preset: identical.id as PresetId, scope: isProjectTab() ? "project" : "global" },
                        targetRpcOptions(),
                      ),
                    );
                  },
                },
              ],
            });
            setSavePresetOpen(false);
            return;
          }
          const ok = await runAction(`Save preset ${name}`, () =>
            rpc().saveCustomPreset(
              {
                name,
                config: cfg(),
                scope: isProjectTab() ? "project" : "global",
              },
              targetRpcOptions(),
            ),
          );
          if (ok) {
            setSavePresetName("");
            setSavePresetOpen(false);
          }
        };

        // Primary scope tabs: deliberately larger than the section sub-tabs below.
        const scopeTabStyle = (active: boolean) => ({
          display: "inline-flex",
          "align-items": "center",
          gap: "6px",
          padding: "10px 16px",
          "font-size": "14px",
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
        // Section sub-tabs: smaller pills, clearly secondary to the scope tabs.
        const subTabStyle = (active: boolean) => ({
          display: "inline-flex",
          "align-items": "center",
          padding: "5px 11px",
          "font-size": "12px",
          "font-weight": active ? "600" : "500",
          "line-height": "1.2",
          "white-space": "nowrap" as const,
          "flex-shrink": "0",
          cursor: "pointer",
          "border-radius": "999px",
          border: active ? "1px solid var(--border-weak-base)" : "1px solid transparent",
          background: active ? "var(--surface-raised-base, var(--surface-base))" : "transparent",
          color: "inherit",
          opacity: active ? 1 : 0.72,
        });
        const wheelToHorizontal = (e: WheelEvent & { currentTarget: HTMLDivElement }) => {
          const el = e.currentTarget;
          if (e.deltaY !== 0 && e.deltaX === 0 && el.scrollWidth > el.clientWidth) {
            const prev = el.scrollLeft;
            el.scrollLeft += e.deltaY;
            if (el.scrollLeft !== prev) e.preventDefault();
          }
        };
        // shortcut: raw <button> for compact borderless prev/next chevron styling; move to ctx.ui.IconButton if it grows inline style/disabled opacity control.
        const TabStepButton = (btnProps: {
          label: string;
          icon: "chevron-left" | "chevron-right";
          disabled: boolean;
          onClick: () => void;
        }) => (
          <button
            type="button"
            aria-label={btnProps.label}
            disabled={btnProps.disabled}
            onClick={btnProps.onClick}
            style={{
              display: "inline-flex",
              "align-items": "center",
              "justify-content": "center",
              padding: "6px 8px",
              border: "none",
              background: "transparent",
              color: "inherit",
              cursor: btnProps.disabled ? "default" : "pointer",
              opacity: btnProps.disabled ? 0.3 : 0.8,
              "flex-shrink": 0,
            }}
          >
            <ctx.ui.Icon name={btnProps.icon} size="small" />
          </button>
        );
        // shortcut: raw <button> because UiButtonProps has no role/aria-selected/style; move to ctx.ui.Button if it ever grows tab semantics.
        const ScopeTab = (tabProps: {
          active: boolean;
          icon: IconName;
          label: string;
          onClick: () => void;
        }) => (
          <button
            type="button"
            role="tab"
            aria-selected={tabProps.active}
            style={scopeTabStyle(tabProps.active)}
            onClick={tabProps.onClick}
          >
            <ctx.ui.Icon name={tabProps.icon} size="normal" />
            <span>{tabProps.label}</span>
          </button>
        );
        let tablistRef: HTMLDivElement | undefined;
        let subTablistRef: HTMLDivElement | undefined;
        const stepTabInList = (
          ids: readonly string[],
          currentIdx: number,
          delta: -1 | 1,
          select: (id: string) => void,
          listEl: HTMLDivElement | undefined,
        ) => {
          const nextIdx = currentIdx + delta;
          if (nextIdx < 0 || nextIdx >= ids.length) return;
          select(ids[nextIdx]);
          const target = listEl?.querySelectorAll?.('[role="tab"]')?.[nextIdx] as HTMLElement | undefined;
          target?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
        };
        const tabIds = () => ["info", "global", ...visibleProjects().map((p) => p.directory)];
        const activeTabIndex = () => {
          const idx = tabIds().indexOf(activeTab());
          return idx >= 0 ? idx : 0;
        };
        const stepTab = (delta: -1 | 1) =>
          stepTabInList(tabIds(), activeTabIndex(), delta, selectTab, tablistRef);
        const activeSubTabIndex = () => {
          const idx = SECTION_TABS.findIndex((t) => t.id === activeSubTab());
          return idx >= 0 ? idx : 0;
        };
        const stepSubTab = (delta: -1 | 1) =>
          stepTabInList(SECTION_TABS.map((t) => t.id), activeSubTabIndex(), delta, setActiveSubTab, subTablistRef);
        // Scope tabs: Settings & Info + Global + per-project (single scrollable line
        // with prev/next buttons). Rendered above every card on all tabs, so a tab
        // that failed to load can still navigate away.
        const scopeTabBar = () => (
          <div
            style={{
              display: "flex",
              "align-items": "center",
              gap: "4px",
              "border-bottom": "1px solid var(--border-weak-base)",
            }}
          >
            <TabStepButton
              label="Previous tab"
              icon="chevron-left"
              disabled={activeTabIndex() <= 0}
              onClick={() => stepTab(-1)}
            />
            <div
              ref={tablistRef}
              role="tablist"
              class="opencode-scope-tablist"
              onWheel={wheelToHorizontal}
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
              <ScopeTab
                active={activeTab() === "info"}
                icon="info"
                label="Settings & Info"
                onClick={() => selectTab("info")}
              />
              <ScopeTab
                active={activeTab() === "global"}
                icon="settings-gear"
                label="Global"
                onClick={() => selectTab("global")}
              />
              <For each={visibleProjects()}>
                {(proj) => (
                  <ScopeTab
                    active={activeTab() === proj.directory}
                    icon="folder"
                    label={proj.isCurrent ? `${proj.name} (Current)` : proj.name}
                    onClick={() => selectTab(proj.directory)}
                  />
                )}
              </For>
            </div>
            <TabStepButton
              label="Next tab"
              icon="chevron-right"
              disabled={activeTabIndex() >= tabIds().length - 1}
              onClick={() => stepTab(1)}
            />
          </div>
        );
        return (
          <div style={{ display: "flex", "flex-direction": "column", gap: "14px", padding: "12px 0" }}>
            {scopeTabBar()}

            {/* Settings & Info tab: display settings, suite, links */}
            <Show when={isInfoTab()}>
              {/* 8. Display & Controls (identical across all 3 plugins) */}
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
                  description="Show the Leak Guard status bubble above the prompt box for quick status and actions."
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
                  description="Show the Leak Guard button in the window header to quickly turn protection on or off."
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

              {/* 9. OpenCode Security Suite (identical across all 3 plugins) */}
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

              {/* 10. Links */}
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

            <Show when={!isInfoTab()}>
            <Show
              when={tabStatusView().state === "ready"}
              fallback={
                <>
                  {tabStatusView().state === "error" ? (
                    <SettingsCard>
                      <CardHeader
                        ui={ctx.ui}
                        icon="shield"
                        title="Leak Guard status unavailable"
                        description={
                          tabStatusError()
                            ? `Could not load this project's Leak Guard status: ${tabStatusError()}`
                            : "Could not load this project's Leak Guard status."
                        }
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

              <SettingRow
                ui={ctx.ui}
                id="leak-guard-enabled"
                title="Enable Leak Guard"
                description={
                  isProjectTab()
                    ? "Turn Leak Guard on or off for this project only. Global and other project settings are not changed."
                    : "Turn Leak Guard on or off everywhere. Projects that set their own choice keep theirs."
                }
                divided
              >
                <ctx.ui.Switch
                  label="Enable Leak Guard"
                  hideLabel
                  checked={
                    isProjectTab()
                      ? s().projectEnabled === true
                      : (s().globalConfig ?? s()).enabled !== false
                  }
                  disabled={busy()}
                  onChange={(checked) => setEnabled(checked, isProjectTab() ? "project" : "global")}
                />
              </SettingRow>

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
                        : "Disabled"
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

              {/* Protection Level Presets */}
              <div style={{ "padding-top": "10px", "border-top": "1px solid var(--border-weak-base)" }}>
                <div
                  style={{
                    display: "flex",
                    "justify-content": "space-between",
                    "align-items": "center",
                    gap: "8px",
                    "margin-bottom": "8px",
                    "flex-wrap": "wrap",
                  }}
                >
                  <div style={{ "font-size": "12px", "font-weight": 600, opacity: 0.8 }}>
                    Quick Protection Levels
                  </div>
                  <Show when={!savePresetOpen() && isConfigModifiedFromPreset()}>
                    <ctx.ui.Button
                      variant="ghost"
                      size="small"
                      disabled={busy()}
                      onClick={() => {
                        setSavePresetName("");
                        setSavePresetOpen(true);
                      }}
                    >
                      Save current as preset
                    </ctx.ui.Button>
                  </Show>
                </div>

                <Show when={savePresetOpen()}>
                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      gap: "8px",
                      "flex-wrap": "wrap",
                      "margin-bottom": "10px",
                      padding: "10px 12px",
                      "border-radius": "8px",
                      border: "1px solid var(--border-weak-base)",
                      background: "var(--surface-base)",
                    }}
                  >
                    <div style={{ flex: "1 1 200px" }}>
                      <ctx.ui.TextInput
                        label="Custom preset name"
                        placeholder="Enter unique preset name"
                        value={savePresetName()}
                        disabled={busy()}
                        onInput={(v: string) => setSavePresetName(v)}
                      />
                    </div>
                    <ctx.ui.Button
                      variant="submit"
                      size="small"
                      disabled={busy()}
                      onClick={() => void handleSaveCustomPreset()}
                    >
                      Save preset
                    </ctx.ui.Button>
                    <ctx.ui.Button
                      variant="ghost"
                      size="small"
                      disabled={busy()}
                      onClick={() => {
                        setSavePresetName("");
                        setSavePresetOpen(false);
                      }}
                    >
                      Cancel
                    </ctx.ui.Button>
                  </div>
                </Show>

                <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                  <For each={allPresets()}>
                    {(preset) => {
                      const summary = preset.isCustom
                        ? preset.description
                        : (PRESET_COPY[preset.id as "lockdown" | "balanced" | "audit-only"] ?? preset.description);
                      const isActive = () => cfg().preset === preset.id;
                      const presetTone = presetProtectionTone(preset);
                      const presetPalette = PALETTE[presetTone];
                      return (
                        <div
                          style={{
                            flex: "1 1 180px",
                            display: "flex",
                            "flex-direction": "column",
                            "border-radius": "8px",
                            border: isActive()
                              ? `1px solid rgba(${presetPalette.rgb}, 0.55)`
                              : "1px solid var(--border-weak-base)",
                            background: isActive()
                              ? `rgba(${presetPalette.rgb}, 0.08)`
                              : "var(--surface-base)",
                          }}
                        >
                          <button
                            type="button"
                            disabled={busy()}
                            onClick={() =>
                              void runAction(`Apply ${preset.name}`, () =>
                                rpc().applyPreset(
                                  {
                                    preset: preset.id as PresetId,
                                    scope: isProjectTab() ? "project" : "global",
                                  },
                                  targetRpcOptions(),
                                ),
                              )
                            }
                            style={{
                              flex: "1 1 auto",
                              "text-align": "left",
                              padding: "10px 12px",
                              border: "none",
                              background: "transparent",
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
                          <Show when={preset.isCustom}>
                            <div
                              style={{
                                display: "flex",
                                "justify-content": "flex-end",
                                padding: "0 8px 6px",
                              }}
                            >
                              <ctx.ui.Button
                                variant="ghost"
                                size="small"
                                disabled={busy()}
                                onClick={() =>
                                  void runAction(`Delete ${preset.name}`, () =>
                                    rpc().deleteCustomPreset(
                                      {
                                        id: preset.id,
                                        directories: projects().map((p) => p.directory),
                                      },
                                      targetRpcOptions(),
                                    ),
                                  )
                                }
                              >
                                Delete
                              </ctx.ui.Button>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>
            </SettingsCard>

            {/* Section sub-tabs: the former collapsible sections, one card at a time.
                shortcut: raw <button> because UiButtonProps has no role/aria-selected/style; same reason as ScopeTab. */}
            <div style={{ display: "flex", "align-items": "center", gap: "4px" }}>
              <TabStepButton
                label="Previous section"
                icon="chevron-left"
                disabled={activeSubTabIndex() <= 0}
                onClick={() => stepSubTab(-1)}
              />
              <div
                ref={subTablistRef}
                role="tablist"
                class="opencode-scope-tablist"
                onWheel={wheelToHorizontal}
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "4px",
                  flex: "1 1 auto",
                  "min-width": 0,
                  "flex-wrap": "nowrap",
                  "overflow-x": "auto",
                  "overflow-y": "hidden",
                  "scrollbar-width": "none",
                  "padding-top": "2px",
                }}
              >
                <For each={SECTION_TABS}>
                  {(tab) => (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeSubTab() === tab.id}
                      style={subTabStyle(activeSubTab() === tab.id)}
                      onClick={() => setActiveSubTab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  )}
                </For>
              </div>
              <TabStepButton
                label="Next section"
                icon="chevron-right"
                disabled={activeSubTabIndex() >= SECTION_TABS.length - 1}
                onClick={() => stepSubTab(1)}
              />
            </div>

            {/* 2. Data Leak Rules */}
            <Show when={activeSubTab() === "channel-policies"}>
              <SettingsCard id="channel-policies">
                <CardHeader
                  ui={ctx.ui}
                  icon="sliders"
                  title="Data Leak Rules"
                  description="Choose how OpenCode handles web searches, web links, external services, and notifications."
                />

                <div style={{ "padding-top": "8px", "border-top": "1px solid var(--border-weak-base)" }}>
              <SettingRow
                ui={ctx.ui}
                title="Web & code search"
                description="Control whether the AI can send search queries to external web or code search engines."
                modified={cfg().websearch.mode !== selectedPresetConfig().websearch.mode}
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
                modified={cfg().webfetch.mode !== selectedPresetConfig().webfetch.mode}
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

              <Show when={cfg().webfetch.mode === "redirect-guard"}>
                <SettingRow
                  ui={ctx.ui}
                  title="Maximum redirect hops"
                  description="How many redirects a web fetch may follow before Leak Guard blocks it (0-20). Press Enter to apply."
                  modified={cfg().webfetch.maxRedirects !== selectedPresetConfig().webfetch.maxRedirects}
                  divided
                >
                  <ctx.ui.TextInput
                    label="Maximum redirect hops"
                    placeholder="0-20"
                    value={redirectsDraft() ?? String(cfg().webfetch.maxRedirects)}
                    disabled={busy()}
                    invalid={redirectsInvalid()}
                    onInput={(v: string) => {
                      setRedirectsDraft(v);
                      setRedirectsInvalid(false);
                    }}
                    onSubmit={(v: string) => commitRedirects(v)}
                  />
                </SettingRow>
              </Show>

              <RuleList
                title="Blocked websites (WebFetch)"
                description="Websites that OpenCode is never allowed to fetch (supports wildcards like *.ngrok.io)."
                modified={!sameStringList(cfg().webfetch.deniedDomains, selectedPresetConfig().webfetch.deniedDomains)}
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
                modified={cfg().references.mode !== selectedPresetConfig().references.mode}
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
                  modified={!sameStringList(cfg().references.allowedUrls, selectedPresetConfig().references.allowedUrls)}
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
                title="Push notifications"
                description="Stop private code or API keys from appearing in push notifications."
                modified={cfg().push.mode !== selectedPresetConfig().push.mode}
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
                </div>
              </SettingsCard>
            </Show>

            {/* 3. Provider integrations */}
            <Show when={activeSubTab() === "integrations"}>
              <SettingsCard id="integrations">
                <CardHeader
                  ui={ctx.ui}
                  icon="extensions"
                  title="Provider integrations"
                  description="Turn third-party service integrations on or off."
                />
                <div style={{ "padding-top": "8px", "border-top": "1px solid var(--border-weak-base)" }}>

              <Show
                when={
                  (displayedStatus().availableIntegrations?.length ?? 0) > 0 ||
                  cfg().integrations.disabledIds.length > 0 ||
                  cfg().integrations.connectDisabledIds.length > 0
                }
              >
                <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                  <div style={{ display: "flex", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
                    <div style={{ "font-size": "12px", "font-weight": 500, color: "var(--text-strong)" }}>
                      Integration toggles
                    </div>
                    <Show
                      when={
                        !sameStringList(cfg().integrations.disabledIds, selectedPresetConfig().integrations.disabledIds) ||
                        !sameStringList(
                          cfg().integrations.connectDisabledIds,
                          selectedPresetConfig().integrations.connectDisabledIds,
                        )
                      }
                    >
                      <StatusBadge tone="caution" label="Modified from preset" />
                    </Show>
                  </div>
                  <div style={{ "font-size": "11.5px", color: "var(--text-weak)", "line-height": "1.4" }}>
                    Turn each integration on or off. New integrations appear here automatically.
                  </div>

                  <div style={{ display: "flex", "align-items": "flex-end", gap: "8px", "flex-wrap": "wrap" }}>
                    <div style={{ flex: "1 1 180px", "min-width": "0" }}>
                      <ctx.ui.TextInput
                        label="Filter integrations"
                        placeholder="Filter integrations by name"
                        value={integrationFilter()}
                        disabled={busy()}
                        onInput={(v: string) => setIntegrationFilter(v)}
                      />
                    </div>
                    <SegmentedControl
                      ui={ctx.ui}
                      value={integrationAccessFilter()}
                      options={[
                        { value: "all", label: "All" },
                        { value: "allowed", label: "Allowed" },
                        { value: "blocked", label: "Blocked" },
                      ]}
                      onChange={(v) => setIntegrationAccessFilter(v)}
                    />
                  </div>

                  <ToggleAllRow
                    onAll={() =>
                      void updateField((d) => {
                        d.integrations.disabledIds = [];
                        d.integrations.connectDisabledIds = [];
                      }, "Turn on all integrations")
                    }
                    onNone={() =>
                      void updateField((d) => {
                        // Configured inference servers stay reachable, so they are
                        // never added to the disabled lists.
                        const providerIds = new Set(
                          (displayedStatus().configuredInferenceServers?.providerIds ?? []).map((p) =>
                            p.toLowerCase(),
                          ),
                        );
                        const ids = new Set<string>();
                        for (const item of displayedStatus().availableIntegrations ?? []) ids.add(item.id);
                        for (const id of d.integrations.disabledIds) ids.add(id);
                        for (const id of d.integrations.connectDisabledIds) ids.add(id);
                        const blocked = Array.from(ids).filter((id) => !providerIds.has(id.toLowerCase()));
                        d.integrations.disabledIds = blocked;
                        d.integrations.connectDisabledIds = blocked;
                      }, "Turn off all integrations")
                    }
                  />

                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      gap: "10px",
                      padding: "0 10px",
                      "font-size": "11px",
                      "font-weight": 600,
                      opacity: 0.55,
                    }}
                  >
                    <div style={{ flex: "1" }}>Integration</div>
                    <div style={{ width: "72px", "flex-shrink": "0", "text-align": "center" }}>Use</div>
                    <div style={{ width: "72px", "flex-shrink": "0", "text-align": "center" }}>Connect</div>
                  </div>

                  <div
                    style={{
                      "max-height": "260px",
                      "overflow-y": "auto",
                      display: "flex",
                      "flex-direction": "column",
                      padding: "4px 0",
                      background: "var(--surface-base)",
                      border: "1px solid var(--border-weak-base)",
                      "border-radius": "6px",
                      "box-sizing": "border-box",
                    }}
                  >
                    <Show
                      when={visibleIntegrations().length > 0}
                      fallback={
                        <div style={{ opacity: 0.6, "font-size": "12px", padding: "6px 10px" }}>
                          {integrationFilter() || integrationAccessFilter() !== "all"
                            ? "No integrations match the filter"
                            : "No integrations available to list"}
                        </div>
                      }
                    >
                      <For each={visibleIntegrations()}>
                        {(item) => {
                          const configuredProviderIds = () =>
                            new Set(
                              (displayedStatus().configuredInferenceServers?.providerIds ?? []).map((p) =>
                                p.toLowerCase(),
                              ),
                            );
                          const isConfiguredServer = () => configuredProviderIds().has(item.id.toLowerCase());
                          const allowedHere = () => isIntegrationAllowedInScope(item.id, cfg(), configuredProviderIds());
                          const connectAllowedHere = () =>
                            isIntegrationConnectAllowedInScope(item.id, cfg(), configuredProviderIds());
                          const switchDisabled = () => busy() || isConfiguredServer();
                          const connectSwitchDisabled = () => busy() || isConfiguredServer() || !allowedHere();

                          return (
                            <div
                              style={{
                                display: "flex",
                                "align-items": "center",
                                gap: "10px",
                                padding: "7px 10px",
                                "border-bottom": "1px solid var(--border-weak-base)",
                              }}
                            >
                              <div style={{ flex: "1", "min-width": 0 }}>
                                <div style={{ display: "flex", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
                                  <span style={{ "font-size": "12px", "font-weight": 500, color: "var(--text-strong)" }}>
                                    {item.name}
                                  </span>
                                  <Show when={item.id !== item.name}>
                                    <span
                                      style={{
                                        "font-family": monoFont(),
                                        "font-size": "10.5px",
                                        color: "var(--text-weak)",
                                      }}
                                    >
                                      {item.id}
                                    </span>
                                  </Show>
                                  <Show when={item.source}>
                                    <span
                                      style={{
                                        "font-family": monoFont(),
                                        "font-size": "10.5px",
                                        color: "var(--text-weak)",
                                      }}
                                    >
                                      ({item.source})
                                    </span>
                                  </Show>
                                </div>
                                <div
                                  style={{ "font-size": "11px", opacity: 0.72, "line-height": "1.4", "margin-top": "2px" }}
                                >
                                  {isConfiguredServer()
                                    ? "Configured inference server in opencode.json (always accessible)."
                                    : !allowedHere()
                                      ? "Blocked in this scope (cannot use or connect)."
                                      : connectAllowedHere()
                                        ? "Allowed to use and connect in this scope."
                                        : "Allowed to use, but new connections are blocked in this scope."}
                                </div>
                              </div>
                              <div style={{ width: "72px", "flex-shrink": "0", display: "flex", "justify-content": "center" }}>
                                <ctx.ui.Switch
                                  label={`Allow integration ${item.name}`}
                                  hideLabel
                                  checked={allowedHere()}
                                  disabled={switchDisabled()}
                                  onChange={(checked) => {
                                    void updateField((d) => {
                                      const lower = item.id.toLowerCase();
                                      d.integrations.disabledIds = d.integrations.disabledIds.filter(
                                        (entry) => entry.toLowerCase() !== lower,
                                      );
                                      if (!checked) {
                                        d.integrations.disabledIds.push(item.id);
                                      }
                                    }, `${checked ? "Allow" : "Block"} integration ${item.name}`);
                                  }}
                                />
                              </div>
                              <div style={{ width: "72px", "flex-shrink": "0", display: "flex", "justify-content": "center" }}>
                                <ctx.ui.Switch
                                  label={`Allow connecting ${item.name}`}
                                  hideLabel
                                  checked={connectAllowedHere()}
                                  disabled={connectSwitchDisabled()}
                                  onChange={(checked) => {
                                    void updateField((d) => {
                                      const lower = item.id.toLowerCase();
                                      d.integrations.connectDisabledIds = d.integrations.connectDisabledIds.filter(
                                        (entry) => entry.toLowerCase() !== lower,
                                      );
                                      if (!checked) {
                                        d.integrations.connectDisabledIds.push(item.id);
                                      }
                                    }, `${checked ? "Allow" : "Block"} connecting ${item.name}`);
                                  }}
                                />
                              </div>
                            </div>
                          );
                        }}
                      </For>
                    </Show>
                  </div>
                </div>
              </Show>
                </div>
              </SettingsCard>
            </Show>

            {/* 4. MCP servers */}
            <Show when={activeSubTab() === "mcp-servers"}>
              <SettingsCard id="mcp-servers">
                <CardHeader
                  ui={ctx.ui}
                  icon="mcp"
                  title="MCP servers"
                  description="Turn MCP servers on or off."
                  badge={
                    !sameStringList(cfg().mcp.disabledIds, selectedPresetConfig().mcp.disabledIds) ||
                    !sameStringList(cfg().mcp.sandboxedIds, selectedPresetConfig().mcp.sandboxedIds) ||
                    !sameDomainMap(cfg().mcp.sandboxAllowedDomains, selectedPresetConfig().mcp.sandboxAllowedDomains)
                      ? { tone: "caution", label: "Modified from preset" }
                      : undefined
                  }
                />
                <div style={{ "padding-top": "8px", "border-top": "1px solid var(--border-weak-base)" }}>
                  <Show
                    when={
                      (displayedStatus().availableMcpServers?.length ?? 0) > 0 ||
                      cfg().mcp.disabledIds.length > 0 ||
                      cfg().mcp.sandboxedIds.length > 0
                    }
                    fallback={
                      <div style={{ "font-size": "12px", opacity: 0.7 }}>
                        No MCP servers are configured in opencode.json.
                      </div>
                    }
                  >
                    <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                      <div style={{ "font-size": "11.5px", color: "var(--text-weak)", "line-height": "1.4" }}>
                        Turn each MCP server on or off. New servers appear here automatically.
                      </div>

                      <ctx.ui.TextInput
                        label="Filter MCP servers"
                        placeholder="Filter MCP servers by name"
                        value={mcpFilter()}
                        disabled={busy()}
                        onInput={(v: string) => setMcpFilter(v)}
                      />

                      <ToggleAllRow
                        onAll={() =>
                          void updateField((d) => {
                            d.mcp.disabledIds = [];
                          }, "Turn on all MCP servers")
                        }
                        onNone={() =>
                          void updateField((d) => {
                            d.mcp.disabledIds = allMcps().map((s) => s.id);
                          }, "Turn off all MCP servers")
                        }
                      />

                      <div
                        style={{
                          display: "flex",
                          "flex-direction": "column",
                          gap: "8px",
                          padding: "12px",
                          background: "var(--surface-base)",
                          border: "1px solid var(--border-weak-base)",
                          "border-radius": "8px",
                        }}
                      >
                        <div>
                          <div style={{ "font-size": "12px", "font-weight": 500, color: "var(--text-strong)" }}>
                            Sandbox local servers
                          </div>
                          <div style={{ "font-size": "11px", opacity: 0.72, "line-height": "1.45", "margin-top": "2px" }}>
                            Run local MCP servers inside an OS-level sandbox. Sandboxed servers can't read your
                            credentials (~/.ssh, ~/.aws, …), can only write to a temporary folder, and have their
                            network blocked by default — expand a sandboxed server's row to whitelist the domains or
                            IPs it may reach. Remote (URL) servers can't be sandboxed, and turning a sandbox on or
                            off restarts that server.
                          </div>
                        </div>
                        <Show
                          when={mcpSandboxAvailable()}
                          fallback={
                            <CalloutBanner
                              tone="caution"
                              message={mcpSandboxWarning() ?? "Sandboxing is not available on this system."}
                            />
                          }
                        >
                          <ToggleAllRow
                            allLabel="Sandbox all local servers"
                            noneLabel="Remove all sandboxes"
                            onAll={() =>
                              void updateField((d) => {
                                d.mcp.sandboxedIds = localMcpIds();
                              }, "Sandbox all local MCP servers")
                            }
                            onNone={() =>
                              void updateField((d) => {
                                d.mcp.sandboxedIds = [];
                              }, "Remove all MCP server sandboxes")
                            }
                          />
                        </Show>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          "align-items": "center",
                          gap: "10px",
                          padding: "0 10px",
                          "font-size": "11px",
                          "font-weight": 600,
                          opacity: 0.55,
                        }}
                      >
                        <div style={{ flex: "1" }}>Server</div>
                        <div style={{ width: "72px", "flex-shrink": "0", "text-align": "center" }}>Allow</div>
                        <Show when={localMcpIds().length > 0}>
                          <div style={{ width: "72px", "flex-shrink": "0", "text-align": "center" }}>Sandbox</div>
                        </Show>
                      </div>

                      <div
                        style={{
                          "max-height": "260px",
                          "overflow-y": "auto",
                          display: "flex",
                          "flex-direction": "column",
                          padding: "4px 0",
                          background: "var(--surface-base)",
                          border: "1px solid var(--border-weak-base)",
                          "border-radius": "6px",
                          "box-sizing": "border-box",
                        }}
                      >
                        <Show
                          when={visibleMcps().length > 0}
                          fallback={
                            <div style={{ opacity: 0.6, "font-size": "12px", padding: "6px 10px" }}>
                              No MCP servers match the filter
                            </div>
                          }
                        >
                          <For each={visibleMcps()}>
                            {(item) => {
                              const enabledHere = () =>
                                !cfg().mcp.disabledIds.some(
                                  (d) => d.toLowerCase() === item.id.toLowerCase(),
                                );
                              const isLocal = item.local === true;
                              // Accessors, not values. <For> builds each row inside an
                              // untracked scope, so a plain const here is read once and frozen;
                              // calling these inside <Show when={...}> / JSX keeps the signal
                              // reads tracked so expand/collapse and the sandbox toggle stay live.
                              const expandable = () => isMcpRowExpandable(item.id, isLocal);
                              const expanded = () => isMcpRowExpanded(item.id);
                              return (
                                <div style={{ "border-bottom": "1px solid var(--border-weak-base)" }}>
                                  <div
                                    style={{
                                      display: "flex",
                                      "align-items": "center",
                                      gap: "10px",
                                      padding: "7px 10px",
                                    }}
                                  >
                                    <div style={{ flex: "1", "min-width": 0 }}>
                                      <div style={{ display: "flex", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
                                        <Show when={expandable()}>
                                          <ctx.ui.Button
                                            variant="ghost"
                                            size="small"
                                            aria-label={
                                              expanded()
                                                ? `Collapse network allowlist for ${item.name}`
                                                : `Expand network allowlist for ${item.name}`
                                            }
                                            onClick={() => toggleMcpRowExpanded(item.id)}
                                          >
                                            {expanded() ? "▾" : "▸"}
                                          </ctx.ui.Button>
                                        </Show>
                                        {/* Title text toggles the row too. The handler sits on this
                                            span and the subtitle below — never on an ancestor of the
                                            chevron button — so a chevron click can't also bubble
                                            into it and double-toggle the row. */}
                                        <span
                                          style={{
                                            display: "inline-flex",
                                            "align-items": "center",
                                            gap: "6px",
                                            "flex-wrap": "wrap",
                                            ...(expandable() ? { cursor: "pointer" } : {}),
                                          }}
                                          onClick={() => {
                                            if (expandable()) toggleMcpRowExpanded(item.id);
                                          }}
                                        >
                                          <span style={{ "font-size": "12px", "font-weight": 500, color: "var(--text-strong)" }}>
                                            {item.name}
                                          </span>
                                          <Show when={item.id !== item.name}>
                                            <span
                                              style={{
                                                "font-family": monoFont(),
                                                "font-size": "10.5px",
                                                color: "var(--text-weak)",
                                              }}
                                            >
                                              {item.id}
                                            </span>
                                          </Show>
                                        </span>
                                      </div>
                                      <div
                                        style={{
                                          "font-size": "11px",
                                          opacity: 0.72,
                                          "line-height": "1.4",
                                          "margin-top": "2px",
                                          ...(expandable() ? { cursor: "pointer" } : {}),
                                        }}
                                        onClick={() => {
                                          if (expandable()) toggleMcpRowExpanded(item.id);
                                        }}
                                      >
                                        {enabledHere()
                                          ? isLocal && isMcpSandboxed(item.id)
                                            ? "Enabled and sandboxed in this scope."
                                            : "Enabled in this scope."
                                          : "Disabled in this scope (its tools are unavailable)."}
                                      </div>
                                    </div>
                                    <div style={{ "flex-shrink": "0", display: "flex", "align-items": "center" }}>
                                      <StatusBadge tone={isLocal ? "neutral" : "caution"} label={isLocal ? "Local" : "Remote"} />
                                    </div>
                                    <div style={{ width: "72px", "flex-shrink": "0", display: "flex", "justify-content": "center" }}>
                                      <ctx.ui.Switch
                                        label={`Allow MCP server ${item.name}`}
                                        hideLabel
                                        checked={enabledHere()}
                                        disabled={busy()}
                                        onChange={(checked) => {
                                          void updateField((d) => {
                                            const lower = item.id.toLowerCase();
                                            d.mcp.disabledIds = d.mcp.disabledIds.filter(
                                              (entry) => entry.toLowerCase() !== lower,
                                            );
                                            if (!checked) {
                                              d.mcp.disabledIds.push(item.id);
                                            }
                                          }, `${checked ? "Allow" : "Block"} MCP server ${item.name}`);
                                        }}
                                      />
                                    </div>
                                    <Show when={localMcpIds().length > 0}>
                                      <div style={{ width: "72px", "flex-shrink": "0", display: "flex", "justify-content": "center" }}>
                                        <Show when={isLocal}>
                                          <ctx.ui.Switch
                                            label={`Sandbox MCP server ${item.name}`}
                                            hideLabel
                                            checked={isMcpSandboxed(item.id)}
                                            disabled={busy() || !mcpSandboxAvailable()}
                                            onChange={(checked) => {
                                              void updateField((d) => {
                                                const lower = item.id.toLowerCase();
                                                d.mcp.sandboxedIds = d.mcp.sandboxedIds.filter(
                                                  (entry) => entry.toLowerCase() !== lower,
                                                );
                                                if (checked) {
                                                  d.mcp.sandboxedIds.push(item.id);
                                                }
                                              }, `${checked ? "Sandbox" : "Unsandbox"} MCP server ${item.name}`);
                                            }}
                                          />
                                        </Show>
                                      </div>
                                    </Show>
                                  </div>
                                  <Show when={expandable() && expanded()}>
                                    <div style={{ padding: "2px 10px 10px 34px" }}>
                                      <RuleListEditor
                                        ui={ctx.ui}
                                        monoFont={monoFont()}
                                        title={`network allowlist for ${item.name}`}
                                        description="Domains or IP addresses this server may reach. Anything not listed is blocked."
                                        placeholder="example.com, *.example.com, or 1.2.3.4"
                                        emptyText="No allowed domains — this server has no network access."
                                        busy={busy}
                                        items={() => mcpAllowedDomains(item.id)}
                                        onSave={(next) =>
                                          updateField((d) => {
                                            d.mcp.sandboxAllowedDomains[item.id] = next;
                                          }, `Update network allowlist for ${item.name}`)
                                        }
                                      />
                                    </div>
                                  </Show>
                                </div>
                              );
                            }}
                          </For>
                        </Show>
                      </div>
                    </div>
                  </Show>
                </div>
              </SettingsCard>
            </Show>

            {/* 5. Agent tools */}
            <Show when={activeSubTab() === "agent-tools"}>
              <SettingsCard id="agent-tools">
                <CardHeader
                  ui={ctx.ui}
                  icon="terminal"
                  title="Agent tools"
                  description="Turn tools on or off for the agent, and mark which ones count as web or code search so the Web & code search rule applies to them."
                  badge={
                    !sameStringList(cfg().websearch.blockedTools, selectedPresetConfig().websearch.blockedTools) ||
                    !sameStringList(cfg().agents.disabledTools, selectedPresetConfig().agents.disabledTools)
                      ? { tone: "caution", label: "Modified from preset" }
                      : undefined
                  }
                />
                <div style={{ "padding-top": "8px", "border-top": "1px solid var(--border-weak-base)" }}>
                  <ToolAccessList
                    tools={toolOptions}
                    disabled={() => cfg().agents.disabledTools}
                    search={() => cfg().websearch.blockedTools}
                    showSearch={() => cfg().websearch.mode !== "allow"}
                    onSetEnabled={(id, enabled) =>
                      updateField(
                        (d) => {
                          const tools = new Set(d.agents.disabledTools);
                          if (enabled) tools.delete(id);
                          else tools.add(id);
                          d.agents.disabledTools = [...tools];
                        },
                        "Update agent tool access",
                      )
                    }
                    onSetSearch={(id, search) =>
                      updateField(
                        (d) => {
                          const tools = new Set(d.websearch.blockedTools);
                          if (search) tools.add(id);
                          else tools.delete(id);
                          d.websearch.blockedTools = [...tools];
                        },
                        "Update search tools",
                      )
                    }
                    onToggleAllEnabled={(enabled) =>
                      updateField(
                        (d) => {
                          // Toggle the Enabled column only; the Search column is a
                          // classifier, not an on/off access switch.
                          d.agents.disabledTools = enabled ? [] : toolOptions().map((t) => t.id);
                        },
                        enabled ? "Turn on all agent tools" : "Turn off all agent tools",
                      )
                    }
                  />
                </div>
              </SettingsCard>
            </Show>

            {/* 6. Connection methods */}
            <Show when={activeSubTab() === "connection-methods"}>
              <SettingsCard id="connection-methods">
                <CardHeader
                  ui={ctx.ui}
                  icon="key"
                  title="Connection methods"
                  description="Control which authentication and connection methods OpenCode integrations can offer."
                  badge={
                    !sameStringList(
                      cfg().integrations.disabledConnectMethods,
                      selectedPresetConfig().integrations.disabledConnectMethods,
                    )
                      ? { tone: "caution", label: "Modified from preset" }
                      : undefined
                  }
                />
                <div style={{ "padding-top": "8px" }}>
                  <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                    <ToggleAllRow
                      onAll={() =>
                        void updateField((d) => {
                          d.integrations.disabledConnectMethods = [];
                        }, "Turn on all connection methods")
                      }
                      onNone={() =>
                        void updateField((d) => {
                          d.integrations.disabledConnectMethods = CONNECT_METHOD_META.map((m) => m.type);
                        }, "Turn off all connection methods")
                      }
                    />
                    <For each={CONNECT_METHOD_META}>
                      {(method) => {
                        const enabledHere = () =>
                          !cfg().integrations.disabledConnectMethods.includes(method.type);
                        const methodDisabled = () => busy();

                        return (
                          <div
                            style={{
                              display: "flex",
                              "align-items": "center",
                              "justify-content": "space-between",
                              gap: "12px",
                              "padding-top": "8px",
                              "border-top": "1px solid var(--border-weak-base)",
                            }}
                          >
                            <div style={{ display: "flex", "flex-direction": "column", gap: "2px", "min-width": 0 }}>
                              <div style={{ "font-size": "12px", "font-weight": 500, color: "var(--text-strong)" }}>
                                {method.title}
                              </div>
                              <div style={{ "font-size": "11px", color: "var(--text-weak)" }}>
                                {method.description}
                              </div>
                            </div>
                            <ctx.ui.Switch
                              label={`Allow connect method ${method.title}`}
                              hideLabel
                              checked={enabledHere()}
                              disabled={methodDisabled()}
                              onChange={(checked) => {
                                void updateField((d) => {
                                  d.integrations.disabledConnectMethods =
                                    d.integrations.disabledConnectMethods.filter(
                                      (entry) => entry !== method.type,
                                    );
                                  if (!checked) {
                                    d.integrations.disabledConnectMethods.push(method.type);
                                  }
                                }, `${checked ? "Allow" : "Block"} ${method.title}`);
                              }}
                            />
                          </div>
                        );
                      }}
                    </For>
                  </div>
                </div>
              </SettingsCard>
            </Show>

            {/* 7. AI Privacy & Secret Scanning */}
            <Show when={activeSubTab() === "ai-privacy"}>
              <SettingsCard id="ai-privacy">
                <CardHeader
                  ui={ctx.ui}
                  icon="key"
                  title="AI Privacy & Secret Scanning"
                  badge={{ ...secretScanStatus(), dot: true }}
                  description="Protects API keys, passwords, and private tokens before anything is sent to an AI model."
                />
                <div style={{ "padding-top": "8px", "border-top": "1px solid var(--border-weak-base)" }}>
              <SettingRow
                ui={ctx.ui}
                title="Scan outgoing prompts for secrets"
                description="Automatically catches API keys, private keys, and access tokens before they leave your computer."
                tip="Choose 'Block' to stop the message entirely, or 'Redact' to replace detected secrets with placeholders so the message can still go through."
                modified={cfg().llmGuard.secretScan !== selectedPresetConfig().llmGuard.secretScan}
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
                tip="When enabled, cloud models (such as Anthropic, OpenAI, or Google) are disconnected. Only localhost, approved private AI servers, and inference servers configured in opencode.json remain usable."
                modified={cfg().llmGuard.localOnly !== selectedPresetConfig().llmGuard.localOnly}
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

              <Show when={cfg().llmGuard.localOnly}>
                <CalloutBanner
                  tone="caution"
                  message="Local-only AI models is active: cloud AI providers are blocked, and only localhost, approved private AI servers, and inference servers configured in opencode.json are accessible."
                />
              </Show>

              <Show when={!isProjectTab() && cfg().llmGuard.localOnly}>
                <RuleList
                  title="Approved private AI servers"
                  description="Specific server URLs (with optional port) allowed while Local-only AI models is turned on."
                  tip="Must start with http://, https://, ws://, or wss:// (for example, http://localhost:11434 or https://nas.local:8080)."
                  modified={!sameStringList(cfg().llmGuard.allowedBaseUrls, selectedPresetConfig().llmGuard.allowedBaseUrls)}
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

              <Show
                when={
                  (displayedStatus().configuredInferenceServers?.baseUrls.length ?? 0) > 0 ||
                  (displayedStatus().configuredInferenceServers?.providerIds.length ?? 0) > 0
                }
              >
                <div
                  style={{
                    padding: "12px",
                    "border-radius": "8px",
                    border: "1px solid var(--border-weak-base)",
                    background: "var(--surface-base)",
                    display: "flex",
                    "flex-direction": "column",
                    gap: "4px",
                  }}
                >
                  <div style={{ "font-size": "12px", "font-weight": 500, color: "var(--text-strong)" }}>
                    Auto-allowed inference servers from opencode.json
                  </div>
                  <div style={{ "font-size": "11.5px", color: "var(--text-weak)", "line-height": "1.4" }}>
                    Inference servers configured in your OpenCode config stay accessible automatically whenever Leak Guard starts or opencode.json changes.
                  </div>
                  <Show when={(displayedStatus().configuredInferenceServers?.baseUrls.length ?? 0) > 0}>
                    <div
                      style={{
                        "font-family": monoFont(),
                        "font-size": "11px",
                        color: "var(--text-base)",
                        "word-break": "break-word",
                      }}
                    >
                      {displayedStatus().configuredInferenceServers!.baseUrls.join(", ")}
                    </div>
                  </Show>
                  <Show when={(displayedStatus().configuredInferenceServers?.providerIds.length ?? 0) > 0}>
                    <div
                      style={{
                        "font-family": monoFont(),
                        "font-size": "11px",
                        color: "var(--text-weak)",
                        "word-break": "break-word",
                      }}
                    >
                      Providers: {displayedStatus().configuredInferenceServers!.providerIds.join(", ")}
                    </div>
                  </Show>
                </div>
              </Show>

              {/* Advanced leak guard options: always visible, no drawer toggle */}
              <div
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  gap: "10px",
                  "padding-top": "10px",
                  "border-top": "1px solid var(--border-weak-base)",
                }}
              >
                    <SettingRow
                      ui={ctx.ui}
                      title="Block private network IPs in WebFetch"
                      description="Prevent web fetches from accessing localhost, your home router, or internal company networks."
                      tip="Protects against SSRF attacks where a malicious link tries to read internal network services."
                      modified={cfg().webfetch.blockPrivateIps !== selectedPresetConfig().webfetch.blockPrivateIps}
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
                      modified={cfg().skills.mode !== selectedPresetConfig().skills.mode}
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
                        modified={!sameStringList(cfg().skills.allowedIds, selectedPresetConfig().skills.allowedIds)}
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
                      modified={!sameStringList(cfg().llmGuard.customPatterns, selectedPresetConfig().llmGuard.customPatterns)}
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

                    <SettingRow
                      ui={ctx.ui}
                      title="Load per-project leak-guard.json"
                      description="Let each project override the global settings via .opencode/leak-guard.json; options a project leaves unset fall back to the global config."
                      tip="Global-only setting. When off, project tabs and the bubble's project toggle are hidden, and .opencode/leak-guard.json files are ignored."
                      divided
                    >
                      <ctx.ui.Switch
                        label="Load project leak-guard.json"
                        hideLabel
                        checked={projectManagementEnabled()}
                        disabled={busy() || isProjectTab()}
                        onChange={(checked) => void handleLoadProjectConfigToggle(checked)}
                      />
                    </SettingRow>
              </div>
              </div>
              </SettingsCard>
            </Show>

            {/* 8. OpenCode Security Check (Hardening Audit) */}
            <Show when={activeSubTab() === "security-check"}>
              <SettingsCard id="security-check">
                <CardHeader
                  ui={ctx.ui}
                  icon="checklist"
                  title="OpenCode Security Check"
                  badge={{ ...auditStatus(), dot: true }}
                  description="Checks opencode.json for risky settings and shows findings to review."
                />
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
              </SettingsCard>
            </Show>

            {/* 9. Activity Log */}
            <Show when={activeSubTab() === "activity-log"}>
              <SettingsCard id="activity-log">
                <CardHeader
                  ui={ctx.ui}
                  icon="console"
                  title="Activity Log"
                  badge={{ tone: "neutral", label: `${logs()?.entries.length ?? 0} events` }}
                />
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
              </SettingsCard>
            </Show>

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
        const presetLabel = (cfg: LeakGuardConfig) =>
          getPresetById(cfg.preset ?? "balanced", cfg.customPresets ?? [])?.name ?? cfg.preset ?? "balanced";
        const changeDetail = (cfg: LeakGuardConfig) => {
          const changed = countPresetDeviations(cfg);
          return changed === 0 ? "matches preset" : `${changed} changed`;
        };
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
          // Show the effective project preset whenever project scope is active, even
          // when the selection matches global or only `enabled` was toggled (no overrides).
          ...(currentProjectDir() && globalCfg.loadProjectConfig
            ? [
                {
                  id: "project-preset",
                  label: `Project: ${presetLabel(s.config)}`,
                  detail: changeDetail(s.config),
                },
              ]
            : []),
          {
            id: "global-preset",
            label: `Global: ${presetLabel(globalCfg)}`,
            detail: changeDetail(globalCfg),
          },
          // shortcut: pill rows have no native separator; this dash row stands in
          {
            id: "separator-top",
            label: "─".repeat(20),
          },
          ...(currentProjectDir() && globalCfg.loadProjectConfig
            ? [
                {
                  id: "toggle-project",
                  label: s.projectEnabled === true
                    ? "Turn off Leak Guard for this project"
                    : "Enable Leak Guard for this project",
                  icon: "shield" as const,
                  tone: s.projectEnabled === true ? toneToPillTone(resolvePresetTone(s.config)) : undefined,
                  detail: s.projectEnabled === true ? "On" : "Off",
                  run: () => void setScopeEnabled("project", s.projectEnabled !== true),
                },
              ]
            : []),
          {
            id: "toggle-global",
            label: globalCfg.enabled ? "Turn off Leak Guard globally" : "Enable Leak Guard globally",
            icon: "shield" as const,
            tone: globalCfg.enabled ? toneToPillTone(resolvePresetTone(globalCfg)) : undefined,
            detail: globalCfg.enabled ? "On" : "Off",
            run: () => void setScopeEnabled("global", !globalCfg.enabled),
          },
          // shortcut: pill rows have no native separator; this dash row stands in
          {
            id: "separator",
            label: "─".repeat(20),
          },
          ...(currentProjectDir()
            ? [
                {
                  id: "project-settings",
                  label: "Project settings...",
                  icon: "folder" as const,
                  ...(projectWarningReason ? { detail: projectWarningReason } : {}),
                  run: () => openSettingsScope(currentProjectDir()!),
                },
                {
                  id: "settings",
                  label: "Global settings...",
                  icon: "settings-gear" as const,
                  ...(globalWarningReason ? { detail: globalWarningReason } : {}),
                  run: () => openSettingsScope("global"),
                },
              ]
            : [
                {
                  id: "settings",
                  label: "Leak Guard settings...",
                  icon: "settings-gear" as const,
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
      title: "Leak Guard: Toggle protection",
      description: "Turn Leak Guard runtime hooks on or off",
      run: toggleEnabled,
    });
  },
});
