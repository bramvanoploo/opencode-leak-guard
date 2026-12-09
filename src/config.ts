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

export type PresetId = "lockdown" | "balanced" | "audit-only";

export type WebSearchMode = "block" | "prompt" | "allow";
export type WebFetchMode = "redirect-guard" | "block" | "allow";
export type ReferencesMode = "block-remote" | "allowlist" | "allow";
export type IntegrationsMode = "block" | "allowlist" | "allow";
export type SkillsMode = "allow" | "allowlist" | "block";
export type PushMode = "block" | "redact" | "allow";
export type SecretScanMode = "block" | "redact" | "off";

export interface LeakGuardConfig {
  enabled: boolean;
  preset?: PresetId;
  showBubble: boolean;
  showHeaderButton: boolean;
  loadProjectConfig: boolean;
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

export interface PresetDefinition {
  id: PresetId;
  name: string;
  description: string;
  config: Omit<LeakGuardConfig, "showBubble" | "showHeaderButton" | "loadProjectConfig">;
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
    name: "Balanced (Recommended)",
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
      },
      skills: {
        mode: "allowlist",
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

export function getPresetById(id: string): PresetDefinition | undefined {
  return PRESETS.find((preset) => preset.id === id);
}

export function createDefaultConfig(): LeakGuardConfig {
  const base = PRESETS[0].config;
  return cloneConfig({
    ...base,
    showBubble: true,
    showHeaderButton: true,
    loadProjectConfig: true,
  });
}

export function cloneConfig(config: LeakGuardConfig): LeakGuardConfig {
  return {
    enabled: config.enabled,
    preset: config.preset,
    showBubble: config.showBubble,
    showHeaderButton: config.showHeaderButton,
    loadProjectConfig: config.loadProjectConfig,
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

export function applyPresetToConfig(current: LeakGuardConfig, presetId: string): LeakGuardConfig | null {
  const def = getPresetById(presetId);
  if (!def) return null;
  return {
    ...cloneConfig(current),
    ...def.config,
    showBubble: current.showBubble,
    showHeaderButton: current.showHeaderButton,
    loadProjectConfig: current.loadProjectConfig,
  };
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
  if (typeof raw.preset === "string" && getPresetById(raw.preset)) {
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

const WEBSEARCH_RANK: Record<WebSearchMode, number> = { allow: 0, prompt: 1, block: 2 };
const WEBFETCH_RANK: Record<WebFetchMode, number> = { allow: 0, "redirect-guard": 1, block: 2 };
const REFERENCES_RANK: Record<ReferencesMode, number> = { allow: 0, allowlist: 1, "block-remote": 2 };
const INTEGRATIONS_RANK: Record<IntegrationsMode, number> = { allow: 0, allowlist: 1, block: 2 };
const SKILLS_RANK: Record<SkillsMode, number> = { allow: 0, allowlist: 1, block: 2 };
const PUSH_RANK: Record<PushMode, number> = { allow: 0, redact: 1, block: 2 };
const SECRET_RANK: Record<SecretScanMode, number> = { off: 0, redact: 1, block: 2 };

function dedupe(items: readonly string[]): string[] {
  return [...new Set(items)];
}

function mergeStrictestMode<T extends string>(
  globalMode: T,
  projectMode: T,
  rank: Record<T, number>,
  keyName: string,
  warnings: string[],
): T {
  if (rank[projectMode] < rank[globalMode]) {
    warnings.push(`Project leak-guard.json cannot weaken global ${keyName}.`);
    return globalMode;
  }
  return projectMode;
}

/** Keys only the global config may set; project files carrying them are dropped at merge. */
const PROJECT_GLOBAL_ONLY_SECTION_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  webfetch: new Set(["allowedDomains"]),
  references: new Set(["allowedUrls"]),
  integrations: new Set(["allowedIds"]),
  skills: new Set(["allowedIds"]),
  llmGuard: new Set(["allowedBaseUrls", "allowedProviders"]),
};

/** Arrays merged as global+project unions; project saves keep only the entries the project adds. */
const PROJECT_UNION_ARRAY_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  websearch: new Set(["blockedTools"]),
  webfetch: new Set(["deniedDomains"]),
  agents: new Set(["disabledTools"]),
  llmGuard: new Set(["customPatterns"]),
};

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
 * Merges a project-level config onto the global config without allowing
 * a project repository to weaken global containment rules.
 */
export function mergeProjectConfigSafely(
  globalCfg: LeakGuardConfig,
  projectRaw: unknown,
  warnings: string[] = [],
): LeakGuardConfig {
  const merged = cloneConfig(globalCfg);
  if (!isRecord(projectRaw)) return merged;

  const project = normalizeConfig(projectRaw, globalCfg);

  // Allow-lists are global-only; the merge drops project values, so warn
  // instead of failing silently.
  for (const [section, blockedKeys] of Object.entries(PROJECT_GLOBAL_ONLY_SECTION_KEYS)) {
    const sectionRaw = (projectRaw as Record<string, unknown>)[section];
    for (const key of blockedKeys) {
      const value = isRecord(sectionRaw) ? sectionRaw[key] : undefined;
      if (Array.isArray(value) && value.length > 0) {
        warnings.push(
          `Project leak-guard.json cannot set ${section}.${key}; allow-lists are controlled by the global config only.`,
        );
      }
    }
  }

  if (globalCfg.enabled && project.enabled === false) {
    warnings.push("Project leak-guard.json cannot disable Leak Guard when enabled globally.");
  }

  merged.websearch.mode = mergeStrictestMode(
    globalCfg.websearch.mode,
    project.websearch.mode,
    WEBSEARCH_RANK,
    "websearch.mode",
    warnings,
  );
  merged.websearch.blockedTools = dedupe([
    ...globalCfg.websearch.blockedTools,
    ...project.websearch.blockedTools,
  ]);

  merged.webfetch.mode = mergeStrictestMode(
    globalCfg.webfetch.mode,
    project.webfetch.mode,
    WEBFETCH_RANK,
    "webfetch.mode",
    warnings,
  );
  if (globalCfg.webfetch.blockPrivateIps && !project.webfetch.blockPrivateIps) {
    warnings.push("Project leak-guard.json cannot disable webfetch.blockPrivateIps.");
  } else {
    merged.webfetch.blockPrivateIps = project.webfetch.blockPrivateIps;
  }
  merged.webfetch.deniedDomains = dedupe([
    ...globalCfg.webfetch.deniedDomains,
    ...project.webfetch.deniedDomains,
  ]);
  merged.webfetch.maxRedirects = Math.min(globalCfg.webfetch.maxRedirects, project.webfetch.maxRedirects);

  merged.references.mode = mergeStrictestMode(
    globalCfg.references.mode,
    project.references.mode,
    REFERENCES_RANK,
    "references.mode",
    warnings,
  );
  merged.integrations.mode = mergeStrictestMode(
    globalCfg.integrations.mode,
    project.integrations.mode,
    INTEGRATIONS_RANK,
    "integrations.mode",
    warnings,
  );
  merged.skills.mode = mergeStrictestMode(
    globalCfg.skills.mode,
    project.skills.mode,
    SKILLS_RANK,
    "skills.mode",
    warnings,
  );

  merged.agents.disabledTools = dedupe([
    ...globalCfg.agents.disabledTools,
    ...project.agents.disabledTools,
  ]);

  merged.push.mode = mergeStrictestMode(
    globalCfg.push.mode,
    project.push.mode,
    PUSH_RANK,
    "push.mode",
    warnings,
  );
  merged.llmGuard.secretScan = mergeStrictestMode(
    globalCfg.llmGuard.secretScan,
    project.llmGuard.secretScan,
    SECRET_RANK,
    "llmGuard.secretScan",
    warnings,
  );
  if (globalCfg.llmGuard.localOnly && !project.llmGuard.localOnly) {
    warnings.push("Project leak-guard.json cannot disable llmGuard.localOnly.");
  } else {
    merged.llmGuard.localOnly = project.llmGuard.localOnly;
  }
  merged.llmGuard.customPatterns = dedupe([
    ...globalCfg.llmGuard.customPatterns,
    ...project.llmGuard.customPatterns,
  ]);

  return merged;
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
 * Drops keys only the global config may set. Settings-UI drafts carry the
 * global values through unchanged; stripping them keeps the merge from warning
 * about values the project never actually changes.
 */
function withoutGlobalOnlyKeys(config: LeakGuardConfig): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const [section, value] of Object.entries(config)) {
    if (!isRecord(value)) continue; // top-level scalars are all global-only
    const blocked = PROJECT_GLOBAL_ONLY_SECTION_KEYS[section];
    const secOut: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      if (!blocked?.has(key)) secOut[key] = v;
    }
    if (Object.keys(secOut).length > 0) raw[section] = secOut;
  }
  return raw;
}

/**
 * Effective project overrides: the merged config's per-section deltas against
 * the global config. Union arrays contribute only the entries the project adds,
 * so saving the delta never bakes global entries into the project file.
 */
function effectiveProjectOverrides(
  globalNorm: LeakGuardConfig,
  merged: LeakGuardConfig,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const section of PROJECT_OVERRIDE_SECTIONS) {
    const mergedSec = merged[section] as unknown as Record<string, unknown>;
    const globSec = globalNorm[section] as unknown as Record<string, unknown>;
    const unionKeys = PROJECT_UNION_ARRAY_KEYS[section];
    const secOut: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(mergedSec)) {
      if (unionKeys?.has(key) && Array.isArray(val)) {
        const added = val.filter((x) => !(globSec[key] as unknown[]).includes(x));
        if (added.length > 0) secOut[key] = added;
      } else if (JSON.stringify(val) !== JSON.stringify(globSec[key])) {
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
    for (const [section, secOut] of Object.entries(effectiveProjectOverrides(globalNorm, merged))) {
      for (const key of Object.keys(secOut)) keys.push(`${section}.${key}`);
    }
    return keys;
  } catch {
    return [];
  }
}

export function saveProjectLeakGuardOverrides(
  filePath: string,
  nextConfig: LeakGuardConfig,
  globalConfig: LeakGuardConfig,
  warnings: string[] = [],
): boolean {
  const globalNorm = normalizeConfig(globalConfig);
  // Union arrays only ever grow: the safe merge re-adds any global entry a
  // project draft drops. Warn instead of silently discarding the removal.
  const globRec = globalNorm as unknown as Record<string, unknown>;
  const draftRec = nextConfig as unknown as Record<string, unknown>;
  for (const [section, unionKeys] of Object.entries(PROJECT_UNION_ARRAY_KEYS)) {
    const globSec = globRec[section] as unknown as Record<string, unknown>;
    const draftSec = draftRec[section] as unknown as Record<string, unknown>;
    for (const key of unionKeys) {
      const globArr = Array.isArray(globSec[key]) ? (globSec[key] as unknown[]) : [];
      const draftArr = Array.isArray(draftSec[key]) ? (draftSec[key] as unknown[]) : [];
      if (globArr.some((x) => !draftArr.includes(x))) {
        warnings.push(`Project config cannot remove global entries from ${section}.${key}.`);
      }
    }
  }
  // Clamp to what the safe merge will actually apply, so the file can only ever
  // contain values that take effect — a project can never store a weakening override.
  const next = mergeProjectConfigSafely(globalNorm, withoutGlobalOnlyKeys(nextConfig), warnings);
  const out = effectiveProjectOverrides(globalNorm, next);

  // No effective override: nothing to save. Skip the write (an empty file would
  // flip projectConfigExists on) and report the no-op honestly.
  if (Object.keys(out).length === 0) return false;

  const content = `${JSON.stringify(out, null, 2)}\n`;
  if (existsSync(filePath)) {
    try {
      if (readFileSync(filePath, "utf8") === content) return false;
    } catch {
      // unreadable; fall through and overwrite
    }
  }
  writePrivateFileAtomic(filePath, content);
  return true;
}

export function resetProjectLeakGuardOverrides(filePath: string): void {
  if (!existsSync(filePath)) return;
  writePrivateFileAtomic(filePath, "{}\n");
}
