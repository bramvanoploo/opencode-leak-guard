import { Rpc } from "@opencode/plugin/rpc";

import type { AuditLogEntry, AuditLogFilter } from "./audit-log.js";
import type {
  CompanionPluginId,
  CompanionPluginStatus,
  TriadPluginId,
} from "./companions.js";
import type { PluginUpdateInfo } from "./plugin-updates.js";
import type { LeakGuardConfig, PresetId } from "./config.js";
import type { ConfiguredInferenceServers } from "./inference-servers.js";
import type { McpSandboxStatus } from "./mcp-sandbox.js";
import type { OpenCodeAuditReport } from "./opencode-audit.js";

export interface AvailableIntegrationInfo {
  id: string;
  name: string;
  source?: string;
}

export interface AvailableMcpServerInfo {
  id: string;
  name: string;
  /** True when the server is a local (spawned) process; sandboxing applies only to these. */
  local?: boolean;
}

export interface LeakGuardToolInfo {
  id: string;
  description?: string;
}

export interface LeakGuardStatusPayload {
  enabled: boolean;
  configPath: string;
  projectConfigPath: string;
  projectConfigExists?: boolean;
  auditLogPath: string;
  configError?: string;
  warnings: string[];
  config: LeakGuardConfig;
  globalConfig?: LeakGuardConfig;
  projectOverrideKeys?: string[];
  projectEnabled?: boolean;
  configuredInferenceServers?: ConfiguredInferenceServers;
  availableIntegrations?: AvailableIntegrationInfo[];
  availableMcpServers?: AvailableMcpServerInfo[];
  mcpSandbox?: McpSandboxStatus;
  availableTools?: LeakGuardToolInfo[];
  audit: OpenCodeAuditReport;
  companions: Array<
    CompanionPluginStatus & {
      installedVersion?: string;
      latestVersion?: string;
      updateAvailable?: boolean;
    }
  >;
  selfUpdate?: PluginUpdateInfo;
}

export interface LeakGuardLogsPayload {
  ok: boolean;
  logPath: string;
  sizeBytes: number;
  blockedCount: number;
  redactedCount: number;
  allowedCount: number;
  entries: AuditLogEntry[];
}

export interface LeakGuardActionResult {
  ok: boolean;
  message: string;
  status: LeakGuardStatusPayload;
}

const CONFIG_SCHEMA = {
  type: "object",
  additionalProperties: true,
} as const;

const AUDIT_FINDING_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    severity: { type: "string", enum: ["high", "medium", "info"] },
    scope: { type: "string", enum: ["global", "project"] },
    key: { type: "string" },
    current: { type: "string" },
    recommended: { type: "string" },
    message: { type: "string" },
    autoFixable: { type: "boolean" },
  },
  required: ["id", "severity", "scope", "key", "current", "recommended", "message", "autoFixable"],
  additionalProperties: false,
} as const;

const AUDIT_REPORT_SCHEMA = {
  type: "object",
  properties: {
    globalConfigPath: { type: "string" },
    projectConfigPath: { type: "string" },
    globalExists: { type: "boolean" },
    projectExists: { type: "boolean" },
    findings: { type: "array", items: AUDIT_FINDING_SCHEMA },
    highCount: { type: "number" },
    mediumCount: { type: "number" },
    infoCount: { type: "number" },
  },
  required: [
    "globalConfigPath",
    "projectConfigPath",
    "globalExists",
    "projectExists",
    "findings",
    "highCount",
    "mediumCount",
    "infoCount",
  ],
  additionalProperties: false,
} as const;

const COMPANION_STATUS_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", enum: ["opencode-sandbox", "opencode-mcp-sandbox"] },
    packageName: { type: "string" },
    title: { type: "string" },
    summary: { type: "string" },
    recommendation: { type: "string" },
    repoUrl: { type: "string" },
    npmUrl: { type: "string" },
    installed: { type: "boolean" },
    active: { type: "boolean" },
    pendingRestart: { type: "boolean" },
    failedError: { type: "string" },
    installedVersion: { type: "string" },
    latestVersion: { type: "string" },
    updateAvailable: { type: "boolean" },
  },
  required: [
    "id",
    "packageName",
    "title",
    "summary",
    "recommendation",
    "repoUrl",
    "npmUrl",
    "installed",
    "active",
    "pendingRestart",
  ],
  additionalProperties: false,
} as const;

const PLUGIN_UPDATE_INFO_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", enum: ["opencode-sandbox", "opencode-mcp-sandbox", "opencode-leak-guard"] },
    packageName: { type: "string" },
    title: { type: "string" },
    installedVersion: { type: "string" },
    latestVersion: { type: "string" },
    updateAvailable: { type: "boolean" },
    checkedAt: { type: "number" },
  },
  required: ["id", "packageName", "title", "updateAvailable"],
  additionalProperties: false,
} as const;

