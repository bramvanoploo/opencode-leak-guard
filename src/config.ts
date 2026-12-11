import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type BuiltinPresetId = "lockdown" | "balanced" | "audit-only";
export type PresetId = BuiltinPresetId | (string & {});

export type WebSearchMode = "block" | "prompt" | "allow";
export type WebFetchMode = "redirect-guard" | "block" | "allow";
export type ReferencesMode = "block-remote" | "allowlist" | "allow";
export type IntegrationsMode = "block" | "allowlist" | "allow";
export type IntegrationConnectMethodType = "oauth" | "key" | "command" | "external" | "env";
export const INTEGRATION_CONNECT_METHODS: readonly IntegrationConnectMethodType[] = [
  "oauth",
  "key",
  "command",
  "external",
  "env",
] as const;
export type SkillsMode = "allow" | "allowlist" | "block";
export type PushMode = "block" | "redact" | "allow";
export type SecretScanMode = "block" | "redact" | "off";

export interface LeakGuardConfig {
  enabled: boolean;
  preset?: PresetId;
  showBubble: boolean;
  showHeaderButton: boolean;
  loadProjectConfig: boolean;
  customPresets?: CustomPresetDefinition[];
  websearch: {
    mode: WebSearchMode;
    blockedTools: string[];
  };
  webfetch: {
    mode: WebFetchMode;
    maxRedirects: number;
    allowedDomains: string[];
    deniedDomains: string[];
    blockPrivateIps: boolean;
  };
  references: {
    mode: ReferencesMode;
    allowedUrls: string[];
  };
  integrations: {
    mode: IntegrationsMode;
    allowedIds: string[];
    disabledIds: string[];
    connectDisabledIds: string[];
    disabledConnectMethods: IntegrationConnectMethodType[];
  };
  skills: {
    mode: SkillsMode;
    allowedIds: string[];
  };
  agents: {
    disabledTools: string[];
  };
  push: {
    mode: PushMode;
  };
  llmGuard: {
    secretScan: SecretScanMode;
    customPatterns: string[];
    localOnly: boolean;
    allowedProviders: string[];
    allowedBaseUrls: string[];
  };
}

export type PresetConfigBody = Omit<
  LeakGuardConfig,
  "showBubble" | "showHeaderButton" | "loadProjectConfig" | "customPresets"
>;

export interface PresetDefinition {
  id: PresetId;
  name: string;
  description: string;
  config: PresetConfigBody;
}

export interface CustomPresetDefinition {
  id: string;
  name: string;
  description?: string;
  config: PresetConfigBody;
}

export interface ConfigPaths {
  globalDir: string;
  globalConfigPath: string;
  projectConfigPath: string;
  auditLogPath: string;
  openCodeGlobalConfigPath: string;
  openCodeProjectConfigPath: string;
}

export const DEFAULT_BLOCKED_SEARCH_TOOLS = ["websearch", "codesearch"] as const;

export const LOCAL_SERVICE_INTEGRATIONS = [
  "ollama",
  "lmstudio",
  "llamacpp",
  "local",
  "vllm",
  "localai",
] as const;

