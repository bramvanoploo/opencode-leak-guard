import { createLeakGuardPlugin } from "./plugin.js";

export { createLeakGuardPlugin } from "./plugin.js";
export type { LeakGuardPluginDeps } from "./plugin.js";
export {
  cloneConfig,
  createDefaultConfig,
  getConfigPaths,
  getPresetById,
  loadLeakGuardConfig,
  mergeProjectConfigSafely,
  normalizeConfig,
  parseJsonc,
  PRESETS,
  saveLeakGuardConfig,
  writePrivateFileAtomic,
} from "./config.js";
export type {
  ConfigPaths,
  IntegrationsMode,
  LeakGuardConfig,
  LoadedLeakGuardConfig,
  PresetDefinition,
  PresetId,
  PushMode,
  ReferencesMode,
  SecretScanMode,
  SkillsMode,
  WebFetchMode,
  WebSearchMode,
} from "./config.js";
export {
  applyHardenedOpenCodeConfig,
  auditOpenCodeConfigs,
  buildHardenedOpenCodeConfig,
  RECOMMENDED_DENY_POLICIES,
} from "./opencode-audit.js";
export type {
  AuditSeverity,
  OpenCodeAuditFinding,
  OpenCodeAuditReport,
  PolicyEntry,
} from "./opencode-audit.js";
export { redactSecrets, scanTextForSecrets } from "./secrets.js";
export type { SecretMatch } from "./secrets.js";
export {
  guardedFetch,
  isPrivateOrLoopbackHost,
  matchesDomainPattern,
  validateUrlTarget,
} from "./webfetch-guard.js";
export type { UrlValidationResult, WebFetchPolicy } from "./webfetch-guard.js";
export {
  appendAuditLog,
  clearAuditLogs,
  formatAuditLogEntry,
  readAuditLogs,
} from "./audit-log.js";
export type {
  AuditCategory,
  AuditLogEntry,
  AuditLogFilter,
  AuditOutcome,
} from "./audit-log.js";

export default createLeakGuardPlugin();
