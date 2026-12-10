import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createDefaultConfig } from "../src/config.js";
import { registerLeakGuardHooks } from "../src/hooks.js";
import {
  areConfiguredInferenceServersEqual,
  extractInferenceServersFromOpenCodeData,
  loadConfiguredInferenceServers,
  normalizeInferenceBaseUrl,
} from "../src/inference-servers.js";
import { createLeakGuardPlugin } from "../src/plugin.js";
import type { LeakGuardStatusPayload } from "../src/rpc.js";

test("normalizeInferenceBaseUrl normalizes bare host:port and rejects invalid URLs", () => {
  assert.equal(normalizeInferenceBaseUrl("http://192.168.1.50:11434/v1"), "http://192.168.1.50:11434/v1");
  assert.equal(normalizeInferenceBaseUrl("https://nas.local:8080"), "https://nas.local:8080");
  assert.equal(normalizeInferenceBaseUrl("ws://10.0.0.5:8000/ws"), "ws://10.0.0.5:8000/ws");
  assert.equal(normalizeInferenceBaseUrl("192.168.1.50:11434"), "http://192.168.1.50:11434");
  assert.equal(normalizeInferenceBaseUrl("192.168.1.50:11434/v1"), "http://192.168.1.50:11434/v1");
  assert.equal(normalizeInferenceBaseUrl("[::1]:11434"), "http://[::1]:11434");
  assert.equal(normalizeInferenceBaseUrl(""), undefined);
  assert.equal(normalizeInferenceBaseUrl("ftp://192.168.1.50:21"), undefined);
  assert.equal(normalizeInferenceBaseUrl("http://bad host:11434"), undefined);
});

test("extractInferenceServersFromOpenCodeData extracts local/LAN/custom providers and skips plain cloud providers", () => {
  const extracted = extractInferenceServersFromOpenCodeData({
    model: "ollama/llama3.2",
    provider: {
      anthropic: {
        options: { timeout: 60000 },
      },
      openai: {
        options: { baseURL: "http://192.168.1.50:11434/v1" },
      },
      "homelab-vllm": {
        settings: { baseURL: "10.0.0.12:8000/v1" },
      },
      "disabled-llm": {
        disabled: true,
        options: { baseURL: "http://10.0.0.99:8000/v1" },
      },
    },
    providers: {
      lmstudio: {
        url: "http://192.168.1.60:1234/v1",
        models: {
          qwen: { options: { baseURL: "http://192.168.1.61:1234/v1" } },
        },
      },
    },
  });

  assert.deepEqual(extracted.providerIds, ["openai", "homelab-vllm", "lmstudio", "ollama"]);
  assert.deepEqual(extracted.baseUrls, [
    "http://192.168.1.50:11434/v1",
    "http://10.0.0.12:8000/v1",
    "http://192.168.1.60:1234/v1",
    "http://192.168.1.61:1234/v1",
  ]);
  assert.equal(areConfiguredInferenceServersEqual(extracted, { ...extracted }), true);
});