export const PRESETS: readonly PresetDefinition[] = [
  {
    id: "balanced",
    name: "Balanced",
    description:
      "Blocks websearch, remote references, integrations, and push notifications; guards webfetch redirects; blocks secrets in LLM requests.",
    config: {
      enabled: true,
      preset: "balanced",
      websearch: {
        mode: "block",
        blockedTools: [...DEFAULT_BLOCKED_SEARCH_TOOLS],
      },
      webfetch: {
        mode: "redirect-guard",
        maxRedirects: 5,
        allowedDomains: [],
        deniedDomains: [],
        blockPrivateIps: true,
      },
      references: {
        mode: "block-remote",
        allowedUrls: [],
      },
      integrations: {
        mode: "block",
        allowedIds: [],
        disabledIds: [],
        connectDisabledIds: [],
        disabledConnectMethods: [],
      },
      skills: {
        mode: "allow",
        allowedIds: [],
      },
      agents: {
        disabledTools: [],
      },
      push: {
        mode: "block",
      },
      llmGuard: {
        secretScan: "block",
        customPatterns: [],
        localOnly: false,
        allowedProviders: [],
        allowedBaseUrls: [],
      },
    },
  },
  {
    id: "lockdown",
    name: "Maximum Lockdown",
    description:
      "Blocks websearch, webfetch, remote references, integrations, skills, and push; requires local/approved LLM endpoints and blocks secrets.",
    config: {
      enabled: true,
      preset: "lockdown",
      websearch: {
        mode: "block",
        blockedTools: [...DEFAULT_BLOCKED_SEARCH_TOOLS],
      },
      webfetch: {
        mode: "block",
        maxRedirects: 0,
        allowedDomains: [],
        deniedDomains: ["*"],
        blockPrivateIps: true,
      },
      references: {
        mode: "block-remote",
        allowedUrls: [],
      },
      integrations: {
        mode: "block",
        allowedIds: [],
        disabledIds: [],
        connectDisabledIds: [],
        disabledConnectMethods: [...INTEGRATION_CONNECT_METHODS],
      },
      skills: {
        mode: "block",
        allowedIds: [],
      },
      agents: {
        disabledTools: [...DEFAULT_BLOCKED_SEARCH_TOOLS, "webfetch"],
      },
      push: {
        mode: "block",
      },
      llmGuard: {
        secretScan: "block",
        customPatterns: [],
        localOnly: true,
        allowedProviders: ["ollama", "lmstudio", "llamacpp", "local"],
        allowedBaseUrls: ["http://localhost", "http://127.0.0.1", "http://[::1]"],
      },
    },
  },
  {
    id: "audit-only",
    name: "Audit Only",
    description:
      "Does not block tools or requests; keeps opencode.json auditing and activity logging active.",
    config: {
      enabled: true,
      preset: "audit-only",
      websearch: {
        mode: "allow",
        blockedTools: [],
      },
      webfetch: {
        mode: "allow",
        maxRedirects: 5,
        allowedDomains: [],
        deniedDomains: [],
        blockPrivateIps: false,
      },
      references: {
        mode: "allow",
        allowedUrls: [],
      },
      integrations: {
        mode: "allow",
        allowedIds: [],
        disabledIds: [],
        connectDisabledIds: [],
        disabledConnectMethods: [],
      },
      skills: {
        mode: "allow",
        allowedIds: [],
      },
      agents: {
        disabledTools: [],
      },
      push: {
        mode: "allow",
      },
      llmGuard: {
        secretScan: "off",
        customPatterns: [],
        localOnly: false,
        allowedProviders: [],
        allowedBaseUrls: [],
      },
    },
  },
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getPresetById(
  id: string,
  customPresets: readonly CustomPresetDefinition[] = [],
): PresetDefinition | CustomPresetDefinition | undefined {
  return (
    PRESETS.find((preset) => preset.id === id) ??
    customPresets.find((preset) => preset.id === id)
  );
}

export function findPresetByName(
  name: string,
  customPresets: readonly CustomPresetDefinition[] = [],
): PresetDefinition | CustomPresetDefinition | undefined {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return undefined;
  return (
    PRESETS.find(
      (preset) =>
        preset.name.trim().toLowerCase() === normalized ||
        preset.id.toLowerCase() === normalized,
    ) ??
    customPresets.find((preset) => preset.name.trim().toLowerCase() === normalized)
  );
}

export function makeCustomPresetId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `custom:${slug || "preset"}`;
}

export function toPresetConfigBody(config: LeakGuardConfig): PresetConfigBody {
  const cloned = cloneConfig(config);
  const { showBubble: _b, showHeaderButton: _h, loadProjectConfig: _l, customPresets: _c, ...body } = cloned;
  return body;
}

