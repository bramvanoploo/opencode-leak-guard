import { Error as ToolError } from "@opencode/plugin/promise/tool";
import type { Context as PluginContext } from "@opencode/plugin/promise/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";

import { appendAuditLog, clearAuditLogs, formatAuditLogEntry, readAuditLogs } from "./audit-log.js";
import {
  applyPresetToConfig,
  saveLeakGuardConfig,
  type LeakGuardConfig,
} from "./config.js";

import {
  loadConfiguredInferenceServers,
  normalizeInferenceBaseUrl,
  type ConfiguredInferenceServers,
} from "./inference-servers.js";
import { applyHardenedOpenCodeConfig, auditOpenCodeConfigs } from "./opencode-audit.js";
import { redactSecrets, scanTextForSecrets } from "./secrets.js";
import { guardedFetchDetailed, normalizeHost, validateUrlTarget } from "./webfetch-guard.js";
import * as mcpSandbox from "./mcp-sandbox.js";

function mcpServerType(config: unknown): string {
  return config && typeof config === "object" ? String((config as { type?: unknown }).type ?? "") : "";
}

function mcpLocalCommand(config: unknown): string[] | undefined {
  if (!config || typeof config !== "object") return undefined;
  const command = (config as { command?: unknown }).command;
  return Array.isArray(command) ? (command as string[]) : undefined;
}

function mcpLocalCwd(config: unknown): string | undefined {
  if (!config || typeof config !== "object") return undefined;
  const cwd = (config as { cwd?: unknown }).cwd;
  return typeof cwd === "string" ? cwd : undefined;
}

