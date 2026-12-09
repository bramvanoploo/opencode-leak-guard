import { existsSync, statSync } from "node:fs";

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
  getLeakGuardProjectOverrideKeys,
  getPresetById,
  type LeakGuardConfig,
  loadGlobalOnlyLeakGuardConfig,
  loadLeakGuardConfig,
  normalizeConfig,
  resetProjectLeakGuardOverrides,
  saveLeakGuardConfig,
  saveProjectLeakGuardOverrides,
} from "./config.js";
import { registerLeakGuardHooks } from "./hooks.js";
import { applyHardenedOpenCodeConfig, auditOpenCodeConfigs } from "./opencode-audit.js";
import { LeakGuardRpc, type LeakGuardStatusPayload } from "./rpc.js";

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
      let currentConfig = loaded.config;
      let stateQueue: Promise<void> = Promise.resolve();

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

      const reloadAll = async () => {
        await Promise.all([
          ctx.websearch.reload(),
          ctx.tool.reload(),
          ctx.reference.reload(),
          ctx.integration.reload(),
          ctx.skill.reload(),
          ctx.provider.reload(),
          ctx.command.reload(),
        ]);
      };

      // The GUI polls status() every 15s; detect out-of-band config file edits
      // (mtime change) and re-apply transforms without a restart.
      let lastConfigStamp: string | null = null;
      const configStamp = (): string =>
        [loaded.paths.globalConfigPath, loaded.paths.projectConfigPath]
          .map((path) => {
            try {
              return String(statSync(path).mtimeMs);
            } catch {
              return "-1";
            }
          })
          .join("|");

      // Shared path for RPC-driven config changes: save, re-apply transforms, and
      // refresh the mtime stamp so the next status() poll does not treat our own
      // save as an out-of-band edit and reload a second time.
      const persistConfig = async (
        next: LeakGuardConfig,
        scope: "global" | "project" = "global",
      ): Promise<{ wrote: boolean; warnings: string[]; disabled?: boolean }> => {
        let wrote = true;
        const warnings: string[] = [];
        if (scope === "project") {
          const globalCfg = loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options);
          if (!globalCfg.loadProjectConfig) {
            // Project containment is off — a project file would never be read,
            // so refuse instead of writing one and claiming success.
            return { wrote: false, warnings, disabled: true };
          }
          wrote = saveProjectLeakGuardOverrides(loaded.paths.projectConfigPath, next, globalCfg, warnings);
          loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
          currentConfig = loaded.config;
        } else {
          saveLeakGuardConfig(loaded.paths.globalConfigPath, next);
          currentConfig = next;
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
        reloadAll,
        notify,
      });

      if (loaded.configError) {
        void notify(loaded.configError, "error");
      }

      const handlers = {
        async status() {
          loaded = loadLeakGuardConfig(defaultCwd, env, ctx.options);
          currentConfig = loaded.config;
          const stamp = configStamp();
          if (lastConfigStamp !== null && stamp !== lastConfigStamp) {
            await reloadAll();
          }
          lastConfigStamp = stamp;
          return await buildStatus();
        },
        async setEnabled(input: unknown) {
          const { enabled } = input as { enabled: boolean };
          const next = cloneConfig(loadGlobalOnlyLeakGuardConfig(defaultCwd, env, ctx.options));
          next.enabled = enabled;
          await persistConfig(next);
          return {
            ok: true,
            message: enabled ? "Leak Guard enabled." : "Leak Guard paused.",
            status: await buildStatus(),
          };
        },
        async applyPreset(input: unknown) {
          const { preset, scope } = input as { preset: string; scope?: "global" | "project" };
          const targetScope = scope === "project" ? "project" : "global";
          const def = getPresetById(preset);
          const next = applyPresetToConfig(baseForScope(targetScope), preset);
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
                    : `No project changes saved — presets can only match or tighten global protection.${suffix}`
                : `Applied "${def.name}" preset.${suffix}`,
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
                    : `No project changes saved — project settings can only match or tighten global protection.${suffix}`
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
        clearInterval(updateTimer);
        const reg = rpcReg as { unregister?: () => Promise<void> | void } | undefined;
        await reg?.unregister?.();
        for (const registration of hookRegistrations) {
          // Mock/test contexts may return undefined registrations; dispose defensively.
          await (registration as { dispose?: () => Promise<void> } | undefined)?.dispose?.();
        }
      };
    },
  });
}