export function createDefaultConfig(): LeakGuardConfig {
  const base = PRESETS[0].config;
  return cloneConfig({
    ...base,
    showBubble: true,
    showHeaderButton: true,
    loadProjectConfig: true,
    customPresets: [],
  });
}

export function cloneConfig(config: LeakGuardConfig): LeakGuardConfig {
  return {
    enabled: config.enabled,
    preset: config.preset,
    showBubble: config.showBubble,
    showHeaderButton: config.showHeaderButton,
    loadProjectConfig: config.loadProjectConfig,
    ...(config.customPresets && config.customPresets.length > 0
      ? {
          customPresets: config.customPresets.map((p) => ({
            id: p.id,
            name: p.name,
            ...(p.description !== undefined ? { description: p.description } : {}),
            config: toPresetConfigBody({
              ...p.config,
              showBubble: config.showBubble,
              showHeaderButton: config.showHeaderButton,
              loadProjectConfig: config.loadProjectConfig,
            }),
          })),
        }
      : {}),
    websearch: {
      mode: config.websearch.mode,
      blockedTools: [...config.websearch.blockedTools],
    },
    webfetch: {
      mode: config.webfetch.mode,
      maxRedirects: config.webfetch.maxRedirects,
      allowedDomains: [...config.webfetch.allowedDomains],
      deniedDomains: [...config.webfetch.deniedDomains],
      blockPrivateIps: config.webfetch.blockPrivateIps,
    },
    references: {
      mode: config.references.mode,
      allowedUrls: [...config.references.allowedUrls],
    },
    integrations: {
      mode: config.integrations.mode,
      allowedIds: [...config.integrations.allowedIds],
      disabledIds: [...config.integrations.disabledIds],
      connectDisabledIds: [...config.integrations.connectDisabledIds],
      disabledConnectMethods: [...config.integrations.disabledConnectMethods],
    },
    skills: {
      mode: config.skills.mode,
      allowedIds: [...config.skills.allowedIds],
    },
    agents: {
      disabledTools: [...config.agents.disabledTools],
    },
    push: {
      mode: config.push.mode,
    },
    llmGuard: {
      secretScan: config.llmGuard.secretScan,
      customPatterns: [...config.llmGuard.customPatterns],
      localOnly: config.llmGuard.localOnly,
      allowedProviders: [...config.llmGuard.allowedProviders],
      allowedBaseUrls: [...config.llmGuard.allowedBaseUrls],
    },
  };
}

export function applyPresetToConfig(
  current: LeakGuardConfig,
  presetId: string,
  customPresets: readonly CustomPresetDefinition[] = current.customPresets ?? [],
): LeakGuardConfig | null {
  const def = getPresetById(presetId, customPresets);
  if (!def) return null;
  return {
    ...cloneConfig(current),
    ...def.config,
    preset: def.id,
    showBubble: current.showBubble,
    showHeaderButton: current.showHeaderButton,
    loadProjectConfig: current.loadProjectConfig,
    ...(current.customPresets ? { customPresets: cloneConfig(current).customPresets } : {}),
  };
}

function countOptionDeviations(value: unknown, baseline: unknown): number {
  if (isRecord(baseline)) {
    const nested = isRecord(value) ? value : {};
    let count = 0;
    for (const [key, baseValue] of Object.entries(baseline)) {
      count += countOptionDeviations(nested[key], baseValue);
    }
    return count;
  }
  if (Array.isArray(baseline)) {
    return Array.isArray(value) && JSON.stringify(value) === JSON.stringify(baseline) ? 0 : 1;
  }
  return value === baseline ? 0 : 1;
}

