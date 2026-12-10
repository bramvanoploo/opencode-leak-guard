import { existsSync, readFileSync } from "node:fs";

import { matchesCompanionSpec, TRIAD_PLUGINS } from "./companions.js";
import { isRecord, parseJsonc, writePrivateFileAtomic } from "./config.js";

export type AuditSeverity = "high" | "medium" | "info";

export interface OpenCodeAuditFinding {
  id: string;
  severity: AuditSeverity;
  scope: "global" | "project";
  key: string;
  current: string;
  recommended: string;
  message: string;
  autoFixable: boolean;
}

export interface OpenCodeAuditReport {
  globalConfigPath: string;
  projectConfigPath: string;
  globalExists: boolean;
  projectExists: boolean;
  findings: OpenCodeAuditFinding[];
  highCount: number;
  mediumCount: number;
  infoCount: number;
}

export interface PolicyEntry {
  action: string;
  resource: string;
  effect: "allow" | "deny";
}

export const RECOMMENDED_DENY_POLICIES: readonly PolicyEntry[] = [
  { action: "websearch.use", resource: "*", effect: "deny" },
];

function readConfigObject(path: string): { exists: boolean; data: Record<string, unknown>; error?: string } {
  if (!existsSync(path)) {
    return { exists: false, data: {} };
  }
  try {
    const parsed = parseJsonc(readFileSync(path, "utf8"));
    return { exists: true, data: isRecord(parsed) ? parsed : {} };
  } catch (error) {
    return {
      exists: true,
      data: {},
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function hasDenyPolicy(policies: unknown, action: string, resource = "*"): boolean {
  if (!Array.isArray(policies)) return false;
  return policies.some(
    (entry) =>
      isRecord(entry) &&
      entry.action === action &&
      (entry.resource === resource || entry.resource === "*") &&
      entry.effect === "deny",
  );
}

function auditExternalBinaryMap(
  findings: OpenCodeAuditFinding[],
  scope: "global" | "project",
  raw: unknown,
  opts: {
    key: "lsp" | "formatter";
    label: string;
    recommended: string;
    skipDisabled?: boolean;
  },
): void {
  if (!isRecord(raw)) return;
  const names = Object.entries(raw)
    .filter(([, entry]) => !(opts.skipDisabled && isRecord(entry) && entry.disabled === true))
    .map(([name]) => name);
  if (names.length === 0) return;
  const list = names.join(", ");
  findings.push({
    id: `${scope}:${opts.key}`,
    severity: "info",
    scope,
    key: opts.key,
    current: list,
    recommended: opts.recommended,
    message: `Custom ${opts.label} (${list}) are spawned directly by OpenCode outside srt sandboxing.`,
    autoFixable: false,
  });
}

function auditSingleConfig(
  data: Record<string, unknown>,
  scope: "global" | "project",
  findings: OpenCodeAuditFinding[],
): void {
  if (scope === "global" || "websearch" in data) {
    if (data.websearch !== false) {
      findings.push({
        id: `${scope}:websearch`,
        severity: "high",
        scope,
        key: "websearch",
        current: data.websearch === undefined ? "(unset / enabled)" : JSON.stringify(data.websearch),
        recommended: "false",
        message: "Web search is enabled; agent queries can leak code snippets or secrets.",
        autoFixable: true,
      });
    }
  }

  if (scope === "global" || "share" in data) {
    if (data.share !== "disabled") {
      findings.push({
        id: `${scope}:share`,
        severity: "high",
        scope,
        key: "share",
        current: data.share === undefined ? "(unset / manual)" : JSON.stringify(data.share),
        recommended: '"disabled"',
        message: "Session sharing is not disabled; transcripts can be uploaded to a share server.",
        autoFixable: true,
      });
    }
  }

  if (scope === "global" || "update" in data) {
    if (data.update !== "disable") {
      findings.push({
        id: `${scope}:update`,
        severity: "medium",
        scope,
        key: "update",
        current: data.update === undefined ? "(unset / auto)" : JSON.stringify(data.update),
        recommended: '"disable"',
        message: "Automatic update checks make background network requests.",
        autoFixable: true,
      });
    }
  }

  if (scope === "global" || "automations" in data) {
    if (data.automations !== false) {
      findings.push({
        id: `${scope}:automations`,
        severity: "medium",
        scope,
        key: "automations",
        current: data.automations === undefined ? "(unset / enabled)" : JSON.stringify(data.automations),
        recommended: "false",
        message: "Background automations are not explicitly disabled.",
        autoFixable: true,
      });
    }
  }

  if (scope === "global") {
    for (const req of RECOMMENDED_DENY_POLICIES) {
      if (!hasDenyPolicy(data.policies, req.action, req.resource)) {
        findings.push({
          id: `global:policy:${req.action}`,
          severity: req.action === "websearch.use" ? "high" : "medium",
          scope: "global",
          key: `policies (${req.action})`,
          current: "(missing deny rule)",
          recommended: `deny ${req.action}:${req.resource}`,
          message: `OpenCode policy does not deny "${req.action}".`,
          autoFixable: true,
        });
      }
    }
  }

  if (isRecord(data.mcp) && isRecord(data.mcp.servers)) {
    for (const [name, server] of Object.entries(data.mcp.servers)) {
      if (isRecord(server) && server.type === "remote") {
        findings.push({
          id: `${scope}:mcp:${name}`,
          severity: "info",
          scope,
          key: `mcp.servers.${name}`,
          current: "type: remote",
          recommended: "Guard in opencode-mcp-sandbox",
          message: `Remote MCP server "${name}" sends tool arguments over the network (handled by opencode-mcp-sandbox).`,
          autoFixable: false,
        });
      }
    }
  }

  if (isRecord(data.references) && Object.keys(data.references).length > 0) {
    findings.push({
      id: `${scope}:references`,
      severity: "info",
      scope,
      key: "references",
      current: `${Object.keys(data.references).length} configured`,
      recommended: "Filtered by Leak Guard references.mode",
      message: "External references configured; Leak Guard will block remote Git references per policy.",
      autoFixable: false,
    });
  }

  auditExternalBinaryMap(findings, scope, data.lsp, {
    key: "lsp",
    label: "LSP server(s)",
    recommended: "Audit LSP binaries (spawned outside srt)",
    skipDisabled: true,
  });

  auditExternalBinaryMap(findings, scope, data.formatter, {
    key: "formatter",
    label: "formatter(s)",
    recommended: "Audit formatter commands (spawned outside srt)",
  });

  if (isRecord(data.enterprise) && typeof data.enterprise.url === "string" && data.enterprise.url.trim()) {
    findings.push({
      id: `${scope}:enterprise`,
      severity: "info",
      scope,
      key: "enterprise.url",
      current: data.enterprise.url.trim(),
      recommended: "Verify trusted enterprise endpoint",
      message: `Custom enterprise URL configured (${data.enterprise.url.trim()}).`,
      autoFixable: false,
    });
  }

  const pluginList = [
    ...(Array.isArray(data.plugins) ? data.plugins : []),
    ...(Array.isArray(data.plugin) ? data.plugin : []),
  ];
  const unvettedPlugins: string[] = [];
  for (const entry of pluginList) {
    const spec =
      typeof entry === "string"
        ? entry.trim()
        : isRecord(entry) && typeof entry.package === "string"
          ? entry.package.trim()
          : "";
    if (!spec) continue;
    if (!TRIAD_PLUGINS.some((def) => matchesCompanionSpec(spec, def))) {
      unvettedPlugins.push(spec);
    }
  }
  if (unvettedPlugins.length > 0) {
    findings.push({
      id: `${scope}:plugins`,
      severity: "medium",
      scope,
      key: "plugins",
      current: unvettedPlugins.join(", "),
      recommended: "Restrict via plugin.use policy or remove unvetted plugins",
      message: `Third-party plugin(s) (${unvettedPlugins.join(", ")}) share OpenCode's JS runtime and can bypass tool/session hooks.`,
      autoFixable: false,
    });
  }
}

export function auditOpenCodeConfigs(
  globalConfigPath: string,
  projectConfigPath: string,
): OpenCodeAuditReport {
  const globalLoaded = readConfigObject(globalConfigPath);
  const projectLoaded =
    projectConfigPath !== globalConfigPath
      ? readConfigObject(projectConfigPath)
      : { exists: false, data: {} as Record<string, unknown> };

  const findings: OpenCodeAuditFinding[] = [];

  if (globalLoaded.error) {
    findings.push({
      id: "global:parse-error",
      severity: "high",
      scope: "global",
      key: globalConfigPath,
      current: "parse error",
      recommended: "valid JSON/JSONC",
      message: `Could not parse global config: ${globalLoaded.error}`,
      autoFixable: false,
    });
  } else {
    auditSingleConfig(globalLoaded.data, "global", findings);
  }

  if (projectLoaded.error) {
    findings.push({
      id: "project:parse-error",
      severity: "medium",
      scope: "project",
      key: projectConfigPath,
      current: "parse error",
      recommended: "valid JSON/JSONC",
      message: `Could not parse project config: ${projectLoaded.error}`,
      autoFixable: false,
    });
  } else if (projectLoaded.exists) {
    auditSingleConfig(projectLoaded.data, "project", findings);
  }

  return {
    globalConfigPath,
    projectConfigPath,
    globalExists: globalLoaded.exists,
    projectExists: projectLoaded.exists,
    findings,
    highCount: findings.filter((f) => f.severity === "high").length,
    mediumCount: findings.filter((f) => f.severity === "medium").length,
    infoCount: findings.filter((f) => f.severity === "info").length,
  };
}

export function buildHardenedOpenCodeConfig(current: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  next.websearch = false;
  next.share = "disabled";
  next.update = "disable";
  next.automations = false;

  const existingPolicies = Array.isArray(current.policies) ? [...current.policies] : [];
  const missingPolicies = RECOMMENDED_DENY_POLICIES.filter(
    (rule) => !hasDenyPolicy(existingPolicies, rule.action, rule.resource),
  ).map((rule) => ({ ...rule }));
  next.policies = [...missingPolicies, ...existingPolicies];

  return next;
}

function hardenSingleOpenCodeFile(configPath: string): boolean {
  const loaded = readConfigObject(configPath);
  if (loaded.error) {
    throw new Error(`Cannot harden ${configPath}: ${loaded.error}`);
  }
  const hardened = buildHardenedOpenCodeConfig(loaded.data);
  const before = JSON.stringify(loaded.data, null, 2);
  const after = JSON.stringify(hardened, null, 2);
  if (before === after && loaded.exists) {
    return false;
  }
  // The JSONC→JSON rewrite destroys comments; keep the raw original bytes first.
  const backupPath = `${configPath}.bak`;
  if (loaded.exists && !existsSync(backupPath)) {
    writePrivateFileAtomic(backupPath, readFileSync(configPath, "utf8"));
  }
  writePrivateFileAtomic(configPath, `${after}\n`);
  return true;
}

export function applyHardenedOpenCodeConfig(
  globalConfigPath: string,
  projectConfigPath?: string,
): {
  changed: boolean;
  path: string;
  projectChanged?: boolean;
  projectPath?: string;
} {
  const changed = hardenSingleOpenCodeFile(globalConfigPath);
  if (projectConfigPath && projectConfigPath !== globalConfigPath) {
    const projectLoaded = readConfigObject(projectConfigPath);
    if (projectLoaded.exists) {
      const projectChanged = hardenSingleOpenCodeFile(projectConfigPath);
      return {
        changed: changed || projectChanged,
        path: globalConfigPath,
        projectChanged,
        projectPath: projectConfigPath,
      };
    }
  }
  return { changed, path: globalConfigPath };
}

// Restores the raw `.bak` original only when the file still matches exactly the
// hardened output we wrote, so manual edits made after hardening are never clobbered.
// The `.bak` is kept as the "was hardened" marker so re-apply can find it again.
function revertHardenedOpenCodeFile(configPath: string): boolean {
  const backupPath = `${configPath}.bak`;
  if (!existsSync(configPath) || !existsSync(backupPath)) {
    return false;
  }
  const backup = readConfigObject(backupPath);
  if (backup.error) {
    return false;
  }
  const expectedHardened = `${JSON.stringify(buildHardenedOpenCodeConfig(backup.data), null, 2)}\n`;
  if (readFileSync(configPath, "utf8") !== expectedHardened) {
    return false;
  }
  writePrivateFileAtomic(configPath, readFileSync(backupPath, "utf8"));
  return true;
}

// Re-applies hardening to the file as it is now, so edits made while Leak Guard was
// off are preserved and still hardened instead of silently losing protection.
// Only a file that no longer parses falls back to restoring the `.bak` original.
function reapplyHardenedOpenCodeFile(configPath: string): boolean {
  const backupPath = `${configPath}.bak`;
  if (!existsSync(configPath) || !existsSync(backupPath)) {
    return false;
  }
  try {
    if (readConfigObject(configPath).error) {
      if (readConfigObject(backupPath).error) {
        return false;
      }
      writePrivateFileAtomic(configPath, readFileSync(backupPath, "utf8"));
    }
    return hardenSingleOpenCodeFile(configPath);
  } catch {
    return false;
  }
}

export function revertHardenedOpenCodeConfig(
  globalConfigPath: string,
  projectConfigPath?: string,
): {
  reverted: boolean;
  path: string;
  projectReverted?: boolean;
  projectPath?: string;
} {
  const reverted = revertHardenedOpenCodeFile(globalConfigPath);
  if (projectConfigPath && projectConfigPath !== globalConfigPath && existsSync(projectConfigPath)) {
    const projectReverted = revertHardenedOpenCodeFile(projectConfigPath);
    return {
      reverted: reverted || projectReverted,
      path: globalConfigPath,
      projectReverted,
      projectPath: projectConfigPath,
    };
  }
  return { reverted, path: globalConfigPath };
}

export function reapplyHardenedOpenCodeConfig(
  globalConfigPath: string,
  projectConfigPath?: string,
): {
  reapplied: boolean;
  path: string;
  projectReapplied?: boolean;
  projectPath?: string;
} {
  const reapplied = reapplyHardenedOpenCodeFile(globalConfigPath);
  if (projectConfigPath && projectConfigPath !== globalConfigPath && existsSync(projectConfigPath)) {
    const projectReapplied = reapplyHardenedOpenCodeFile(projectConfigPath);
    return {
      reapplied: reapplied || projectReapplied,
      path: globalConfigPath,
      projectReapplied,
      projectPath: projectConfigPath,
    };
  }
  return { reapplied, path: globalConfigPath };
}