const STATUS_PAYLOAD_SCHEMA = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    configPath: { type: "string" },
    projectConfigPath: { type: "string" },
    projectConfigExists: { type: "boolean" },
    auditLogPath: { type: "string" },
    configError: { type: "string" },
    warnings: { type: "array", items: { type: "string" } },
    config: CONFIG_SCHEMA,
    globalConfig: CONFIG_SCHEMA,
    projectOverrideKeys: { type: "array", items: { type: "string" } },
    projectEnabled: { type: "boolean" },
    audit: AUDIT_REPORT_SCHEMA,
    companions: { type: "array", items: COMPANION_STATUS_SCHEMA },
    availableTools: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          description: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    availableIntegrations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          source: { type: "string" },
        },
        required: ["id", "name"],
        additionalProperties: false,
      },
    },
    availableMcpServers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          local: { type: "boolean" },
        },
        required: ["id", "name"],
        additionalProperties: false,
      },
    },
    mcpSandbox: {
      type: "object",
      properties: {
        available: { type: "boolean" },
        warning: { type: "string" },
      },
      additionalProperties: false,
    },
    configuredInferenceServers: {
      type: "object",
      properties: {
        providerIds: { type: "array", items: { type: "string" } },
        baseUrls: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
    selfUpdate: PLUGIN_UPDATE_INFO_SCHEMA,
  },
  required: [
    "enabled",
    "configPath",
    "projectConfigPath",
    "auditLogPath",
    "warnings",
    "config",
    "audit",
    "companions",
  ],
  additionalProperties: false,
} as const;

const ACTION_RESULT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    message: { type: "string" },
    status: STATUS_PAYLOAD_SCHEMA,
  },
  required: ["ok", "message", "status"],
  additionalProperties: false,
} as const;

export const LeakGuardRpc = Rpc.define({
  id: "leak-guard",
  events: {},
  methods: {
    status: {
      input: { type: "object", additionalProperties: false },
      output: STATUS_PAYLOAD_SCHEMA,
    },
    setEnabled: {
      input: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    applyPreset: {
      input: {
        type: "object",
        properties: {
          preset: { type: "string" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["preset"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    saveCustomPreset: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          config: CONFIG_SCHEMA,
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    deleteCustomPreset: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          directories: { type: "array", items: { type: "string" } },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    updateConfig: {
      input: {
        type: "object",
        properties: {
          config: CONFIG_SCHEMA,
          scope: { type: "string", enum: ["global", "project"] },
          resetAll: { type: "boolean" },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    applyHardening: {
      input: { type: "object", additionalProperties: false },
      output: ACTION_RESULT_SCHEMA,
    },
    installCompanion: {
      input: {
        type: "object",
        properties: {
          id: { type: "string", enum: ["opencode-sandbox", "opencode-mcp-sandbox", "all"] },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    checkUpdates: {
      input: { type: "object", additionalProperties: false },
      output: STATUS_PAYLOAD_SCHEMA,
    },
    updatePlugin: {
      input: {
        type: "object",
        properties: {
          id: {
            type: "string",
            enum: ["opencode-sandbox", "opencode-mcp-sandbox", "opencode-leak-guard", "all"],
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    logs: {
      input: {
        type: "object",
        properties: {
          filter: { type: "string", enum: ["all", "blocked", "redacted", "allowed", "warning"] },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          logPath: { type: "string" },
          sizeBytes: { type: "number" },
          blockedCount: { type: "number" },
          redactedCount: { type: "number" },
          allowedCount: { type: "number" },
          entries: { type: "array", items: { type: "object", additionalProperties: true } },
        },
        required: ["ok", "logPath", "sizeBytes", "blockedCount", "redactedCount", "allowedCount", "entries"],
        additionalProperties: false,
      },
    },
    clearLogs: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, message: { type: "string" } },
        required: ["ok", "message"],
        additionalProperties: false,
      },
    },
    countProjectConfigs: {
      input: {
        type: "object",
        properties: {
          directories: { type: "array", items: { type: "string" } },
        },
        required: ["directories"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          count: { type: "number" },
        },
        required: ["count"],
        additionalProperties: false,
      },
    },
  },
});

export function formatRpcError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const rec = error as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message) return rec.message;
    if (rec.data && typeof rec.data === "object") {
      const dataMsg = (rec.data as Record<string, unknown>).message;
      if (typeof dataMsg === "string" && dataMsg) return dataMsg;
    }
    if (rec.error !== undefined) return formatRpcError(rec.error);
    try {
      return JSON.stringify(error);
    } catch {
      // Fall through to String(error)
    }
  }
  return String(error);
}

export function formatListInput(items: readonly string[]): string {
  return items.join(", ");
}

export function parseListInput(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface OutdatedPluginSummary {
  id: TriadPluginId;
  packageName: string;
  title: string;
  installedVersion?: string;
  latestVersion?: string;
}

export function getOutdatedPlugins(status: LeakGuardStatusPayload): OutdatedPluginSummary[] {
  return [
    ...(status.selfUpdate?.updateAvailable ? [status.selfUpdate] : []),
    ...(status.companions ?? []).filter((c) => c.updateAvailable),
  ];
}

export type {
  AuditLogEntry,
  AuditLogFilter,
  CompanionPluginId,
  CompanionPluginStatus,
  LeakGuardConfig,
  OpenCodeAuditReport,
  PluginUpdateInfo,
  PresetId,
  TriadPluginId,
};