// How far this config's policy departs from its named preset, for the bubble's
// "N changed" readout. The `preset` and `enabled` keys never count — the enable
// toggle is not a preset deviation. Arrays count once.
export function countPresetDeviations(cfg: LeakGuardConfig): number {
  const preset = getPresetById(cfg.preset ?? "balanced", cfg.customPresets ?? []);
  if (!preset) return 0;
  const body = toPresetConfigBody(cfg) as Record<string, unknown>;
  const baseline = preset.config as Record<string, unknown>;
  let count = 0;
  for (const [key, baseValue] of Object.entries(baseline)) {
    if (key === "preset" || key === "enabled") continue;
    count += countOptionDeviations(body[key], baseValue);
  }
  return count;
}

export function getConfigPaths(cwd: string, env: NodeJS.ProcessEnv = process.env): ConfigPaths {
  const configRoot = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  const openCodeDir = join(configRoot, "opencode");
  const openCodeProjectJson = existsSync(join(cwd, "opencode.jsonc"))
    ? join(cwd, "opencode.jsonc")
    : join(cwd, "opencode.json");
  const openCodeGlobalJson = existsSync(join(openCodeDir, "opencode.jsonc"))
    ? join(openCodeDir, "opencode.jsonc")
    : join(openCodeDir, "opencode.json");

  return {
    globalDir: openCodeDir,
    globalConfigPath: join(openCodeDir, "leak-guard.json"),
    projectConfigPath: join(cwd, ".opencode", "leak-guard.json"),
    auditLogPath: join(openCodeDir, "leak-guard-audit.jsonl"),
    openCodeGlobalConfigPath: openCodeGlobalJson,
    openCodeProjectConfigPath: openCodeProjectJson,
  };
}

/**
 * Strips // line comments, /* block comments * /, and trailing commas from JSONC.
 */
export function stripJsonCommentsAndTrailingCommas(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  let lastCommaOutIdx = -1;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      } else if (ch === "\n") {
        out += ch;
      }
      continue;
    }

    if (inString) {
      lastCommaOutIdx = -1;
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      lastCommaOutIdx = -1;
      inString = true;
      out += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }

    if (ch === ",") {
      lastCommaOutIdx = out.length;
      out += ch;
      continue;
    }

    if ((ch === "}" || ch === "]") && lastCommaOutIdx !== -1) {
      out = out.slice(0, lastCommaOutIdx) + out.slice(lastCommaOutIdx + 1);
      lastCommaOutIdx = -1;
      out += ch;
      continue;
    }

    if (!/\s/.test(ch)) {
      lastCommaOutIdx = -1;
    }
    out += ch;
  }

  return out;
}

export function parseJsonc(raw: string): unknown {
  const cleaned = stripJsonCommentsAndTrailingCommas(raw).trim();
  if (!cleaned) return {};
  return JSON.parse(cleaned);
}

