import { existsSync, readFileSync, statSync, unlinkSync, watch, type FSWatcher } from "node:fs";
import { dirname, join } from "node:path";

import { Plugin } from "@opencode/plugin";
import type { Context as PluginContext } from "@opencode/plugin/promise/plugin";

import { clearAuditLogs, readAuditLogs, type AuditLogFilter } from "./audit-log.js";
import {
  detectCompanionPlugins,
  installCompanionPlugins,
  type CompanionPluginId,
  type LoadedPluginInfo,
  type TriadPluginId,
} from "./companions.js";
import { createPluginUpdateTracker, UPDATE_CHECK_INTERVAL_MS } from "./plugin-updates.js";
import {
  applyPresetToConfig,
  cloneConfig,
  customPresetFileName,
  findCustomPresetFile,
  findPresetByName,
  getConfigPaths,
  getLeakGuardProjectEnabled,
  getLeakGuardProjectOverrideKeys,
  getPresetById,
  isRecord,
  type CustomPresetDefinition,
  type LeakGuardConfig,
  listCustomPresetFiles,
  loadCustomPresetFiles,
  loadGlobalOnlyLeakGuardConfig,
  loadLeakGuardConfig,
  loadProjectVisibleCustomPresets,
  makeCustomPresetId,
  mergeProjectConfigSafely,
  migrateInlineCustomPresets,
  normalizeConfig,
  parseJsonc,
  resetProjectLeakGuardOverrides,
  saveLeakGuardConfig,
  saveProjectLeakGuardOverrides,
  toPresetConfigBody,
  writePrivateFileAtomic,
} from "./config.js";
import {
  areConfiguredInferenceServersEqual,
  loadConfiguredInferenceServers,
  type ConfiguredInferenceServers,
} from "./inference-servers.js";
import { registerLeakGuardHooks } from "./hooks.js";
import * as mcpSandbox from "./mcp-sandbox.js";
import {
  applyHardenedOpenCodeConfig,
  auditOpenCodeConfigs,
  reapplyHardenedOpenCodeConfig,
  revertHardenedOpenCodeConfig,
} from "./opencode-audit.js";
import {
  LeakGuardRpc,
  type AvailableIntegrationInfo,
  type AvailableMcpServerInfo,
  type LeakGuardStatusPayload,
  type LeakGuardToolInfo,
} from "./rpc.js";

export interface LeakGuardPluginDeps {
  env?: NodeJS.ProcessEnv;
  installPlugin?: (packageName: string) => Promise<void>;
  updatePlugin?: (packageName: string) => Promise<void>;
  fetchLatestVersion?: (packageName: string) => Promise<string | undefined>;
}

