import { define as defineTuiPlugin } from "@opencode/plugin/tui/plugin";
import type { ToastVariant } from "@opencode/plugin/tui/context";

import { formatAuditLogEntry } from "./audit-log.js";
import { PRESETS } from "./config.js";
import {
  formatRpcError,
  getOutdatedPlugins,
  LeakGuardRpc,
  type LeakGuardActionResult,
  type LeakGuardLogsPayload,
  type LeakGuardStatusPayload,
} from "./rpc.js";

function showToast(
  toast: { show: (opts: { variant?: ToastVariant; title?: string; message: string }) => void },
  variant: ToastVariant,
  message: string,
) {
  toast.show({ variant, title: "Leak Guard", message });
}

export default defineTuiPlugin({
  id: "opencode-leak-guard",
  async setup(context) {
    const rpc = context.client.rpc(LeakGuardRpc as never) as unknown as Record<
      string,
      (input: unknown) => Promise<unknown>
    >;

    async function fetchStatus(): Promise<LeakGuardStatusPayload> {
      return (await rpc.status({})) as LeakGuardStatusPayload;
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "leak-guard.status",
          title: "Leak Guard: Show status & config audit",
          description: "Inspect active protections and opencode.json audit findings",
          group: "Leak Guard",
          palette: true,
          run: async () => {
            try {
              const status = await fetchStatus();
              const cfg = status.config;
              const lines = [
                `Enabled: ${status.enabled ? "YES" : "NO"} (preset: ${cfg.preset ?? "custom"})`,
                `WebSearch: ${cfg.websearch.mode} | WebFetch: ${cfg.webfetch.mode}`,
                `References: ${cfg.references.mode} | Off integrations: ${cfg.integrations.disabledIds.length} | Off MCP servers: ${cfg.mcp.disabledIds.length} | Push: ${cfg.push.mode}`,
                `LLM Guard: secretScan=${cfg.llmGuard.secretScan}, localOnly=${cfg.llmGuard.localOnly}`,
                `Config: ${status.configPath}`,
                "",
                `Companion Sandboxes:`,
                ...(status.companions ?? []).map((c) => {
                  const state = c.failedError
                    ? `FAILED (${c.failedError})`
                    : c.pendingRestart
                      ? "installed (restart OpenCode)"
                      : c.installed
                        ? "installed"
                        : "NOT INSTALLED — strongly recommended";
                  return `- ${c.title}: ${state}`;
                }),
                "",
                `opencode.json Audit: ${status.audit.highCount} high, ${status.audit.mediumCount} medium, ${status.audit.infoCount} info`,
                ...status.audit.findings.map(
                  (f) => `- [${f.severity.toUpperCase()}] ${f.key}: ${f.message}`,
                ),
              ];
              await context.ui.dialog.alert({
                title: "Leak Guard Status & Audit",
                message: lines.join("\n"),
              });
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "leak-guard.install-companions",
          title: "Leak Guard: Install companion sandbox plugins",
          description: "Strongly recommended: install opencode-sandbox and opencode-mcp-sandbox",
          group: "Leak Guard",
          palette: true,
          run: async () => {
            try {
              const status = await fetchStatus();
              const missing = (status.companions ?? []).filter((c) => !c.installed);
              if (missing.length === 0) {
                showToast(context.ui.toast, "success", "Both companion sandbox plugins are already installed.");
                return;
              }
              const options = [
                ...(missing.length > 1
                  ? [
                      {
                        title: "Install both (opencode-sandbox + opencode-mcp-sandbox)",
                        value: "all",
                        description:
                          "Strongly recommended: enforces file, shell, and MCP process boundaries over what the agent can and cannot do.",
                      },
                    ]
                  : []),
                ...missing.map((c) => ({
                  title: `Install ${c.title} (${c.packageName})`,
                  value: c.id,
                  description: c.recommendation,
                })),
              ];
              const choice = await context.ui.dialog.select<string>({
                title: "Install Companion Sandbox Plugins",
                placeholder: "Choose a companion plugin to install",
                options,
              });
              if (!choice) return;
              const res = (await rpc.installCompanion({
                id: choice as "opencode-sandbox" | "opencode-mcp-sandbox" | "all",
              })) as LeakGuardActionResult;
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "leak-guard.update-plugins",
          title: "Leak Guard: Check & update security plugins",
          description: "Check npm for updates and update opencode-leak-guard and companion plugins",
          group: "Leak Guard",
          palette: true,
          run: async () => {
            try {
              const status = (await rpc.checkUpdates({})) as LeakGuardStatusPayload;
              const candidates = getOutdatedPlugins(status);
              if (candidates.length === 0) {
                showToast(context.ui.toast, "info", "All installed security plugins are up to date.");
                return;
              }
              const options = [
                ...(candidates.length > 1
                  ? [
                      {
                        title: `Update all (${candidates.length} outdated)`,
                        value: "all",
                        description: candidates.map((c) => `${c.title} -> v${c.latestVersion}`).join(", "),
                      },
                    ]
                  : []),
                ...candidates.map((c) => ({
                  title: `Update ${c.title} (${c.installedVersion ?? "?"} -> v${c.latestVersion})`,
                  value: c.id,
                  description: c.packageName,
                })),
              ];
              const choice = await context.ui.dialog.select<string>({
                title: "Update Security Plugins",
                placeholder: "Choose a plugin to update",
                options,
              });
              if (!choice) return;
              const res = (await rpc.updatePlugin({ id: choice })) as LeakGuardActionResult;
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "leak-guard.harden-opencode",
          title: "Leak Guard: Harden opencode.json",
          description: "Apply recommended websearch, share, update, automations, and policy settings",
          group: "Leak Guard",
          palette: true,
          run: async () => {
            try {
              const res = (await rpc.applyHardening({})) as LeakGuardActionResult;
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "leak-guard.preset",
          title: "Leak Guard: Switch preset",
          description: "Choose between Balanced, Maximum Lockdown, or Audit Only",
          group: "Leak Guard",
          palette: true,
          run: async () => {
            try {
              const preset = await context.ui.dialog.select<string>({
                title: "Select Leak Guard Preset",
                placeholder: "Choose a preset",
                options: PRESETS.map((p) => ({
                  title: p.name,
                  value: p.id,
                  description: p.description,
                })),
              });
              if (!preset) return;
              const res = (await rpc.applyPreset({ preset: preset as "lockdown" | "balanced" | "audit-only" })) as LeakGuardActionResult;
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "leak-guard.toggle",
          title: "Leak Guard: Toggle protection",
          description: "Turn Leak Guard runtime hooks on or off",
          group: "Leak Guard",
          palette: true,
          run: async () => {
            try {
              const status = await fetchStatus();
              const res = (await rpc.setEnabled({ enabled: !status.enabled })) as LeakGuardActionResult;
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "leak-guard.logs",
          title: "Leak Guard: View activity log",
          description: "Show recent blocked and redacted events",
          group: "Leak Guard",
          palette: true,
          run: async () => {
            try {
              const logs = (await rpc.logs({ filter: "all" })) as LeakGuardLogsPayload;
              const msg =
                logs.entries.length === 0
                  ? `No log entries yet (${logs.logPath}).`
                  : logs.entries.slice(0, 30).map(formatAuditLogEntry).join("\n");
              await context.ui.dialog.alert({
                title: `Leak Guard Activity Log (${logs.blockedCount} blocked, ${logs.redactedCount} redacted)`,
                message: msg,
              });
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
      ],
    }));
  },
});