function asStringArray(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function normalizeConfig(raw: unknown, base: LeakGuardConfig = createDefaultConfig()): LeakGuardConfig {
  const next = cloneConfig(base);
  if (!isRecord(raw)) return next;

  if (typeof raw.enabled === "boolean") next.enabled = raw.enabled;
  if (typeof raw.showBubble === "boolean") next.showBubble = raw.showBubble;
  if (typeof raw.showHeaderButton === "boolean") next.showHeaderButton = raw.showHeaderButton;
  if (typeof raw.loadProjectConfig === "boolean") next.loadProjectConfig = raw.loadProjectConfig;

  if (Array.isArray(raw.customPresets)) {
    const seenNames = new Set<string>();
    const normalizedPresets: CustomPresetDefinition[] = [];
    for (const entry of raw.customPresets) {
      if (!isRecord(entry) || typeof entry.name !== "string") continue;
      const name = entry.name.trim();
      const key = name.toLowerCase();
      if (!name || seenNames.has(key)) continue;
      if (PRESETS.some((p) => p.name.trim().toLowerCase() === key || p.id.toLowerCase() === key)) {
        continue;
      }
      seenNames.add(key);
      const id =
        typeof entry.id === "string" && entry.id.trim()
          ? entry.id.trim()
          : makeCustomPresetId(name);
      const bodyConfig = normalizeConfig(isRecord(entry.config) ? entry.config : {}, {
        ...createDefaultConfig(),
        customPresets: [],
      });
      bodyConfig.preset = id;
      normalizedPresets.push({
        id,
        name,
        ...(typeof entry.description === "string" && entry.description.trim()
          ? { description: entry.description.trim() }
          : {}),
        config: toPresetConfigBody(bodyConfig),
      });
    }
    if (normalizedPresets.length > 0) {
      next.customPresets = normalizedPresets;
    } else {
      delete next.customPresets;
    }
  }

  if (typeof raw.preset === "string" && getPresetById(raw.preset, next.customPresets)) {
    next.preset = raw.preset as PresetId;
  }

  if (isRecord(raw.websearch)) {
    next.websearch.mode = asEnum(raw.websearch.mode, ["block", "prompt", "allow"], next.websearch.mode);
    next.websearch.blockedTools = asStringArray(raw.websearch.blockedTools, next.websearch.blockedTools);
  }

  if (isRecord(raw.webfetch)) {
    next.webfetch.mode = asEnum(
      raw.webfetch.mode,
      ["redirect-guard", "block", "allow"],
      next.webfetch.mode,
    );
    if (
      typeof raw.webfetch.maxRedirects === "number" &&
      Number.isInteger(raw.webfetch.maxRedirects) &&
      raw.webfetch.maxRedirects >= 0 &&
      raw.webfetch.maxRedirects <= 20
    ) {
      next.webfetch.maxRedirects = raw.webfetch.maxRedirects;
    }
    next.webfetch.allowedDomains = asStringArray(raw.webfetch.allowedDomains, next.webfetch.allowedDomains);
    next.webfetch.deniedDomains = asStringArray(raw.webfetch.deniedDomains, next.webfetch.deniedDomains);
    if (typeof raw.webfetch.blockPrivateIps === "boolean") {
      next.webfetch.blockPrivateIps = raw.webfetch.blockPrivateIps;
    }
  }

  if (isRecord(raw.references)) {
    next.references.mode = asEnum(
      raw.references.mode,
      ["block-remote", "allowlist", "allow"],
      next.references.mode,
    );
    next.references.allowedUrls = asStringArray(raw.references.allowedUrls, next.references.allowedUrls);
  }

  if (isRecord(raw.integrations)) {
    next.integrations.mode = asEnum(
      raw.integrations.mode,
      ["block", "allowlist", "allow"],
      next.integrations.mode,
    );
    next.integrations.allowedIds = asStringArray(raw.integrations.allowedIds, next.integrations.allowedIds);
    next.integrations.disabledIds = asStringArray(raw.integrations.disabledIds, next.integrations.disabledIds);
    next.integrations.connectDisabledIds = asStringArray(
      raw.integrations.connectDisabledIds,
      next.integrations.connectDisabledIds,
    );
    next.integrations.disabledConnectMethods = asStringArray(
      raw.integrations.disabledConnectMethods,
      next.integrations.disabledConnectMethods,
    ).filter((m): m is IntegrationConnectMethodType =>
      (INTEGRATION_CONNECT_METHODS as readonly string[]).includes(m),
    );
  }

  if (isRecord(raw.skills)) {
    next.skills.mode = asEnum(raw.skills.mode, ["allow", "allowlist", "block"], next.skills.mode);
    next.skills.allowedIds = asStringArray(raw.skills.allowedIds, next.skills.allowedIds);
  }

  if (isRecord(raw.agents)) {
    next.agents.disabledTools = asStringArray(raw.agents.disabledTools, next.agents.disabledTools);
  }

  if (isRecord(raw.push)) {
    next.push.mode = asEnum(raw.push.mode, ["block", "redact", "allow"], next.push.mode);
  }

  if (isRecord(raw.llmGuard)) {
    next.llmGuard.secretScan = asEnum(
      raw.llmGuard.secretScan,
      ["block", "redact", "off"],
      next.llmGuard.secretScan,
    );
    next.llmGuard.customPatterns = asStringArray(raw.llmGuard.customPatterns, next.llmGuard.customPatterns);
    if (typeof raw.llmGuard.localOnly === "boolean") {
      next.llmGuard.localOnly = raw.llmGuard.localOnly;
    }
    next.llmGuard.allowedProviders = asStringArray(
      raw.llmGuard.allowedProviders,
      next.llmGuard.allowedProviders,
    );
    next.llmGuard.allowedBaseUrls = asStringArray(
      raw.llmGuard.allowedBaseUrls,
      next.llmGuard.allowedBaseUrls,
    );
  }

  return next;
}

const PROJECT_OVERRIDE_SECTIONS = [
  "websearch",
  "webfetch",
  "references",
  "integrations",
  "skills",
  "agents",
  "push",
  "llmGuard",
] as const;

/**
 * Merges a project-level config onto the global config. Every option the
 * project sets wins; options it leaves unset fall back to the global value.
 */
export function mergeProjectConfigSafely(
  globalCfg: LeakGuardConfig,
  projectRaw: unknown,
  _warnings: string[] = [],
): LeakGuardConfig {
  return normalizeConfig(projectRaw, globalCfg);
}

export interface LoadedLeakGuardConfig {
  config: LeakGuardConfig;
  paths: ConfigPaths;
  warnings: string[];
  configError?: string;
}

function readJsoncFile(path: string): unknown {
  const raw = readFileSync(path, "utf8");
  return parseJsonc(raw);
}

export function loadLeakGuardConfig(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  pluginOptions?: unknown,
): LoadedLeakGuardConfig {
  const paths = getConfigPaths(cwd, env);
  const warnings: string[] = [];
  let config = createDefaultConfig();
  let configError: string | undefined;

  if (existsSync(paths.globalConfigPath)) {
    try {
      const parsed = readJsoncFile(paths.globalConfigPath);
      config = normalizeConfig(parsed, config);
    } catch (error) {
      configError = `Failed to parse ${paths.globalConfigPath}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  if (isRecord(pluginOptions)) {
    config = normalizeConfig(pluginOptions, config);
  }

  if (config.loadProjectConfig && existsSync(paths.projectConfigPath)) {
    try {
      const projectRaw = readJsoncFile(paths.projectConfigPath);
      config = mergeProjectConfigSafely(config, projectRaw, warnings);
    } catch (error) {
      warnings.push(
        `Failed to parse ${paths.projectConfigPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return { config, paths, warnings, configError };
}

export function writePrivateFileAtomic(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // ignore on platforms without chmod support
  }

  if (existsSync(filePath)) {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink at ${filePath}`);
    }
  }

  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
  writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
  try {
    renameSync(tmpPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}

export function saveLeakGuardConfig(filePath: string, config: LeakGuardConfig): void {
  const normalized = normalizeConfig(config);
  writePrivateFileAtomic(filePath, `${JSON.stringify(normalized, null, 2)}\n`);
}

export function loadGlobalOnlyLeakGuardConfig(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  pluginOptions?: unknown,
): LeakGuardConfig {
  const paths = getConfigPaths(cwd, env);
  let config = createDefaultConfig();
  if (existsSync(paths.globalConfigPath)) {
    try {
      const parsed = readJsoncFile(paths.globalConfigPath);
      config = normalizeConfig(parsed, config);
    } catch {
      // ignore; loadLeakGuardConfig reports configError
    }
  }
  if (isRecord(pluginOptions)) {
    config = normalizeConfig(pluginOptions, config);
  }
  return config;
}

/**
 * Effective project overrides: the merged config's per-section deltas against
 * the global config. Every differing key is recorded wholesale, so the saved
 * project file faithfully mirrors the project's choices.
 */
function effectiveProjectOverrides(
  globalNorm: LeakGuardConfig,
  merged: LeakGuardConfig,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const section of PROJECT_OVERRIDE_SECTIONS) {
    const mergedSec = merged[section] as unknown as Record<string, unknown>;
    const globSec = globalNorm[section] as unknown as Record<string, unknown>;
    const secOut: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(mergedSec)) {
      if (JSON.stringify(val) !== JSON.stringify(globSec[key])) {
        secOut[key] = val;
      }
    }
    if (Object.keys(secOut).length > 0) out[section] = secOut;
  }
  return out;
}

export function getLeakGuardProjectOverrideKeys(
  projectConfigPath: string,
  globalConfig: LeakGuardConfig,
): string[] {
  if (!existsSync(projectConfigPath)) return [];
  try {
    const raw = readJsoncFile(projectConfigPath);
    if (!isRecord(raw)) return [];
    const globalNorm = normalizeConfig(globalConfig);
    const merged = mergeProjectConfigSafely(globalNorm, raw);
    const keys: string[] = [];
    // enabled is a legitimate per-project choice but is deliberately not counted as an override.
    if (merged.preset !== globalNorm.preset) keys.push("preset");
    for (const [section, secOut] of Object.entries(effectiveProjectOverrides(globalNorm, merged))) {
      for (const key of Object.keys(secOut)) keys.push(`${section}.${key}`);
    }
    return keys;
  } catch {
    return [];
  }
}

// The project config's own enabled flag (undefined when the project has not set
// one — it then inherits the global choice). Project-scope toggles use this so
// they reflect the project's own choice instead of the merged/effective value.
export function getLeakGuardProjectEnabled(projectConfigPath: string): boolean | undefined {
  if (!existsSync(projectConfigPath)) return undefined;
  try {
    const raw = readJsoncFile(projectConfigPath);
    if (!isRecord(raw)) return undefined;
    return typeof raw.enabled === "boolean" ? raw.enabled : undefined;
  } catch {
    return undefined;
  }
}

export function saveProjectLeakGuardOverrides(
  filePath: string,
  nextConfig: LeakGuardConfig,
  globalConfig: LeakGuardConfig,
  warnings: string[] = [],
  forceEnabled = false,
): boolean {
  const globalNorm = normalizeConfig(globalConfig);
  // Full override: the project's config wins outright. Record every key that
  // differs from the global config — there is nothing to clamp or warn about.
  const out: Record<string, unknown> = effectiveProjectOverrides(globalNorm, nextConfig);

  // The master enabled flag and the active preset are top-level per-project
  // choices: record them whenever they differ from the global ones. An explicit
  // per-project toggle (forceEnabled) records its choice even when it matches
  // global, so enabling the project while global is on is a real, persistent one.
  if (forceEnabled || nextConfig.enabled !== globalNorm.enabled) out.enabled = nextConfig.enabled;
  if (nextConfig.preset !== globalNorm.preset) out.preset = nextConfig.preset;

  const content = `${JSON.stringify(out, null, 2)}\n`;
  if (existsSync(filePath)) {
    // An existing file is rewritten whenever the content changed — clearing a
    // stale enabled key (turning a project back on) must not skip the write.
    try {
      if (readFileSync(filePath, "utf8") === content) return false;
    } catch {
      // unreadable; fall through and overwrite
    }
  } else if (Object.keys(out).length === 0) {
    // No overrides and no file yet: skip the write (an empty file would flip
    // projectConfigExists on) and report the no-op honestly.
    return false;
  }
  writePrivateFileAtomic(filePath, content);
  return true;
}

export function resetProjectLeakGuardOverrides(filePath: string): void {
  if (!existsSync(filePath)) return;
  writePrivateFileAtomic(filePath, "{}\n");
}