export function createLeakGuardPlugin(deps: LeakGuardPluginDeps = {}) {
  const env = deps.env ?? process.env;

  return Plugin.define({
    id: "opencode-leak-guard",
    async setup(ctx: PluginContext) {
      const defaultCwd = ctx.location.directory || process.cwd();
      let loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
      // One-time migration: legacy inline customPresets move into their own
      // <slug>.leak-guard.json files so every preset has a single file.
      if (
        migrateInlineCustomPresets(loaded.paths.globalConfigPath, loaded.paths.globalDir) ||
        migrateInlineCustomPresets(loaded.paths.projectConfigPath, dirname(loaded.paths.projectConfigPath))
      ) {
        loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
      }
      let currentConfig = loaded.config;
      let configuredInferenceServers: ConfiguredInferenceServers = loadConfiguredInferenceServers(
        loaded.paths.openCodeGlobalConfigPath,
        loaded.paths.openCodeProjectConfigPath,
      );
      let stateQueue: Promise<void> = Promise.resolve();
      let disposed = false;
      let seenIntegrations: AvailableIntegrationInfo[] = [];
      let seenMcps: AvailableMcpServerInfo[] = [];

      const getAvailableIntegrations = async (): Promise<AvailableIntegrationInfo[]> => {
        const byId = new Map<string, AvailableIntegrationInfo>();
        for (const item of seenIntegrations) {
          byId.set(item.id, { ...item });
        }
        try {
          const listed = await ctx.integration?.list?.();
          if (Array.isArray(listed?.data)) {
            for (const entry of listed.data) {
              if (!entry || typeof entry.id !== "string") continue;
              const existing = byId.get(entry.id);
              const name =
                typeof entry.name === "string" && entry.name.trim()
                  ? entry.name
                  : existing?.name || entry.id;
              const source =
                isRecord(entry.metadata) && typeof entry.metadata.source === "string"
                  ? entry.metadata.source
                  : existing?.source;
              byId.set(entry.id, {
                id: entry.id,
                name,
                ...(source ? { source } : {}),
              });
            }
          }
        } catch {
          // Ignore integration.list errors in minimal/mocked contexts.
        }
        return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
      };

      // Enumerates MCP servers for the GUI's toggle list. Union the configured
      // disabled IDs back in: the transform removes disabled servers, but they must
      // stay visible so the user can toggle them again.
      const getAvailableMcps = async (
        config: LeakGuardConfig,
      ): Promise<AvailableMcpServerInfo[]> => {
        const byName = new Map<string, AvailableMcpServerInfo>();
        for (const item of seenMcps) {
          byName.set(item.id, { ...item });
        }
        for (const id of config.mcp.disabledIds) {
          if (!byName.has(id)) byName.set(id, { id, name: id });
        }
        try {
          const listed = await ctx.mcp?.list?.();
          if (Array.isArray(listed?.data)) {
            for (const entry of listed.data) {
              if (!entry || typeof entry.name !== "string") continue;
              const existing = byName.get(entry.name);
              const title = typeof entry.title === "string" && entry.title.trim() ? entry.title : "";
              byName.set(entry.name, {
                id: entry.name,
                name: title || existing?.name || entry.name,
                ...(existing?.local !== undefined ? { local: existing.local } : {}),
              });
            }
          }
        } catch {
          // Ignore mcp.list errors in minimal/mocked contexts.
        }
        return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
      };

      // Enumerates the agent's registered tools for the GUI's toggle lists. The
      // registry transform removes blocked/disabled tools, so union the configured
      // lists back in: they must stay visible so the user can toggle them again.
      const collectAvailableTools = async (config: LeakGuardConfig): Promise<LeakGuardToolInfo[]> => {
        const ids = new Set<string>([...config.websearch.blockedTools, ...config.agents.disabledTools]);
        const descriptions = new Map<string, string>();
        try {
          // Bound the registry enumeration so a slow or hanging tool.list() can never
          // stall buildStatus (which would leave the GUI without status): on timeout,
          // fall back to the configured tools only.
          const listed = await Promise.race([
            ctx.tool.list(),
            new Promise<null>((resolve) => {
              const timer = setTimeout(() => resolve(null), 2000);
              timer.unref?.();
            }),
          ]);
          if (listed) {
            for (const tool of listed) {
              ids.add(tool.id);
              const firstLine = (tool.description ?? "").split("\n")[0].trim();
              if (firstLine) descriptions.set(tool.id, firstLine.slice(0, 140));
            }
          }
        } catch {
          // Ignore tool.list errors in minimal/mocked contexts; offer configured tools only.
        }
        return Array.from(ids)
          .sort()
          .map((id) => (descriptions.has(id) ? { id, description: descriptions.get(id)! } : { id }));
      };

      const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
        const result = stateQueue.then(fn);
        stateQueue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      };

      const getLoadedPlugins = async (): Promise<ReadonlyArray<LoadedPluginInfo>> => {
        try {
          const listed = await ctx.plugin?.list?.();
          return Array.isArray(listed?.data) ? listed.data : [];
        } catch {
          return [];
        }
      };

      const updateTracker = createPluginUpdateTracker("opencode-leak-guard", {
        env,
        fetchLatestVersion: deps.fetchLatestVersion,
        updatePlugin: deps.updatePlugin,
      });

      const buildStatus = async (): Promise<LeakGuardStatusPayload> => {
        const loadedPlugins = await getLoadedPlugins();
        const audit = auditOpenCodeConfigs(
          loaded.paths.openCodeGlobalConfigPath,
          loaded.paths.openCodeProjectConfigPath,
        );
        const rawCompanions = detectCompanionPlugins(
          loadedPlugins,
          loaded.paths.openCodeGlobalConfigPath,
          loaded.paths.openCodeProjectConfigPath,
        );
        const companions = updateTracker.enrichCompanions(rawCompanions, loadedPlugins);
        const selfUpdate = updateTracker.getSelfStatus(loadedPlugins);
        const globalConfig = loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options);
        const projectOverrideKeys = globalConfig.loadProjectConfig
          ? getLeakGuardProjectOverrideKeys(loaded.paths.projectConfigPath, globalConfig)
          : [];
        const projectEnabled = globalConfig.loadProjectConfig
          ? getLeakGuardProjectEnabled(loaded.paths.projectConfigPath)
          : undefined;
        const availableIntegrations = await getAvailableIntegrations();
        const availableTools = await collectAvailableTools(currentConfig);
        return {
          enabled: currentConfig.enabled,
          configPath: loaded.paths.globalConfigPath,
          projectConfigPath: loaded.paths.projectConfigPath,
          projectConfigExists: existsSync(loaded.paths.projectConfigPath),
          auditLogPath: loaded.paths.auditLogPath,
          ...(loaded.configError !== undefined ? { configError: loaded.configError } : {}),
          warnings: loaded.warnings,
          config: cloneConfig(currentConfig),
          globalConfig: cloneConfig(globalConfig),
          projectOverrideKeys,
          ...(projectEnabled !== undefined ? { projectEnabled } : {}),
          configuredInferenceServers: {
            providerIds: [...configuredInferenceServers.providerIds],
            baseUrls: [...configuredInferenceServers.baseUrls],
          },
          availableIntegrations,
          availableMcpServers: await getAvailableMcps(currentConfig),
          mcpSandbox: mcpSandbox.getStatus(),
          availableTools,
          audit,
          companions,
          selfUpdate,
        };
      };

      // Silent periodic update check (never emits notifications).
      const runSilentUpdateCheck = () => {
        void getLoadedPlugins()
          .then((plugins) => updateTracker.checkAll(plugins))
          .catch(() => {});
      };
      runSilentUpdateCheck();
      const updateTimer = setInterval(runSilentUpdateCheck, UPDATE_CHECK_INTERVAL_MS);
      updateTimer.unref?.();

      // Report MCP sandbox availability up front (cheap: platform + dependency
      // check only, no proxy is started). The GUI uses it to enable/disable the
      // per-server sandbox toggles.
      void mcpSandbox.probeAvailability().catch(() => {});

      const reloadAll = async () => {
        await Promise.all([
          ctx.websearch.reload(),
          ctx.tool.reload(),
          ctx.reference.reload(),
          ctx.integration.reload(),
          ctx.skill.reload(),
          ctx.provider.reload(),
          ctx.command.reload(),
          // Re-apply MCP policies (on/off toggles + sandbox wraps) on config
          // changes. Best-effort: a failed MCP reload must not fail the whole
          // reload (and therefore the config save).
          ...(ctx.mcp?.reload ? [ctx.mcp.reload().catch(() => {})] : []),
        ]);
      };

      // The GUI polls status() every 15s; detect out-of-band config file edits
      // (mtime change) and re-apply transforms without a restart.
      let lastConfigStamp: string | null = null;
      // Preset files count too: copying one into a folder is picked up by the
      // next status poll without a restart.
      const configStamp = (): string =>
        [
          loaded.paths.globalConfigPath,
          loaded.paths.projectConfigPath,
          ...listCustomPresetFiles(loaded.paths.globalDir),
          ...listCustomPresetFiles(dirname(loaded.paths.projectConfigPath)),
        ]
          .map((path) => {
            try {
              return String(statSync(path).mtimeMs);
            } catch {
              return "-1";
            }
          })
          .join("|");

      const openCodeConfigStamp = (): string => {
        const paths = getConfigPaths(defaultCwd, env);
        const candidates = [
          join(dirname(paths.openCodeGlobalConfigPath), "opencode.json"),
          join(dirname(paths.openCodeGlobalConfigPath), "opencode.jsonc"),
          join(dirname(paths.openCodeProjectConfigPath), "opencode.json"),
          join(dirname(paths.openCodeProjectConfigPath), "opencode.jsonc"),
        ];
        return candidates
          .map((path) => {
            try {
              return String(statSync(path).mtimeMs);
            } catch {
              return "-1";
            }
          })
          .join("|");
      };
      let lastOpenCodeStamp: string | null = openCodeConfigStamp();

      const refreshConfiguredInferenceServers = async (triggerReload: boolean): Promise<boolean> => {
        const paths = getConfigPaths(defaultCwd, env);
        loaded = {
          ...loaded,
          paths: {
            ...loaded.paths,
            openCodeGlobalConfigPath: paths.openCodeGlobalConfigPath,
            openCodeProjectConfigPath: paths.openCodeProjectConfigPath,
          },
        };
        const nextServers = loadConfiguredInferenceServers(
          paths.openCodeGlobalConfigPath,
          paths.openCodeProjectConfigPath,
        );
        lastOpenCodeStamp = openCodeConfigStamp();
        if (areConfiguredInferenceServersEqual(configuredInferenceServers, nextServers)) {
          return false;
        }
        configuredInferenceServers = nextServers;
        if (triggerReload && !disposed) {
          await reloadAll();
        }
        return true;
      };

      // Shared path for RPC-driven config changes: save, re-apply transforms, and
      // refresh the mtime stamp so the next status() poll does not treat our own
      // save as an out-of-band edit and reload a second time.
      const persistConfig = async (
        next: LeakGuardConfig,
        scope: "global" | "project" = "global",
        forceEnabled = false,
      ): Promise<{ wrote: boolean; warnings: string[]; disabled?: boolean }> => {
        let wrote = true;
        const warnings: string[] = [];
        if (scope === "project") {
          const globalCfg = loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options);
          if (!globalCfg.loadProjectConfig) {
            // Per-project config loading is off — a project file would never be read,
            // so refuse instead of writing one and claiming success.
            return { wrote: false, warnings, disabled: true };
          }
          wrote = saveProjectLeakGuardOverrides(loaded.paths.projectConfigPath, next, globalCfg, warnings, forceEnabled);
          loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
          currentConfig = loaded.config;
        } else {
          saveLeakGuardConfig(loaded.paths.globalConfigPath, next);
          // Re-merge, not just assign: `next` is global-only, and currentConfig must
          // stay the project-merged effective config so action statuses (and the GUI
          // pill colors derived from them) keep the project's overrides.
          loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
          currentConfig = loaded.config;
        }
        lastConfigStamp = configStamp();
        await reloadAll();
        return { wrote, warnings };
      };

      const baseForScope = (scope: "global" | "project"): LeakGuardConfig =>
        scope === "global"
          ? loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options)
          : currentConfig;

      const notify = async (
        message: string,
        variant: "info" | "success" | "warning" | "error" = "info",
      ) => {
        try {
          const client = ctx.app as unknown as {
            tui?: { showToast?: (opts: { title?: string; message: string; variant?: string }) => Promise<void> };
          };
          if (client?.tui?.showToast) {
            await client.tui.showToast({ title: "Leak Guard", message, variant });
            return;
          }
        } catch {
          // Fallback to stderr if TUI toast is unavailable.
        }
        if (variant === "error" || variant === "warning") {
          console.warn(`[opencode-leak-guard] ${message}`);
        } else {
          console.info(`[opencode-leak-guard] ${message}`);
        }
      };

      const hookRegistrations = await registerLeakGuardHooks(ctx, {
        getConfig: () => currentConfig,
        setConfig: async (next) => {
          currentConfig = next;
        },
        getAuditLogPath: () => loaded.paths.auditLogPath,
        getOpenCodeGlobalPath: () => loaded.paths.openCodeGlobalConfigPath,
        getOpenCodeProjectPath: () => loaded.paths.openCodeProjectConfigPath,
        getGlobalConfigPath: () => loaded.paths.globalConfigPath,
        getConfiguredInferenceServers: () => configuredInferenceServers,
        onIntegrationsSeen: (items) => {
          seenIntegrations = items.map((item) => ({ id: item.id, name: item.name }));
        },
        onMcpsSeen: (items) => {
          seenMcps = items.map((item) => ({ id: item.id, name: item.name, local: item.local }));
        },
        reloadAll,
        notify,
      });

      if (loaded.configError) {
        void notify(loaded.configError, "error");
      }

      // Watch opencode.json / opencode.jsonc changes via OpenCode config.updated events
      // and filesystem watchers so newly added or updated inference servers stay accessible.
      const openCodeWatchers: FSWatcher[] = [];
      let openCodeWatchDebounce: ReturnType<typeof setTimeout> | undefined;
      const scheduleInferenceRefresh = () => {
        if (disposed) return;
        if (openCodeWatchDebounce) clearTimeout(openCodeWatchDebounce);
        openCodeWatchDebounce = setTimeout(() => {
          openCodeWatchDebounce = undefined;
          if (!disposed) {
            void runSerialized(() => refreshConfiguredInferenceServers(true)).catch(() => {});
          }
        }, 100);
        openCodeWatchDebounce.unref?.();
      };

      const watchedDirs = new Set([
        dirname(loaded.paths.openCodeGlobalConfigPath),
        dirname(loaded.paths.openCodeProjectConfigPath),
      ]);
      for (const dir of watchedDirs) {
        if (!existsSync(dir)) continue;
        try {
          const watcher = watch(dir, (_eventType, filename) => {
            if (
              filename === undefined ||
              filename === null ||
              filename === "opencode.json" ||
              filename === "opencode.jsonc"
            ) {
              scheduleInferenceRefresh();
            }
          });
          watcher.unref?.();
          openCodeWatchers.push(watcher);
        } catch {
          // Ignore watch errors on unsupported filesystems/directories.
        }
      }

      if (typeof ctx.event?.subscribe === "function") {
        void (async () => {
          try {
            for await (const event of ctx.event.subscribe({ types: ["config.updated"] })) {
              if (disposed) break;
              if (event?.type === "config.updated") {
                await runSerialized(() => refreshConfiguredInferenceServers(true));
              }
            }
          } catch {
            // Ignore subscription errors or teardown cancellation.
          }
        })();
      }

      const handlers = {
        async status() {
          loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
          currentConfig = loaded.config;
          const stamp = configStamp();
          const nextOpenCodeStamp = openCodeConfigStamp();
          const openCodeChanged =
            lastOpenCodeStamp !== null && nextOpenCodeStamp !== lastOpenCodeStamp;
          if (openCodeChanged) {
            await refreshConfiguredInferenceServers(false);
          }
          if ((lastConfigStamp !== null && stamp !== lastConfigStamp) || openCodeChanged) {
            await reloadAll();
          }
          lastConfigStamp = stamp;
          lastOpenCodeStamp = nextOpenCodeStamp;
          return await buildStatus();
        },
        async setEnabled(input: unknown) {
          const { enabled, scope } = input as { enabled: boolean; scope?: "global" | "project" };
          const targetScope = scope === "project" ? "project" : "global";
          const hadProjectConfig = existsSync(loaded.paths.projectConfigPath);
          const applyDefaultLockdown = targetScope === "project" && enabled && !hadProjectConfig;
          const base = cloneConfig(baseForScope(targetScope));
          const next = applyDefaultLockdown
            ? (applyPresetToConfig(base, "lockdown") ?? base)
            : base;
          next.enabled = enabled;
          // Project scope: record the explicit toggle even when it matches global,
          // so enabling the project while global is on is a real, persistent choice.
          const result = await persistConfig(next, targetScope, targetScope === "project");
          if (result.disabled) {
            return {
              ok: false,
              message: "Project overrides not saved — project config loading is disabled globally.",
              status: await buildStatus(),
            };
          }

          // Keep opencode.json in sync with the master switch: OFF restores the
          // pre-hardening original (only when untouched), ON re-applies hardening.
          // Global scope only — a project's own on/off choice must not re-harden
          // or revert the global opencode.json.
          let note = "";
          if (targetScope === "global") {
            if (enabled) {
              const hardening = reapplyHardenedOpenCodeConfig(
                loaded.paths.openCodeGlobalConfigPath,
                loaded.paths.openCodeProjectConfigPath,
              );
              if (hardening.reapplied) {
                note = " opencode.json hardening re-applied. Restart OpenCode to apply static config keys.";
              }
            } else {
              const hardening = revertHardenedOpenCodeConfig(
                loaded.paths.openCodeGlobalConfigPath,
                loaded.paths.openCodeProjectConfigPath,
              );
              if (hardening.reverted) {
                note = " opencode.json changes reverted. Restart OpenCode to apply.";
              }
            }
          }

          const suffix = targetScope === "project" ? " for this project" : "";
          const presetNote = applyDefaultLockdown ? " Maximum Lockdown preset applied." : "";
          return {
            ok: true,
            message: enabled
              ? `Leak Guard enabled${suffix}.${presetNote}${note}`
              : `Leak Guard turned off${suffix}.${note}`,
            status: await buildStatus(),
          };
        },
        async applyPreset(input: unknown) {
          const { preset, scope } = input as { preset: string; scope?: "global" | "project" };
          const targetScope = scope === "project" ? "project" : "global";
          const globalCfg = loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options);
          // Project scope resolves against every visible preset (global and
          // project preset files plus legacy inline entries) so project-scoped
          // presets can be applied here too.
          const customPresets =
            targetScope === "project"
              ? loadProjectVisibleCustomPresets(globalCfg, loaded.paths.projectConfigPath)
              : globalCfg.customPresets ?? [];
          const def = getPresetById(preset, customPresets);
          const next = applyPresetToConfig(baseForScope(targetScope), preset, customPresets);
          if (!def || !next) {
            return { ok: false, message: `Unknown preset: ${preset}`, status: await buildStatus() };
          }
          const result = await persistConfig(next, targetScope);
          const suffix = result.warnings.length > 0 ? ` ${result.warnings.join(" ")}` : "";
          return {
            ok: !result.disabled,
            message:
              targetScope === "project"
                ? result.disabled
                  ? "Project preset not applied — project config loading is disabled globally."
                  : result.wrote
                    ? `Applied "${def.name}" preset to project.${suffix}`
                    : `No project changes saved — the project already uses these settings.${suffix}`
                : `Applied "${def.name}" preset.${suffix}`,
            status: await buildStatus(),
          };
        },
        async saveCustomPreset(input: unknown) {
          const { name: rawName, config, scope } = (input ?? {}) as {
            name?: unknown;
            config?: unknown;
            scope?: "global" | "project";
          };
          const name = typeof rawName === "string" ? rawName.trim() : "";
          if (!name) {
            return {
              ok: false,
              message: "Preset name is required.",
              status: await buildStatus(),
            };
          }
          const globalCfg = loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options);
          const targetScope = scope === "project" ? "project" : "global";
          if (targetScope === "project" && !globalCfg.loadProjectConfig) {
            return {
              ok: false,
              message: "Project preset not saved — project config loading is disabled globally.",
              status: await buildStatus(),
            };
          }
          // Names and ids must stay unique across everything the merged view can
          // see, so two presets never share a name.
          const visiblePresets = loadProjectVisibleCustomPresets(globalCfg, loaded.paths.projectConfigPath);
          if (findPresetByName(name, visiblePresets)) {
            return {
              ok: false,
              message: `A preset named "${name}" already exists.`,
              status: await buildStatus(),
            };
          }
          const sourceConfig =
            config !== undefined
              ? normalizeConfig(config, baseForScope(targetScope))
              : cloneConfig(baseForScope(targetScope));
          const baseId = makeCustomPresetId(name);
          let id = baseId;
          let suffix = 2;
          while (getPresetById(id, visiblePresets)) {
            id = `${baseId}-${suffix++}`;
          }
          const newPreset: CustomPresetDefinition = {
            id,
            name,
            description: "Custom saved protection preset.",
            config: toPresetConfigBody({ ...sourceConfig, preset: id }),
          };
          // Every preset gets its own file (<slug>.leak-guard.json) in the
          // scope's config directory, so presets can be committed and copied
          // between projects.
          const presetDir =
            targetScope === "project" ? dirname(loaded.paths.projectConfigPath) : loaded.paths.globalDir;
          writePrivateFileAtomic(
            join(presetDir, customPresetFileName(id)),
            `${JSON.stringify(newPreset, null, 2)}\n`,
          );
          if (targetScope === "project") {
            // Point the project at the new preset; legacy inline entries migrate
            // to files first so the main file never carries a preset list.
            migrateInlineCustomPresets(loaded.paths.projectConfigPath, presetDir);
            let projectRaw: unknown;
            try {
              if (existsSync(loaded.paths.projectConfigPath)) {
                projectRaw = parseJsonc(readFileSync(loaded.paths.projectConfigPath, "utf8"));
              }
            } catch {
              // Unreadable file; rewrite it with just the pointer.
            }
            const nextRaw: Record<string, unknown> = {
              ...(isRecord(projectRaw) ? projectRaw : {}),
              preset: id,
            };
            writePrivateFileAtomic(loaded.paths.projectConfigPath, `${JSON.stringify(nextRaw, null, 2)}\n`);
            loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
            currentConfig = loaded.config;
            lastConfigStamp = configStamp();
            await reloadAll();
            return {
              ok: true,
              message: `Saved custom preset "${name}" for this project.`,
              status: await buildStatus(),
            };
          }
          const nextGlobal = cloneConfig(globalCfg);
          nextGlobal.preset = id;
          // saveLeakGuardConfig strips customPresets — presets live in files only.
          await persistConfig(nextGlobal, "global");
          return {
            ok: true,
            message: `Saved custom preset "${name}".`,
            status: await buildStatus(),
          };
        },
        async deleteCustomPreset(input: unknown) {
          const { id, directories } = (input ?? {}) as { id?: unknown; directories?: unknown };
          const targetId = typeof id === "string" ? id.trim() : "";
          const projectConfigPath = loaded.paths.projectConfigPath;
          const projectDir = dirname(projectConfigPath);
          // Legacy inline presets migrate to their own files first, so deleting
          // is always a single file removal in either scope.
          migrateInlineCustomPresets(loaded.paths.globalConfigPath, loaded.paths.globalDir);
          migrateInlineCustomPresets(projectConfigPath, projectDir);

          const target = findCustomPresetFile(loaded.paths.globalDir, targetId);
          if (target) {
            // Load before unlinking: the still-resolvable global config decides
            // whether the deleted preset was the active one.
            const globalBefore = loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options);
            unlinkSync(target.path);
            let nextGlobal = cloneConfig(globalBefore);
            if (nextGlobal.preset === targetId) {
              // The active preset is gone: fall back to Maximum Lockdown.
              nextGlobal =
                applyPresetToConfig(nextGlobal, "lockdown", globalBefore.customPresets ?? []) ?? nextGlobal;
            }
            await persistConfig(nextGlobal, "global");

            const candidateDirs = new Set<string>([defaultCwd]);
            if (Array.isArray(directories)) {
              for (const dir of directories) {
                if (typeof dir === "string" && dir.trim()) candidateDirs.add(dir);
              }
            }
            const remainingCustom = loadCustomPresetFiles(loaded.paths.globalDir);
            const targetBody = JSON.stringify({ ...target.preset.config, enabled: true, preset: "" });
            for (const dir of candidateDirs) {
              try {
                const projPath = getConfigPaths(dir, env).projectConfigPath;
                if (!existsSync(projPath)) continue;
                const raw = parseJsonc(readFileSync(projPath, "utf8"));
                if (!isRecord(raw)) continue;
                const mergedProj = mergeProjectConfigSafely(nextGlobal, raw);
                const projBody = JSON.stringify({
                  ...toPresetConfigBody(mergedProj),
                  enabled: true,
                  preset: "",
                });
                if (raw.preset === targetId || projBody === targetBody) {
                  const lockdownProj = applyPresetToConfig(mergedProj, "lockdown", remainingCustom);
                  if (lockdownProj) {
                    lockdownProj.enabled = mergedProj.enabled;
                    saveProjectLeakGuardOverrides(projPath, lockdownProj, nextGlobal);
                  }
                }
              } catch {
                // Skip unreadable project configs.
              }
            }

            loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
            currentConfig = loaded.config;
            lastConfigStamp = configStamp();
            await reloadAll();
            return {
              ok: true,
              message: `Deleted custom preset "${target.preset.name}".`,
              status: await buildStatus(),
            };
          }

          const projTarget = findCustomPresetFile(projectDir, targetId);
          if (projTarget) {
            unlinkSync(projTarget.path);
            // With its active preset gone, the project inherits the global one.
            try {
              if (existsSync(projectConfigPath)) {
                const raw = parseJsonc(readFileSync(projectConfigPath, "utf8"));
                if (isRecord(raw) && raw.preset === targetId) {
                  const nextRaw: Record<string, unknown> = { ...raw };
                  delete nextRaw.preset;
                  writePrivateFileAtomic(projectConfigPath, `${JSON.stringify(nextRaw, null, 2)}\n`);
                }
              }
            } catch {
              // Unreadable project file; the dangling pointer falls back on load.
            }
            loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
            currentConfig = loaded.config;
            lastConfigStamp = configStamp();
            await reloadAll();
            return {
              ok: true,
              message: `Deleted custom preset "${projTarget.preset.name}" for this project.`,
              status: await buildStatus(),
            };
          }

          return {
            ok: false,
            message: "Custom preset not found.",
            status: await buildStatus(),
          };
        },
        async updateConfig(input: unknown) {
          const { config, scope, resetAll } = input as {
            config?: unknown;
            scope?: "global" | "project";
            resetAll?: boolean;
          };
          const targetScope = scope === "project" ? "project" : "global";
          if (targetScope === "project" && resetAll) {
            resetProjectLeakGuardOverrides(loaded.paths.projectConfigPath);
            loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
            currentConfig = loaded.config;
            lastConfigStamp = configStamp();
            await reloadAll();
            return {
              ok: true,
              message: "Reset all project Leak Guard overrides to global defaults.",
              status: await buildStatus(),
            };
          }
          // Without a config this would silently rewrite the file from its own
          // values (dropping JSONC comments). Only the project-scope resetAll
          // call above is allowed without one.
          if (config === undefined) {
            return {
              ok: false,
              message: "updateConfig requires a config object.",
              status: await buildStatus(),
            };
          }
          const next = normalizeConfig(config, baseForScope(targetScope));
          const result = await persistConfig(next, targetScope);
          const suffix = result.warnings.length > 0 ? ` ${result.warnings.join(" ")}` : "";
          return {
            ok: !result.disabled,
            message:
              targetScope === "project"
                ? result.disabled
                  ? "Project overrides not saved — project config loading is disabled globally."
                  : result.wrote
                    ? `Saved project Leak Guard overrides.${suffix}`
                    : `No project changes saved — the project settings already match the global configuration.${suffix}`
                : "Saved Leak Guard configuration.",
            status: await buildStatus(),
          };
        },
        async applyHardening() {
          const result = applyHardenedOpenCodeConfig(
            loaded.paths.openCodeGlobalConfigPath,
            loaded.paths.openCodeProjectConfigPath,
          );
          return {
            ok: true,
            message: result.changed
              ? `Hardened ${result.projectChanged && result.projectPath ? `${result.path} and ${result.projectPath}` : result.path}. Restart OpenCode to apply static config keys.`
              : `${result.path} is already hardened.`,
            status: await buildStatus(),
          };
        },
        async installCompanion(input: unknown) {
          const { id } = input as { id: CompanionPluginId | "all" };
          const currentCompanions = detectCompanionPlugins(
            await getLoadedPlugins(),
            loaded.paths.openCodeGlobalConfigPath,
            loaded.paths.openCodeProjectConfigPath,
          );
          const result = await installCompanionPlugins(id, currentCompanions, deps.installPlugin);
          return {
            ok: result.ok,
            message: result.message,
            status: await buildStatus(),
          };
        },
        async checkUpdates() {
          await updateTracker.checkAll(await getLoadedPlugins(), true);
          return buildStatus();
        },
        async updatePlugin(input: unknown) {
          const { id } = input as { id: TriadPluginId | "all" };
          const result = await updateTracker.updateTarget(id, await getLoadedPlugins());
          return {
            ok: result.ok,
            message: result.message,
            status: await buildStatus(),
          };
        },
        async logs(input: unknown) {
          const { filter } = (input ?? {}) as { filter?: string };
          const effectiveFilter = (filter ?? "all") as AuditLogFilter;
          const data = readAuditLogs(loaded.paths.auditLogPath, effectiveFilter);
          return {
            ok: true,
            logPath: loaded.paths.auditLogPath,
            ...data,
          };
        },
        async clearLogs() {
          clearAuditLogs(loaded.paths.auditLogPath);
          return { ok: true, message: "Cleared Leak Guard activity log." };
        },
        async countProjectConfigs(input: unknown) {
          const data = isRecord(input) ? input : {};
          const directories = Array.isArray(data.directories)
            ? data.directories.filter((dir): dir is string => typeof dir === "string")
            : [];
          let count = 0;
          for (const dir of directories) {
            try {
              if (existsSync(getConfigPaths(dir, env).projectConfigPath)) count++;
            } catch {
              // Skip directories that cannot be read.
            }
          }
          return { count };
        },
      };

      // Wrap every handler once, at registration: all RPC methods share one queue,
      // so a status() poll can never interleave with a config save's read-modify-
      // write-reload cycle — and methods added later are covered automatically.
      // The adapter dispatches by key and calls handlers with (input, context);
      // the wrapper forwards both.
      const serializeHandler =
        (fn: (...args: never[]) => Promise<unknown>) =>
        (...args: never[]) =>
          runSerialized(() => fn(...args));

      const rpcReg = await ctx.rpc.register(
        LeakGuardRpc as never,
        Object.fromEntries(
          Object.entries(handlers).map(([name, fn]) => [name, serializeHandler(fn)]),
        ) as typeof handlers,
      );

      return async () => {
        disposed = true;
        clearInterval(updateTimer);
        if (openCodeWatchDebounce) clearTimeout(openCodeWatchDebounce);
        for (const watcher of openCodeWatchers) {
          try {
            watcher.close();
          } catch {
            // Ignore watcher close errors.
          }
        }
        const reg = rpcReg as { unregister?: () => Promise<void> | void } | undefined;
        await reg?.unregister?.();
        for (const registration of hookRegistrations) {
          // Mock/test contexts may return undefined registrations; dispose defensively.
          await (registration as { dispose?: () => Promise<void> } | undefined)?.dispose?.();
        }
        await mcpSandbox.resetSandbox().catch(() => {});
      };
    },
  });
}