test("loadConfiguredInferenceServers merges global and project opencode configs", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-infer-load-"));
  try {
    const globalPath = join(root, "global-opencode.json");
    const projectPath = join(root, "project-opencode.jsonc");
    writeFileSync(
      globalPath,
      JSON.stringify({
        provider: {
          ollama: { options: { baseURL: "http://192.168.1.50:11434/v1" } },
        },
      }),
    );
    writeFileSync(
      projectPath,
      `{
        // Project-specific inference server
        "providers": {
          "project-vllm": { "settings": { "baseURL": "http://10.0.0.5:8000/v1" } },
        },
      }`,
    );

    const loaded = loadConfiguredInferenceServers(globalPath, projectPath);
    assert.deepEqual(loaded.providerIds, ["ollama", "project-vllm"]);
    assert.deepEqual(loaded.baseUrls, [
      "http://192.168.1.50:11434/v1",
      "http://10.0.0.5:8000/v1",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hooks keep configured LAN inference servers accessible under Balanced and Lockdown presets", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-infer-hooks-"));
  try {
    const globalOpenCode = join(root, "opencode.json");
    writeFileSync(
      globalOpenCode,
      JSON.stringify({
        provider: {
          "lan-ollama": {
            options: { baseURL: "http://192.168.1.50:11434/v1" },
          },
        },
      }),
    );

    const cfg = createDefaultConfig();
    cfg.integrations = {
      mode: "block",
      allowedIds: [],
      disabledIds: [],
      connectDisabledIds: [],
      disabledConnectMethods: [],
    };
    cfg.llmGuard.localOnly = true;
    cfg.llmGuard.allowedProviders = ["ollama"];

    let integrationTransform:
      | ((editor: { list: () => Array<{ id: string }>; remove: (id: string) => void }) => void)
      | undefined;
    let providerTransform:
      | ((editor: {
          list: () => Array<{ provider: { id: string; settings?: Record<string, unknown> } }>;
          remove: (id: string) => void;
        }) => void)
      | undefined;
    const sessionHooks: Record<string, (e: unknown) => Promise<void>> = {};

    await registerLeakGuardHooks(
      {
        websearch: { transform: async () => {} },
        tool: { transform: async () => {}, hook: async () => {} },
        reference: { transform: async () => {} },
        integration: {
          transform: async (fn: NonNullable<typeof integrationTransform>) => {
            integrationTransform = fn;
          },
        },
        skill: { transform: async () => {} },
        provider: {
          transform: async (fn: NonNullable<typeof providerTransform>) => {
            providerTransform = fn;
          },
        },
        experimental: { push: { hook: async () => {} } },
        session: {
          hook: async (name: string, fn: (e: unknown) => Promise<void>) => {
            sessionHooks[name] = fn;
          },
        },
        command: { transform: async () => {} },
      } as never,
      {
        getConfig: () => cfg,
        setConfig: async () => {},
        getAuditLogPath: () => join(root, "audit.jsonl"),
        getOpenCodeGlobalPath: () => globalOpenCode,
        getOpenCodeProjectPath: () => join(root, "proj-opencode.json"),
        getGlobalConfigPath: () => join(root, "leak-guard.json"),
        reloadAll: async () => {},
        notify: async () => {},
      },
    );

    // 1. Even with localOnly=false & integrations.mode="block" (Balanced preset), configured lan-ollama stays!
    cfg.llmGuard.localOnly = false;
    const removedBalanced: string[] = [];
    integrationTransform!({
      list: () => [{ id: "lan-ollama" }, { id: "github" }],
      remove: (id) => removedBalanced.push(id),
    });
    assert.deepEqual(removedBalanced, ["github"]);

    // 2. Under localOnly=true (Lockdown), lan-ollama provider and its LAN IP:port remain allowed.
    cfg.llmGuard.localOnly = true;
    const removedProviders: string[] = [];
    providerTransform!({
      list: () => [
        { provider: { id: "lan-ollama", settings: {} } },
        { provider: { id: "anthropic", settings: {} } },
      ],
      remove: (id) => removedProviders.push(id),
    });
    assert.deepEqual(removedProviders, ["anthropic"]);

    await sessionHooks["model.request"]({
      model: { providerID: "lan-ollama" },
      baseURL: "http://192.168.1.50:11434/v1",
    });
    await sessionHooks["http.request"]({
      model: { providerID: "lan-ollama", id: "llama3" },
      request: new Request("http://192.168.1.50:11434/v1/chat/completions", { method: "POST" }),
    });
    await sessionHooks["experimental.ws.handshake"]({
      url: "ws://192.168.1.50:11434/v1/realtime",
    });

    // Unconfigured cloud endpoint is still blocked.
    await assert.rejects(
      () =>
        sessionHooks["model.request"]({
          model: { providerID: "openai" },
          baseURL: "https://api.openai.com/v1",
        }),
      /blocked/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("plugin auto-discovers opencode.json servers on startup and reloads on config.updated", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-infer-plugin-"));
  const xdgConfig = join(root, "xdg");
  const projectDir = join(root, "project");
  const openCodeDir = join(xdgConfig, "opencode");

  try {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(openCodeDir, { recursive: true });
    mkdirSync(projectDir, { recursive: true });

    const globalOpenCodePath = join(openCodeDir, "opencode.json");
    writeFileSync(
      globalOpenCodePath,
      JSON.stringify({
        provider: {
          "home-ollama": { options: { baseURL: "http://192.168.1.50:11434/v1" } },
        },
      }),
    );

    let providerReloads = 0;
    let integrationReloads = 0;
    let pushConfigUpdated: (() => void) | undefined;
    let rpcHandlers: Record<string, (input?: unknown) => Promise<unknown>> = {};

    const plugin = createLeakGuardPlugin({ env: { ...process.env, XDG_CONFIG_HOME: xdgConfig } });
    const cleanup = await plugin.setup({
      app: {},
      location: { directory: projectDir },
      options: {},
      plugin: { list: async () => ({ data: [] }) },
      websearch: { transform: async () => undefined, reload: async () => {} },
      tool: { transform: async () => undefined, hook: async () => undefined, reload: async () => {} },
      reference: { transform: async () => undefined, reload: async () => {} },
      integration: {
        transform: async () => undefined,
        reload: async () => {
          integrationReloads++;
        },
      },
      skill: { transform: async () => undefined, reload: async () => {} },
      provider: {
        transform: async () => undefined,
        reload: async () => {
          providerReloads++;
        },
      },
      command: { transform: async () => undefined, reload: async () => {} },
      experimental: { push: { hook: async () => undefined } },
      session: { hook: async () => undefined },
      event: {
        subscribe: () => ({
          async *[Symbol.asyncIterator]() {
            await new Promise<void>((resolve) => {
              pushConfigUpdated = resolve;
            });
            yield { type: "config.updated" };
          },
        }),
      },
      rpc: {
        register: async (_schema: unknown, handlers: typeof rpcHandlers) => {
          rpcHandlers = handlers;
          return { unregister: async () => {} };
        },
      },
    } as never);

    try {
      const initial = (await rpcHandlers.status({})) as LeakGuardStatusPayload;
      assert.deepEqual(initial.configuredInferenceServers, {
        providerIds: ["home-ollama"],
        baseUrls: ["http://192.168.1.50:11434/v1"],
      });

      // Update opencode.json with a second server and fire config.updated event.
      writeFileSync(
        globalOpenCodePath,
        JSON.stringify({
          provider: {
            "home-ollama": { options: { baseURL: "http://192.168.1.50:11434/v1" } },
            "lan-vllm": { settings: { baseURL: "10.0.0.8:8000/v1" } },
          },
        }),
      );
      pushConfigUpdated?.();
      await new Promise((r) => setTimeout(r, 30));

      const updated = (await rpcHandlers.status({})) as LeakGuardStatusPayload;
      assert.deepEqual(updated.configuredInferenceServers, {
        providerIds: ["home-ollama", "lan-vllm"],
        baseUrls: ["http://192.168.1.50:11434/v1", "http://10.0.0.8:8000/v1"],
      });
      assert.ok(providerReloads >= 1);
      assert.ok(integrationReloads >= 1);
    } finally {
      if (typeof cleanup === "function") {
        await cleanup();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