function sameCommand(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

export interface LeakGuardRuntime {
  getConfig: () => LeakGuardConfig;
  setConfig: (next: LeakGuardConfig) => Promise<void>;
  getAuditLogPath: () => string;
  getOpenCodeGlobalPath: () => string;
  getOpenCodeProjectPath: () => string;
  getGlobalConfigPath: () => string;
  getConfiguredInferenceServers?: () => ConfiguredInferenceServers;
  onIntegrationsSeen?: (integrations: Array<{ id: string; name: string }>) => void;
  onMcpsSeen?: (mcps: Array<{ id: string; name: string; local?: boolean }>) => void;
  reloadAll: () => Promise<void>;
  notify: (message: string, variant?: "info" | "success" | "warning" | "error") => Promise<void>;
}

function extractUrlFromInput(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as { url?: unknown };
  return typeof obj.url === "string" ? obj.url : "";
}

function extractSearchQuery(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const obj = input as { query?: unknown; q?: unknown; pattern?: unknown };
  if (typeof obj.query === "string") return obj.query;
  if (typeof obj.q === "string") return obj.q;
  if (typeof obj.pattern === "string") return obj.pattern;
  return "";
}

function extractPromptText(prompt: unknown): string {
  if (typeof prompt === "string") return prompt;
  if (Array.isArray(prompt)) {
    return prompt
      .map((part) => (typeof part === "string" ? part : part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join(" ");
  }
  if (prompt && typeof prompt === "object" && typeof (prompt as { text?: unknown }).text === "string") {
    return (prompt as { text: string }).text;
  }
  return "";
}

function isRemoteGitReference(source: unknown): { remote: boolean; target: string } {
  if (!source || typeof source !== "object") return { remote: false, target: "" };
  const s = source as { type?: unknown; url?: unknown; remote?: unknown };
  if (typeof s.url === "string" && /^(https?|ssh|git):\/\//i.test(s.url)) {
    return { remote: true, target: s.url };
  }
  if (s.type === "git" && typeof s.url === "string") {
    return { remote: true, target: s.url };
  }
  return { remote: false, target: "" };
}

function isUrlAllowedByBaseList(urlStr: string, allowedPrefixes: readonly string[]): boolean {
  if (allowedPrefixes.length === 0 || !urlStr) return false;
  let target: URL;
  try {
    target = new URL(urlStr);
  } catch {
    return false;
  }

  return allowedPrefixes.some((rawPrefix) => {
    const trimmed = rawPrefix.trim();
    if (!trimmed) return false;
    try {
      const allowed = new URL(trimmed);
      if (target.protocol !== allowed.protocol) return false;
      if (normalizeHost(target.hostname) !== normalizeHost(allowed.hostname)) return false;
      if (target.port !== allowed.port) return false;

      const allowedPath = allowed.pathname.replace(/\/+$/, "");
      if (!allowedPath) return true;
      return target.pathname === allowedPath || target.pathname.startsWith(`${allowedPath}/`);
    } catch {
      return false;
    }
  });
}

function isLocalhostUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = normalizeHost(parsed.hostname);
    return (
      host === "localhost" ||
      host === "::1" ||
      host.startsWith("127.") || // entire 127.0.0.0/8 loopback range, matching isPrivateOrLoopbackHost
      host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

function isWsEquivalentAllowed(urlStr: string, configuredBaseUrls: readonly string[]): boolean {
  if (configuredBaseUrls.length === 0 || !urlStr) return false;
  let target: URL;
  try {
    target = new URL(urlStr);
  } catch {
    return false;
  }
  if (target.protocol !== "ws:" && target.protocol !== "wss:") return false;

  const equivalentHttpProtocol = target.protocol === "ws:" ? "http:" : "https:";
  const equivalentHttpUrl = `${equivalentHttpProtocol}//${target.host}${target.pathname}${target.search}${target.hash}`;
  return isUrlAllowedByBaseList(equivalentHttpUrl, configuredBaseUrls);
}

function isLlmEndpointAllowed(
  urlStr: string,
  cfg: LeakGuardConfig,
  configuredServers: ConfiguredInferenceServers,
  opts?: { allowWsEquivalentForConfigured?: boolean },
): boolean {
  return (
    (cfg.llmGuard.localOnly && isLocalhostUrl(urlStr)) ||
    isUrlAllowedByBaseList(urlStr, cfg.llmGuard.allowedBaseUrls) ||
    isUrlAllowedByBaseList(urlStr, configuredServers.baseUrls) ||
    (opts?.allowWsEquivalentForConfigured === true &&
      isWsEquivalentAllowed(urlStr, configuredServers.baseUrls))
  );
}

function getRuntimeConfiguredServers(rt: LeakGuardRuntime): ConfiguredInferenceServers {
  return (
    rt.getConfiguredInferenceServers?.() ??
    loadConfiguredInferenceServers(rt.getOpenCodeGlobalPath(), rt.getOpenCodeProjectPath())
  );
}

// Phones render push notifications from event.data (title/body are only a fallback),
// so redaction must walk the whole payload, not just the display strings. Strings are
// scrubbed at any depth; the depth cap bounds container recursion only (app push
// payloads are shallow, and the cap keeps pathological nesting cheap) — containers
// deeper than the cap pass through unwalked.
function redactPushData(value: unknown, customPatterns: readonly string[], depth = 0): unknown {
  if (typeof value === "string") return redactSecrets(value, customPatterns).redacted;
  if (depth >= 4) return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactPushData(item, customPatterns, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactPushData(item, customPatterns, depth + 1);
    }
    return out;
  }
  return value;
}

export async function registerLeakGuardHooks(ctx: PluginContext, rt: LeakGuardRuntime) {
  const registrations: Registration[] = [];

  const blockIfSecrets = (
    text: string,
    cfg: LeakGuardConfig,
    opts: {
      category: "websearch" | "webfetch" | "llm-guard";
      target: string;
      reasonPrefix: string;
      errorPrefix: string;
      useToolError?: boolean;
    },
  ) => {
    const matches = scanTextForSecrets(text, cfg.llmGuard.customPatterns);
    if (matches.length === 0) return;
    const summary = matches.map((m) => `${m.name} (${m.preview})`).join(", ");
    appendAuditLog(rt.getAuditLogPath(), {
      category: opts.category,
      outcome: "blocked",
      target: opts.target,
      reason: `${opts.reasonPrefix}: ${summary}`,
    });
    const message = `${opts.errorPrefix} (${matches.map((m) => m.name).join(", ")}).`;
    throw opts.useToolError ? new ToolError({ message }) : new Error(message);
  };

  // 1. WebSearch transform: disable default web search when mode !== "allow"
  registrations.push(
    await ctx.websearch.transform((editor) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled || cfg.websearch.mode === "allow") return;
      editor.default.set(false);
    }),
  );

  // 2. Tool transform: remove blocked search tools, remove or wrap webfetch, strip disabled agent tools
  registrations.push(
    await ctx.tool.transform((editor) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled) return;

      if (cfg.websearch.mode === "block") {
        for (const toolId of cfg.websearch.blockedTools) {
          editor.remove(toolId);
        }
      }

      if (cfg.webfetch.mode === "block") {
        editor.remove("webfetch");
      } else if (cfg.webfetch.mode === "redirect-guard") {
        editor.update("webfetch", (tool) => {
          const originalExecute = tool.execute;
          tool.execute = async (input, toolCtx) => {
            const url = extractUrlFromInput(input);
            let effectiveInput = input;
            if (url) {
              try {
                const { response, finalUrl } = await guardedFetchDetailed(
                  url,
                  { method: "GET", signal: toolCtx.signal },
                  cfg.webfetch,
                  fetch,
                  (hopUrl) => {
                    if (cfg.llmGuard.secretScan !== "off") {
                      const matches = scanTextForSecrets(hopUrl.toString(), cfg.llmGuard.customPatterns);
                      if (matches.length > 0) {
                        throw new Error(
                          `Leak Guard: blocked webfetch URL containing potential secrets (${matches.map((m) => m.name).join(", ")}).`,
                        );
                      }
                    }
                  },
                );
                try {
                  await response.body?.cancel();
                } catch {
                  // Ignore body cancel errors on pre-flight GET.
                }
                if (finalUrl !== url && input && typeof input === "object") {
                  effectiveInput = { ...(input as Record<string, unknown>), url: finalUrl };
                }
              } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                appendAuditLog(rt.getAuditLogPath(), {
                  category: "webfetch",
                  outcome: "blocked",
                  target: url,
                  reason,
                });
                throw new ToolError({ message: reason.startsWith("Leak Guard:") ? reason : `Leak Guard: ${reason}` });
              }
            }
            return originalExecute(effectiveInput, toolCtx);
          };
        });
      }

      for (const toolId of cfg.agents.disabledTools) {
        editor.remove(toolId);
      }
    }),
  );

  // 3. Reference transform: block remote Git references
  registrations.push(
    await ctx.reference.transform((editor) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled || cfg.references.mode === "allow") return;

      for (const [name, source] of editor.list()) {
        const check = isRemoteGitReference(source);
        if (!check.remote) continue;
        if (
          cfg.references.mode === "allowlist" &&
          isUrlAllowedByBaseList(check.target, cfg.references.allowedUrls)
        ) {
          continue;
        }
        editor.remove(name);
        appendAuditLog(rt.getAuditLogPath(), {
          category: "reference",
          outcome: "blocked",
          target: `${name} (${check.target})`,
          reason: `Remote reference stripped by policy (${cfg.references.mode})`,
        });
      }
    }),
  );

  // 4. Integration transform: per-integration on/off toggles + connection-method restrictions
  registrations.push(
    await ctx.integration.transform((editor) => {
      const integrations = editor.list();
      rt.onIntegrationsSeen?.(
        integrations.map((item) => ({
          id: item.id,
          name: typeof item.name === "string" && item.name.trim() ? item.name : item.id,
        })),
      );

      const cfg = rt.getConfig();
      if (!cfg.enabled) return;
      const hasConnectRestrictions =
        cfg.integrations.connectDisabledIds.length > 0 ||
        cfg.integrations.disabledConnectMethods.length > 0;
      if (cfg.integrations.disabledIds.length === 0 && !hasConnectRestrictions) {
        return;
      }

      const disabled = new Set(cfg.integrations.disabledIds.map((id) => id.toLowerCase()));
      const connectDisabled = new Set(
        cfg.integrations.connectDisabledIds.map((id) => id.toLowerCase()),
      );
      const disabledMethods = new Set<string>(cfg.integrations.disabledConnectMethods);
      const configuredProviders = new Set(
        getRuntimeConfiguredServers(rt).providerIds.map((p) => p.toLowerCase()),
      );

      const enforceConnectMethods = (integrationId: string) => {
        if (
          typeof editor.method?.list !== "function" ||
          typeof editor.method?.remove !== "function"
        ) {
          return;
        }
        const blockAllMethods = connectDisabled.has(integrationId.toLowerCase());
        if (!blockAllMethods && disabledMethods.size === 0) return;
        for (const method of editor.method.list(integrationId)) {
          if (blockAllMethods || disabledMethods.has(method.type)) {
            editor.method.remove(integrationId, method);
            appendAuditLog(rt.getAuditLogPath(), {
              category: "integration",
              outcome: "blocked",
              target: `${integrationId} (${method.type})`,
              reason: blockAllMethods
                ? "Integration connection methods disabled (integrations.connectDisabledIds)"
                : `Connection method "${method.type}" disabled (integrations.disabledConnectMethods)`,
            });
          }
        }
      };

      for (const integration of integrations) {
        if (configuredProviders.has(integration.id.toLowerCase())) continue;
        if (disabled.has(integration.id.toLowerCase())) {
          editor.remove(integration.id);
          appendAuditLog(rt.getAuditLogPath(), {
            category: "integration",
            outcome: "blocked",
            target: integration.id,
            reason: "Integration disabled by toggle (integrations.disabledIds)",
          });
          continue;
        }
        enforceConnectMethods(integration.id);
      }
    }),
  );

  // 4b. MCP transform: per-server on/off toggles (mcp.disabledIds) and
  // per-server sandboxing of LOCAL servers (mcp.sandboxedIds). Sandboxing
  // rewrites the server's spawn command, so it only takes effect when the
  // server (re)starts; the wrap is computed asynchronously and re-applied once
  // ready. Each sandboxed server blocks all network by default and may reach only
  // its own allowlisted domains/IPs (mcp.sandboxAllowedDomains); allowlist edits
  // apply live via updateConfig (no re-spawn). Rules come from mcp-sandbox.ts.
  if (typeof ctx.mcp?.transform === "function") {
    registrations.push(
      await ctx.mcp.transform((editor) => {
        const servers = editor.list();
        rt.onMcpsSeen?.(
          servers.map(([name, config]) => ({ id: name, name, local: mcpServerType(config) === "local" })),
        );

        const cfg = rt.getConfig();
        if (!cfg.enabled) return;
        const disabled = new Set(cfg.mcp.disabledIds.map((id) => id.toLowerCase()));
        const sandboxed = new Set(cfg.mcp.sandboxedIds.map((id) => id.toLowerCase()));
        const domainMap = new Map(
          Object.entries(cfg.mcp.sandboxAllowedDomains).map(([id, domains]) => [id.toLowerCase(), domains]),
        );

        // No early return when both lists are empty: a server that was wrapped
        // earlier must still be restored once it leaves mcp.sandboxedIds. The
        // sameCommand guards below keep this cheap (no redundant editor.update,
        // and no needless server re-spawn).
        for (const [name, config] of servers) {
          const lower = name.toLowerCase();
          if (disabled.has(lower)) {
            editor.remove(name);
            mcpSandbox.releaseServer(name);
            appendAuditLog(rt.getAuditLogPath(), {
              category: "mcp",
              outcome: "blocked",
              target: name,
              reason: "MCP server disabled by toggle (mcp.disabledIds)",
            });
            continue;
          }
          if (mcpServerType(config) !== "local") continue;
          const command = mcpLocalCommand(config);
          if (!command) continue;
          mcpSandbox.captureOriginal(name, command);
          const original = mcpSandbox.getOriginal(name);

          if (sandboxed.has(lower)) {
            const domains = domainMap.get(lower) ?? [];
            // Keep this server's allowlist in sync (no-op when unchanged;
            // updateConfig applies live, so whitelist edits need no re-spawn).
            mcpSandbox.syncDomains(name, domains);
            const wrapped = mcpSandbox.getWrapped(name);
            if (wrapped) {
              if (!sameCommand(command, wrapped.argv)) {
                editor.update(name, (updated) => {
                  (updated as { command: string[] }).command = wrapped.argv;
                });
              }
            } else {
              // Wrap not cached yet: compute it asynchronously, then re-apply
              // the transform so the wrapped command takes effect.
              void mcpSandbox.prepareServer(name, command, mcpLocalCwd(config), domains).then((result) => {
                if (result) void rt.reloadAll();
              });
            }
          } else {
            // Unsandboxed: release this server's session (proxy + bridges) and
            // restore the pristine command if we wrapped it earlier.
            mcpSandbox.releaseServer(name);
            if (original && !sameCommand(command, original)) {
              editor.update(name, (updated) => {
                (updated as { command: string[] }).command = original;
              });
            }
          }
        }
      }),
    );
  }

  // 5. Skill transform: block or allowlist skills
  registrations.push(
    await ctx.skill.transform((editor) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled || cfg.skills.mode === "allow") return;

      const allowed = new Set(cfg.skills.allowedIds);
      for (const skill of editor.list()) {
        const id = (skill as { id?: string; name?: string }).id ?? (skill as { name?: string }).name ?? "";
        if (cfg.skills.mode === "allowlist" && allowed.has(id)) continue;
        if (id) {
          editor.remove(id);
          appendAuditLog(rt.getAuditLogPath(), {
            category: "skill",
            outcome: "blocked",
            target: id,
            reason: `Skill removed by policy (${cfg.skills.mode})`,
          });
        }
      }
    }),
  );

  // 6. Provider transform: enforce localOnly / allowedProviders
  registrations.push(
    await ctx.provider.transform((editor) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled) return;
      if (!cfg.llmGuard.localOnly && cfg.llmGuard.allowedProviders.length === 0) return;

      const configuredServers = getRuntimeConfiguredServers(rt);
      const allowed = new Set([
        ...cfg.llmGuard.allowedProviders.map((p) => p.toLowerCase()),
        ...configuredServers.providerIds.map((p) => p.toLowerCase()),
      ]);
      for (const record of editor.list()) {
        const id = record.provider.id;
        const settings = record.provider.settings as Record<string, unknown> | undefined;
        const settingsUrl = settings
          ? normalizeInferenceBaseUrl(
              settings.baseURL ?? settings.baseUrl ?? settings.url ?? settings.endpoint,
            )
          : undefined;
        const hasAllowedEndpoint =
          settingsUrl !== undefined && isLlmEndpointAllowed(settingsUrl, cfg, configuredServers);

        if (allowed.size > 0 && !allowed.has(id.toLowerCase()) && !hasAllowedEndpoint) {
          editor.remove(id);
          appendAuditLog(rt.getAuditLogPath(), {
            category: "llm-guard",
            outcome: "blocked",
            target: id,
            reason: "Provider removed (not in llmGuard.allowedProviders)",
          });
        }
      }
    }),
  );

  // 7. Tool execute.before hook: enforce websearch/webfetch (including inside nested batch)
  const MAX_BATCH_DEPTH = 10;
  const enforceSingleTool = async (
    toolName: string,
    input: unknown,
    meta: { sessionID: string; messageID: string; id: string },
    depth = 0,
  ) => {
    const cfg = rt.getConfig();
    if (!cfg.enabled) return;

    if (toolName === "batch") {
      if (depth >= MAX_BATCH_DEPTH) {
        throw new ToolError({
          message: `Leak Guard: nested batch tool depth exceeded (${MAX_BATCH_DEPTH}).`,
        });
      }
      const calls =
        input && typeof input === "object"
          ? (input as { tool_calls?: unknown }).tool_calls
          : undefined;
      if (Array.isArray(calls)) {
        for (const call of calls) {
          if (!call || typeof call !== "object") continue;
          const nested = call as { tool?: unknown; parameters?: unknown };
          if (typeof nested.tool === "string") {
            await enforceSingleTool(nested.tool, nested.parameters, meta, depth + 1);
          }
        }
      }
      return;
    }

    const blockedSearchSet = new Set(cfg.websearch.blockedTools);
    if (blockedSearchSet.has(toolName) && cfg.websearch.mode !== "allow") {
      const query = extractSearchQuery(input);
      if (cfg.websearch.mode === "block") {
        appendAuditLog(rt.getAuditLogPath(), {
          category: "websearch",
          outcome: "blocked",
          target: `${toolName}: ${query || "(no query)"}`,
          reason: "Blocked by Leak Guard websearch policy",
        });
        throw new ToolError({
          message: `Leak Guard: "${toolName}" is blocked to prevent sending code or queries to external search providers.`,
        });
      }
      if (cfg.llmGuard.secretScan !== "off" && query) {
        blockIfSecrets(query, cfg, {
          category: "websearch",
          target: `${toolName}: [query redacted]`,
          reasonPrefix: "Detected secrets in search query",
          errorPrefix: `Leak Guard: blocked "${toolName}" query containing potential secrets`,
          useToolError: true,
        });
      }
      if (cfg.websearch.mode === "prompt") {
        await ctx.permission.assert({
          sessionID: meta.sessionID as never,
          action: "leak_guard.websearch",
          resources: [query || toolName],
          metadata: { tool: toolName, query },
        });
        appendAuditLog(rt.getAuditLogPath(), {
          category: "websearch",
          outcome: "allowed",
          target: `${toolName}: ${query || "(no query)"}`,
          reason: "Approved by user prompt",
        });
      }
    }

    if (toolName === "webfetch" && cfg.webfetch.mode !== "allow") {
      const url = extractUrlFromInput(input);
      if (cfg.llmGuard.secretScan !== "off" && url) {
        blockIfSecrets(url, cfg, {
          category: "webfetch",
          target: url,
          reasonPrefix: "Detected secrets in webfetch URL",
          errorPrefix: "Leak Guard: blocked webfetch URL containing potential secrets",
          useToolError: true,
        });
      }
      const check = validateUrlTarget(url, cfg.webfetch);
      if (!check.ok) {
        appendAuditLog(rt.getAuditLogPath(), {
          category: "webfetch",
          outcome: "blocked",
          target: url || "(empty)",
          reason: check.reason ?? "Blocked by webfetch policy",
        });
        throw new ToolError({
          message: `Leak Guard: ${check.reason ?? "webfetch blocked."}`,
        });
      }
    }
  };

  registrations.push(
    await ctx.tool.hook("execute.before", async (event) => {
      if (!rt.getConfig().enabled) return;
      await enforceSingleTool(event.tool, event.input, event);
    }),
  );

  // 8. Push notification hook: block or redact outbound push payloads
  registrations.push(
    await ctx.experimental.push.hook("send", async (event) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled || cfg.push.mode === "allow") return;

      if (cfg.push.mode === "block") {
        event.skip = true;
        appendAuditLog(rt.getAuditLogPath(), {
          category: "push",
          outcome: "blocked",
          target: `${event.type}:${event.id}`,
          reason: "Push notification suppressed by Leak Guard",
        });
        return;
      }

      if (cfg.push.mode === "redact") {
        event.title = redactSecrets(event.title, cfg.llmGuard.customPatterns).redacted;
        event.body = redactSecrets(event.body, cfg.llmGuard.customPatterns).redacted;
        // redactPushData returns unknown because it rebuilds arbitrary JSON; the
        // result keeps event.data's shape (strings stay strings, containers stay
        // containers), so casting it back to the event's own type is sound.
        event.data = redactPushData(event.data, cfg.llmGuard.customPatterns) as typeof event.data;
        appendAuditLog(rt.getAuditLogPath(), {
          category: "push",
          outcome: "redacted",
          target: `${event.type}:${event.id}`,
          reason: "Push notification scrubbed for secrets",
        });
      }
    }),
  );

  // 9. Session LLM hooks: baseURL validation + outbound secret scanning
  registrations.push(
    await ctx.session.hook("model.request", async (event) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled) return;
      if (!cfg.llmGuard.localOnly) return;

      const baseUrl = event.baseURL ?? "";
      const configuredServers = getRuntimeConfiguredServers(rt);
      if (!baseUrl || !isLlmEndpointAllowed(baseUrl, cfg, configuredServers)) {
        appendAuditLog(rt.getAuditLogPath(), {
          category: "llm-guard",
          outcome: "blocked",
          target: `${event.model.providerID} (${baseUrl || "(empty)"})`,
          reason: "LLM baseURL blocked by localOnly / allowedBaseUrls policy",
        });
        throw new Error(
          `Leak Guard: LLM request to "${baseUrl || "(empty)"}" blocked (localOnly / allowedBaseUrls policy).`,
        );
      }
    }),
  );

  // WebSocket model connections bypass the HTTP hooks; guard both handshake URL and outbound frames.
  registrations.push(
    await ctx.session.hook("experimental.ws.handshake", async (event) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled) return;
      if (!cfg.llmGuard.localOnly) return;

      const configuredServers = getRuntimeConfiguredServers(rt);
      if (!isLlmEndpointAllowed(event.url, cfg, configuredServers, { allowWsEquivalentForConfigured: true })) {
        appendAuditLog(rt.getAuditLogPath(), {
          category: "llm-guard",
          outcome: "blocked",
          target: event.url,
          reason: "WebSocket model connection blocked by localOnly / allowedBaseUrls policy",
        });
        throw new Error(
          `Leak Guard: WebSocket model connection to "${event.url}" blocked (localOnly / allowedBaseUrls policy).`,
        );
      }
    }),
  );

  registrations.push(
    await ctx.session.hook("experimental.ws.send", async (event) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled || cfg.llmGuard.secretScan === "off") return;
      if (!event.frame) return;

      if (cfg.llmGuard.secretScan === "block") {
        blockIfSecrets(event.frame, cfg, {
          category: "llm-guard",
          target: `${event.model.providerID}/${event.model.id}`,
          reasonPrefix: "Detected secrets in outbound WebSocket frame",
          errorPrefix: "Leak Guard: blocked outbound WebSocket LLM frame containing potential secrets",
        });
      } else if (cfg.llmGuard.secretScan === "redact") {
        const { redacted, matches } = redactSecrets(event.frame, cfg.llmGuard.customPatterns);
        if (matches.length > 0) {
          event.frame = redacted;
          appendAuditLog(rt.getAuditLogPath(), {
            category: "llm-guard",
            outcome: "redacted",
            target: `${event.model.providerID}/${event.model.id}`,
            reason: `Redacted ${matches.length} secret(s) in WebSocket frame: ${matches.map((m) => m.name).join(", ")}`,
          });
        }
      }
    }),
  );

  registrations.push(
    await ctx.session.hook("http.request", async (event) => {
      const cfg = rt.getConfig();
      if (!cfg.enabled) return;

      if (cfg.llmGuard.localOnly) {
        const reqUrl = event.request.url;
        const configuredServers = getRuntimeConfiguredServers(rt);
        if (!isLlmEndpointAllowed(reqUrl, cfg, configuredServers)) {
          appendAuditLog(rt.getAuditLogPath(), {
            category: "llm-guard",
            outcome: "blocked",
            target: reqUrl,
            reason: "LLM HTTP request URL blocked by localOnly / allowedBaseUrls policy",
          });
          throw new Error(`Leak Guard: outbound LLM HTTP request to "${reqUrl}" blocked.`);
        }
      }

      if (cfg.llmGuard.secretScan === "off") return;
      if (!event.request.body) return;

      // A compressed body cannot be scanned or redacted as text; fail closed instead
      // of forwarding an unscanned payload.
      const encoding = event.request.headers.get("content-encoding");
      if (encoding && encoding !== "identity") {
        appendAuditLog(rt.getAuditLogPath(), {
          category: "llm-guard",
          outcome: "blocked",
          target: `${event.model.providerID}/${event.model.id}`,
          reason: `Compressed request body (content-encoding: ${encoding}) cannot be scanned`,
        });
        throw new Error(
          `Leak Guard: cannot scan compressed LLM request body (content-encoding: ${encoding}); refusing to forward an unscanned payload.`,
        );
      }

      const cloned = event.request.clone();
      const bodyText = await cloned.text();
      if (!bodyText) return;

      if (cfg.llmGuard.secretScan === "block") {
        blockIfSecrets(bodyText, cfg, {
          category: "llm-guard",
          target: `${event.model.providerID}/${event.model.id}`,
          reasonPrefix: "Detected secrets in LLM payload",
          errorPrefix: "Leak Guard: blocked outbound LLM request containing potential secrets",
        });
      } else if (cfg.llmGuard.secretScan === "redact") {
        const { redacted, matches } = redactSecrets(bodyText, cfg.llmGuard.customPatterns);
        if (matches.length > 0) {
          const nextHeaders = new Headers(event.request.headers);
          nextHeaders.delete("content-length");
          event.request = new Request(event.request.url, {
            method: event.request.method,
            headers: nextHeaders,
            body: redacted,
          });
          appendAuditLog(rt.getAuditLogPath(), {
            category: "llm-guard",
            outcome: "redacted",
            target: `${event.model.providerID}/${event.model.id}`,
            reason: `Redacted ${matches.length} secret(s): ${matches.map((m) => m.name).join(", ")}`,
          });
        }
      }
    }),
  );

  // 9b. AI SDK language hook: covers stateless experimental.generate / direct doGenerate & doStream calls
  if (ctx.aisdk?.hook) {
    const wrappedLanguages = new WeakSet<object>();
    const scanOrRedactPrompt = (
      prompt: unknown,
      target: string,
      cfg: LeakGuardConfig,
    ): unknown => {
      if (!cfg.enabled || cfg.llmGuard.secretScan === "off" || prompt === undefined) return prompt;
      let serialized = "";
      try {
        serialized = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
      } catch {
        serialized = "";
      }
      if (!serialized) return prompt;

      if (cfg.llmGuard.secretScan === "block") {
        blockIfSecrets(serialized, cfg, {
          category: "llm-guard",
          target,
          reasonPrefix: "Detected secrets in AI SDK prompt",
          errorPrefix: "Leak Guard: blocked AI SDK model call containing potential secrets",
          useToolError: false,
        });
        return prompt;
      }

      if (cfg.llmGuard.secretScan === "redact") {
        const matches = scanTextForSecrets(serialized, cfg.llmGuard.customPatterns);
        if (matches.length > 0) {
          appendAuditLog(rt.getAuditLogPath(), {
            category: "llm-guard",
            outcome: "redacted",
            target,
            reason: `Redacted ${matches.length} secret(s) in AI SDK prompt: ${matches.map((m) => m.name).join(", ")}`,
          });
          return redactPushData(prompt, cfg.llmGuard.customPatterns);
        }
      }
      return prompt;
    };

    registrations.push(
      await ctx.aisdk.hook("language", async (event) => {
        const lang = event.language as
          | (Record<string, unknown> & {
              doGenerate?: (options: Record<string, unknown>) => PromiseLike<unknown>;
              doStream?: (options: Record<string, unknown>) => PromiseLike<unknown>;
            })
          | undefined;
        if (!lang || typeof lang !== "object" || wrappedLanguages.has(lang)) return;
        wrappedLanguages.add(lang);

        const target = `${event.model.providerID}/${event.model.id}`;
        const origGenerate = typeof lang.doGenerate === "function" ? lang.doGenerate.bind(lang) : undefined;
        const origStream = typeof lang.doStream === "function" ? lang.doStream.bind(lang) : undefined;

        if (origGenerate) {
          lang.doGenerate = async (options: Record<string, unknown>) => {
            const cfg = rt.getConfig();
            const nextPrompt = scanOrRedactPrompt(options?.prompt, target, cfg);
            const nextOptions =
              nextPrompt !== options?.prompt ? { ...options, prompt: nextPrompt } : options;
            return origGenerate(nextOptions);
          };
        }
        if (origStream) {
          lang.doStream = async (options: Record<string, unknown>) => {
            const cfg = rt.getConfig();
            const nextPrompt = scanOrRedactPrompt(options?.prompt, target, cfg);
            const nextOptions =
              nextPrompt !== options?.prompt ? { ...options, prompt: nextPrompt } : options;
            return origStream(nextOptions);
          };
        }
      }),
    );
  }

  // 10. Slash commands (/leak-audit, /leak-lockdown, /leak-log)
  registrations.push(
    await ctx.command.transform((editor) => {
      editor.add({
        name: "leak-audit",
        description: "Audit opencode.json and Leak Guard protection status",
        execute: async () => {
          const report = auditOpenCodeConfigs(rt.getOpenCodeGlobalPath(), rt.getOpenCodeProjectPath());
          const lines = [
            `Leak Guard Audit: ${report.highCount} high, ${report.mediumCount} medium, ${report.infoCount} info`,
            ...report.findings.map((f) => `- [${f.severity.toUpperCase()}] ${f.key}: ${f.message}`),
          ];
          await rt.notify(
            lines.slice(0, 6).join("\n"),
            report.highCount > 0 ? "warning" : "success",
          );
        },
      });

      editor.add({
        name: "leak-lockdown",
        description: "Apply maximum lockdown preset and harden opencode.json",
        execute: async () => {
          const next = applyPresetToConfig(rt.getConfig(), "lockdown");
          if (next) {
            saveLeakGuardConfig(rt.getGlobalConfigPath(), next);
            await rt.setConfig(next);
          }
          const result = applyHardenedOpenCodeConfig(
            rt.getOpenCodeGlobalPath(),
            rt.getOpenCodeProjectPath(),
          );
          await rt.reloadAll();
          await rt.notify(
            result.changed
              ? "Lockdown preset active and opencode.json hardened (restart OpenCode to apply static config keys)."
              : "Lockdown preset active; opencode.json was already hardened.",
            "success",
          );
        },
      });

      editor.add({
        name: "leak-log",
        description: "Show recent Leak Guard activity log entries (optional: blocked | redacted | clear)",
        execute: async (invocation) => {
          const promptText = extractPromptText(invocation?.prompt).toLowerCase().trim();
          const tokens = promptText ? promptText.split(/\s+/) : [];
          // Only the exact "clear" command wipes the log; prose mentioning "clear" must not.
          if (promptText === "clear") {
            clearAuditLogs(rt.getAuditLogPath());
            await rt.notify("Cleared Leak Guard activity log.", "info");
            return;
          }
          const filter = tokens.includes("blocked")
            ? "blocked"
            : tokens.includes("redacted")
              ? "redacted"
              : "all";
          const logs = readAuditLogs(rt.getAuditLogPath(), filter, 8);
          if (logs.entries.length === 0) {
            await rt.notify("Leak Guard activity log is empty.", "info");
            return;
          }
          await rt.notify(logs.entries.map(formatAuditLogEntry).join("\n"), "info");
        },
      });
    }),
  );

  return registrations;
}
