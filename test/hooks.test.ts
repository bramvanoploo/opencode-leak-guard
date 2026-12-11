import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readAuditLogs } from "../src/audit-log.js";
import { createDefaultConfig } from "../src/config.js";
import { registerLeakGuardHooks } from "../src/hooks.js";
import * as mcpSandbox from "../src/mcp-sandbox.js";

test("registerLeakGuardHooks blocks websearch, push, remote references, and LLM secrets", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-"));
  const auditLogPath = join(root, "audit.jsonl");

  try {
    const cfg = createDefaultConfig();
    // Exercise the block path explicitly (the balanced default is now prompt/redact/allow).
    cfg.websearch.mode = "block";
    cfg.integrations.disabledIds = ["github"];
    cfg.push.mode = "block";
    cfg.llmGuard.secretScan = "block";
    let websearchDefault: unknown = "opencode";
    const removedTools: string[] = [];
    const removedRefs: string[] = [];
    const removedIntegrations: string[] = [];
    const toolHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const pushHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const sessionHooks: Record<string, (ev: unknown) => Promise<void>> = {};

    const mockCtx = {
      websearch: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            default: {
              get: () => websearchDefault,
              set: (v: unknown) => {
                websearchDefault = v;
              },
            },
          });
        },
      },
      tool: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            remove: (id: string) => removedTools.push(id),
            update: () => {},
          });
        },
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          toolHooks[name] = cb;
        },
      },
      reference: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            list: () => [
              ["remote-docs", { type: "git", url: "https://github.com/org/repo.git" }],
              ["local-docs", { type: "local", path: "/tmp/docs" }],
            ],
            remove: (id: string) => removedRefs.push(id),
          });
        },
      },
      integration: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            list: () => [{ id: "github" }],
            remove: (id: string) => removedIntegrations.push(id),
          });
        },
      },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: {
        push: {
          hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
            pushHooks[name] = cb;
          },
        },
      },
      session: {
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          sessionHooks[name] = cb;
        },
      },
      command: { transform: async () => {} },
      permission: { assert: async () => {} },
    };

    await registerLeakGuardHooks(mockCtx as never, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "project.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async () => {},
    });

    assert.equal(websearchDefault, false);
    assert.deepEqual(removedTools, ["websearch", "codesearch"]);
    assert.deepEqual(removedRefs, ["remote-docs"]);
    assert.deepEqual(removedIntegrations, ["github"]);

    // websearch inside batch is blocked
    await assert.rejects(
      () =>
        toolHooks["execute.before"]({
          tool: "batch",
          sessionID: "s1",
          messageID: "m1",
          id: "c1",
          input: { tool_calls: [{ tool: "websearch", parameters: { query: "secret code" } }] },
        }),
      /blocked/i,
    );

    // push notification is suppressed
    const pushEvent = {
      id: "p1",
      type: "turn",
      sessionID: "s1",
      directory: root,
      time: Date.now(),
      attention: false,
      data: {},
      title: "Done",
      body: "Summary",
      skip: false,
    };
    await pushHooks["send"](pushEvent);
    assert.equal(pushEvent.skip, true);

    // LLM http.request with secret is blocked
    await assert.rejects(
      () =>
        sessionHooks["http.request"]({
          sessionID: "s1",
          agent: "default",
          model: { providerID: "anthropic", id: "claude" },
          kind: "primary",
          request: new Request("https://api.anthropic.com/v1/messages", {
            method: "POST",
            body: JSON.stringify({ prompt: "AKIAIOSFODNN7EXAMPLE" }),
          }),
        }),
      /potential secrets/i,
    );

    const logs = readAuditLogs(auditLogPath, "blocked");
    assert.ok(logs.blockedCount >= 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("registerLeakGuardHooks covers prompt, allowlists, redact, localOnly, and slash commands", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-full-"));
  const auditLogPath = join(root, "audit.jsonl");
  const openCodeGlobalPath = join(root, "opencode.json");
  const leakGuardGlobalPath = join(root, "leak-guard.json");

  try {
    let cfg = createDefaultConfig();
    cfg.websearch.mode = "prompt";
    cfg.references = { mode: "allowlist", allowedUrls: ["https://github.com/trusted/"] };
    cfg.integrations = {
      disabledIds: ["evil-int"],
      connectDisabledIds: [],
      disabledConnectMethods: [],
    };
    cfg.skills = { mode: "allowlist", allowedIds: ["trusted-skill"] };
    cfg.agents.disabledTools = ["dangerous_tool"];
    cfg.push.mode = "redact";
    cfg.llmGuard = {
      secretScan: "redact",
      customPatterns: [],
      localOnly: true,
      allowedProviders: ["ollama"],
      allowedBaseUrls: ["https://allowed.llm.internal"],
    };

    const removedTools: string[] = [];
    const removedRefs: string[] = [];
    const removedIntegrations: string[] = [];
    const removedSkills: string[] = [];
    const removedProviders: string[] = [];
    const permissionAsserts: unknown[] = [];
    const notifications: Array<{ msg: string; variant: string }> = [];
    const commands: Record<string, { execute: (inv: { prompt: unknown }) => Promise<void> }> = {};
    const toolHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const pushHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const sessionHooks: Record<string, (ev: unknown) => Promise<void>> = {};

    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({ remove: (id: string) => removedTools.push(id), update: () => {} });
        },
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          toolHooks[name] = cb;
        },
      },
      reference: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            list: () => [
              ["trusted", { type: "git", url: "https://github.com/trusted/repo.git" }],
              ["untrusted", { type: "git", url: "https://github.com/evil/repo.git" }],
            ],
            remove: (id: string) => removedRefs.push(id),
          });
        },
      },
      integration: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            list: () => [{ id: "trusted-int" }, { id: "evil-int" }],
            remove: (id: string) => removedIntegrations.push(id),
          });
        },
      },
      skill: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            list: () => [{ id: "trusted-skill" }, { id: "evil-skill" }],
            remove: (id: string) => removedSkills.push(id),
          });
        },
      },
      provider: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            list: () => [{ provider: { id: "ollama" } }, { provider: { id: "openai" } }],
            remove: (id: string) => removedProviders.push(id),
          });
        },
      },
      experimental: {
        push: {
          hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
            pushHooks[name] = cb;
          },
        },
      },
      session: {
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          sessionHooks[name] = cb;
        },
      },
      command: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            add: (cmd: { name: string; execute: (inv: { prompt: unknown }) => Promise<void> }) => {
              commands[cmd.name] = cmd;
            },
          });
        },
      },
      permission: {
        assert: async (req: unknown) => {
          permissionAsserts.push(req);
        },
      },
    };

    await registerLeakGuardHooks(mockCtx as never, {
      getConfig: () => cfg,
      setConfig: async (next) => {
        cfg = next;
      },
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => openCodeGlobalPath,
      getOpenCodeProjectPath: () => join(root, "project.json"),
      getGlobalConfigPath: () => leakGuardGlobalPath,
      reloadAll: async () => {},
      notify: async (msg, variant = "info") => {
        notifications.push({ msg, variant });
      },
    });

    assert.deepEqual(removedTools, ["dangerous_tool"]);
    assert.deepEqual(removedRefs, ["untrusted"]);
    assert.deepEqual(removedIntegrations, ["evil-int"]);
    assert.deepEqual(removedSkills, ["evil-skill"]);
    assert.deepEqual(removedProviders, ["openai"]);

    // websearch prompt mode asks permission & logs allowed
    await toolHooks["execute.before"]({
      tool: "websearch",
      sessionID: "s1",
      messageID: "m1",
      id: "c1",
      input: { query: "effect schema" },
    });
    assert.equal(permissionAsserts.length, 1);

    // webfetch private IP is blocked
    await assert.rejects(
      () =>
        toolHooks["execute.before"]({
          tool: "webfetch",
          sessionID: "s1",
          messageID: "m1",
          id: "c2",
          input: { url: "http://127.0.0.1:8080/admin" },
        }),
      /private|loopback/i,
    );

    // push redact mode scrubs secrets
    const pushEvent = {
      id: "p2",
      type: "turn",
      sessionID: "s1",
      directory: root,
      time: Date.now(),
      attention: false,
      data: {},
      title: "Token ghp_1234567890abcdefghijklmnop",
      body: "Done",
      skip: false,
    };
    await pushHooks["send"](pushEvent);
    assert.equal(pushEvent.skip, false);
    assert.ok(pushEvent.title.includes("[REDACTED:github-token]"));

    // session.model.request blocks non-local URL and allows localhost
    await assert.rejects(
      () =>
        sessionHooks["model.request"]({
          model: { providerID: "openai" },
          baseURL: "https://api.openai.com/v1",
        }),
      /blocked/i,
    );
    await sessionHooks["model.request"]({
      model: { providerID: "ollama" },
      baseURL: "http://127.0.0.1:11434/v1",
    });

    // session.http.request blocks non-local URL and redacts secrets on localhost
    await assert.rejects(
      () =>
        sessionHooks["http.request"]({
          model: { providerID: "openai", id: "gpt" },
          request: new Request("https://api.openai.com/v1/chat", { method: "POST", body: "{}" }),
        }),
      /blocked/i,
    );

    const httpEv = {
      model: { providerID: "ollama", id: "qwen" },
      request: new Request("http://127.0.0.1:11434/v1/chat", {
        method: "POST",
        body: JSON.stringify({ prompt: "AKIAIOSFODNN7EXAMPLE" }),
      }),
    };
    await sessionHooks["http.request"](httpEv);
    const rewrittenBody = await httpEv.request.text();
    assert.ok(rewrittenBody.includes("[REDACTED:aws-access-key]"));

    // Slash commands: /leak-audit, /leak-log, /leak-lockdown
    await commands["leak-audit"].execute({ prompt: "" });
    await commands["leak-log"].execute({ prompt: "blocked" });
    await commands["leak-log"].execute({ prompt: "clear" });
    await commands["leak-log"].execute({ prompt: "" });
    await commands["leak-lockdown"].execute({ prompt: "" });
    assert.equal(cfg.preset, "lockdown");
    assert.ok(notifications.some((n) => n.msg.includes("Leak Guard Audit")));
    assert.ok(notifications.some((n) => n.msg.includes("Cleared Leak Guard activity log")));
    assert.ok(notifications.some((n) => n.msg.includes("Lockdown preset active")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hardened hooks block nested batch, prefix-spoofed URLs, empty baseURL, and undefined /leak-log prompt", async () => {
  const root = mkdtempSync(join(tmpdir(), "leak-guard-hooks-harden-"));
  const cfg = createDefaultConfig();
  cfg.websearch.mode = "block"; // the nested-batch assertion needs the blocking search mode
  cfg.llmGuard.localOnly = true;
  cfg.llmGuard.allowedBaseUrls = ["http://localhost:11434/v1"];
  cfg.llmGuard.secretScan = "redact";

  const toolHooks: Record<string, (e: unknown) => Promise<void>> = {};
  const sessionHooks: Record<string, (e: unknown) => Promise<void>> = {};
  const commands: Record<string, { execute: (inv: unknown) => Promise<void> }> = {};

  try {
    await registerLeakGuardHooks(
      {
        websearch: { transform: async () => undefined },
        tool: {
          transform: async () => undefined,
          hook: async (name: string, fn: (e: unknown) => Promise<void>) => {
            toolHooks[name] = fn;
          },
        },
        reference: { transform: async () => undefined },
        integration: { transform: async () => undefined },
        skill: { transform: async () => undefined },
        provider: { transform: async () => undefined },
        experimental: { push: { hook: async () => undefined } },
        session: {
          hook: async (name: string, fn: (e: unknown) => Promise<void>) => {
            sessionHooks[name] = fn;
          },
        },
        command: {
          transform: async (fn: (ed: { add: (c: { name: string; execute: (inv: unknown) => Promise<void> }) => void }) => void) => {
            fn({ add: (c) => { commands[c.name] = c; } });
          },
        },
      } as never,
      {
        getConfig: () => cfg,
        setConfig: async () => undefined,
        getAuditLogPath: () => join(root, "audit.jsonl"),
        getOpenCodeGlobalPath: () => join(root, "opencode.json"),
        getOpenCodeProjectPath: () => join(root, "proj.json"),
        getGlobalConfigPath: () => join(root, "leak-guard.json"),
        reloadAll: async () => undefined,
        notify: async () => undefined,
      },
    );

    // Nested batch should still be blocked
    await assert.rejects(
      () =>
        toolHooks["execute.before"]({
          tool: "batch",
          sessionID: "s1",
          messageID: "m1",
          id: "b1",
          input: {
            tool_calls: [
              {
                tool: "batch",
                parameters: {
                  tool_calls: [{ tool: "websearch", parameters: { query: "secret" } }],
                },
              },
            ],
          },
        }),
      /blocked/i,
    );

    // Prefix-spoofed localhost domain must be blocked
    await assert.rejects(
      () =>
        sessionHooks["model.request"]({
          model: { providerID: "custom" },
          baseURL: "http://localhost.attacker.com/v1",
        }),
      /blocked/i,
    );

    // Empty baseURL must fail closed when localOnly is active
    await assert.rejects(
      () =>
        sessionHooks["model.request"]({
          model: { providerID: "custom" },
          baseURL: "",
        }),
      /blocked/i,
    );

    // Redacted Request must drop stale content-length
    const reqEvent = {
      model: { providerID: "ollama", id: "llama3" },
      request: new Request("http://localhost:11434/v1/chat", {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": "999" },
        body: JSON.stringify({ prompt: "sk-ant-1234567890abcdefghij" }),
      }),
    };
    await sessionHooks["http.request"](reqEvent);
    assert.equal(reqEvent.request.headers.get("content-length"), null);

    // /leak-log with undefined prompt must not throw
    await commands["leak-log"].execute({});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("registerLeakGuardHooks covers wrapper, handshake, push-data, encoding, and log-clear edges", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks2-"));
  const auditLogPath = join(root, "audit.jsonl");

  try {
    const cfg = createDefaultConfig();
    cfg.llmGuard.localOnly = true;
    cfg.llmGuard.allowedBaseUrls = ["http://localhost:11434/v1"];
    cfg.push.mode = "redact";

    const sessionHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const pushHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const toolHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const commands: Record<string, { execute: (ev?: unknown) => unknown }> = {};
    const notifications: string[] = [];
    let originalCalls = 0;
    const wrappedTools: Array<{ execute: (input: unknown, ctx: unknown) => Promise<unknown> }> = [];

    const mockCtx = {
      websearch: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({ default: { get: () => true, set: () => {} } });
        },
      },
      tool: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            remove: () => {},
            update: (_id: string, cb: (tool: { execute?: unknown }) => void) => {
              const tool: { execute: (input: unknown, ctx: unknown) => Promise<unknown> } = {
                execute: async () => {
                  originalCalls++;
                  return "original-ok";
                },
              };
              cb(tool);
              wrappedTools.push(tool);
            },
          });
        },
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          toolHooks[name] = cb;
        },
      },
      reference: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({ list: () => [], remove: () => {} });
        },
      },
      integration: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({ list: () => [], remove: () => {} });
        },
      },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: {
        push: {
          hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
            pushHooks[name] = cb;
          },
        },
      },
      session: {
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          sessionHooks[name] = cb;
        },
      },
      command: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            add: (cmd: unknown) => {
              const entry = cmd as { name: string; execute: (ev?: unknown) => unknown };
              commands[entry.name] = entry;
            },
          });
        },
      },
      permission: { assert: async () => {} },
    };

    await registerLeakGuardHooks(mockCtx as never, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "project.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async (msg: string) => {
        notifications.push(msg);
      },
    });

    // --- webfetch wrapper: the wrapped execute preflights through guardedFetch (#2).
    assert.equal(wrappedTools.length, 1);
    const webfetchTool = wrappedTools[0] as { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
    const originalFetch = globalThis.fetch;

    try {
      // a) Direct private-IP target is blocked before the original execute runs.
      globalThis.fetch = (async () => new Response("ok")) as typeof fetch;
      await assert.rejects(webfetchTool.execute({ url: "http://127.0.0.1:8080/admin" }, {}), /private|loopback/i);
      assert.equal(originalCalls, 0);

      // b) A redirect hop to a metadata IP is blocked: every hop is re-checked (#2).
      globalThis.fetch = (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        })) as typeof fetch;
      await assert.rejects(webfetchTool.execute({ url: "http://93.184.215.74/start" }, {}), /private|loopback/i);
      assert.equal(originalCalls, 0);

      // c) A clean public target passes the preflight and reaches the original execute.
      globalThis.fetch = (async () => new Response("ok")) as typeof fetch;
      const result = await webfetchTool.execute({ url: "http://93.184.215.74/page" }, {});
      assert.equal(result, "original-ok");
      assert.equal(originalCalls, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.ok(readAuditLogs(auditLogPath, "blocked").blockedCount >= 2);

    // --- ws handshake: blocked by localOnly, allowed for local + loopback (#10, #11).
    await assert.rejects(sessionHooks["experimental.ws.handshake"]({ url: "wss://api.openai.com/v1/realtime" }), /blocked/i);
    await sessionHooks["experimental.ws.handshake"]({ url: "http://localhost:11434/v1" });
    await sessionHooks["experimental.ws.handshake"]({ url: "http://127.0.0.2:11434/v1" });
    await sessionHooks["model.request"]({ model: { providerID: "ollama" }, baseURL: "http://127.0.0.2:11434/v1" });

    // --- push data redaction: secrets inside the data payload are scrubbed (#5).
    const pushEvent = {
      type: "alert",
      id: "push-1",
      title: "Leak Guard alert",
      body: "",
      data: {
        message: "found AKIAIOSFODNN7EXAMPLE in code",
        nested: { items: ["ghp_1234567890abcdefghijklmnop"] },
        // String at depth 4: the walker scrubs strings at any depth, even though
        // container recursion stops at the depth cap.
        deep: { l1: { l2: { l3: "ghp_zzz9999888877776666zz" } } },
        count: 2,
      },
    };
    await pushHooks["send"](pushEvent);
    const pushText = JSON.stringify(pushEvent.data);
    assert.ok(pushText.includes("[REDACTED:aws-access-key]"));
    assert.ok(pushText.includes("[REDACTED:github-token]"));
    assert.ok(!pushText.includes("AKIAIOSFODNN7EXAMPLE"));
    assert.ok(!pushText.includes("ghp_1234567890abcdefghijklmnop"));
    assert.ok(!pushText.includes("ghp_zzz9999888877776666zz"));
    assert.equal((pushEvent.data as { count: number }).count, 2);

    // --- content-encoding: compressed bodies are blocked, identity passes (#6).
    await assert.rejects(
      sessionHooks["http.request"]({
        model: { providerID: "ollama", id: "llama3" },
        request: new Request("http://localhost:11434/v1/chat", {
          method: "POST",
          headers: { "content-type": "application/json", "content-encoding": "gzip" },
          body: "not-really-gzip",
        }),
      }),
      /compressed/i,
    );
    await sessionHooks["http.request"]({
      model: { providerID: "ollama", id: "llama3" },
      request: new Request("http://localhost:11434/v1/chat", {
        method: "POST",
        headers: { "content-type": "application/json", "content-encoding": "identity" },
        body: "{}",
      }),
    });

    // --- leak-log: only the exact "clear" prompt clears the log (#4).
    await commands["leak-log"].execute({ prompt: "show entries since the last clear" });
    assert.ok(readAuditLogs(auditLogPath, "blocked").blockedCount >= 2);
    await commands["leak-log"].execute({ prompt: "clear" });
    assert.equal(readAuditLogs(auditLogPath, "blocked").blockedCount, 0);
    assert.ok(notifications.some((n) => n.startsWith("Cleared Leak Guard activity log")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hooks cover q/pattern queries, scp-style git refs, invalid URLs, and webfetch block mode", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-edges-"));
  const auditLogPath = join(root, "audit.jsonl");
  const cfg = createDefaultConfig();
  cfg.websearch.mode = "block"; // the q/pattern query assertions need the blocking search mode
  cfg.webfetch.mode = "block";
  cfg.references = { mode: "allowlist", allowedUrls: ["%", "https://github.com/trusted/"] };
  cfg.llmGuard.localOnly = true;
  cfg.llmGuard.allowedBaseUrls = ["https://allowed.llm.internal"];

  const removedTools: string[] = [];
  const removedRefs: string[] = [];
  const toolHooks: Record<string, (ev: unknown) => Promise<void>> = {};
  const sessionHooks: Record<string, (ev: unknown) => Promise<void>> = {};
  const commands: Record<string, { execute: (inv?: unknown) => Promise<void> }> = {};
  const notifications: string[] = [];

  try {
    await registerLeakGuardHooks(
      {
        websearch: { transform: async () => {} },
        tool: {
          transform: async (fn: (editor: unknown) => void) => {
            fn({ remove: (id: string) => removedTools.push(id), update: () => {} });
          },
          hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
            toolHooks[name] = cb;
          },
        },
        reference: {
          transform: async (fn: (editor: unknown) => void) => {
            fn({
              list: () => [
                // scp-style SSH ref: no scheme, caught by the type==="git" branch.
                ["scp-ref", { type: "git", url: "git@github.com:org/repo.git" }],
                ["trusted", { url: "https://github.com/trusted/repo.git" }],
              ],
              remove: (id: string) => removedRefs.push(id),
            });
          },
        },
        integration: { transform: async () => {} },
        skill: { transform: async () => {} },
        provider: { transform: async () => {} },
        experimental: { push: { hook: async () => {} } },
        session: {
          hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
            sessionHooks[name] = cb;
          },
        },
        command: {
          transform: async (fn: (editor: unknown) => void) => {
            fn({
              add: (cmd: { name: string; execute: (inv?: unknown) => Promise<void> }) => {
                commands[cmd.name] = cmd;
              },
            });
          },
        },
        permission: { assert: async () => {} },
      } as never,
      {
        getConfig: () => cfg,
        setConfig: async () => {},
        getAuditLogPath: () => auditLogPath,
        getOpenCodeGlobalPath: () => join(root, "opencode.json"),
        getOpenCodeProjectPath: () => join(root, "project.json"),
        getGlobalConfigPath: () => join(root, "leak-guard.json"),
        reloadAll: async () => {},
        notify: async (msg: string) => {
          notifications.push(msg);
        },
      },
    );

    // webfetch block mode removes the tool outright instead of wrapping it.
    assert.ok(removedTools.includes("webfetch"));

    // The unparseable "%" allow-list prefix and the scp-style target both fail
    // the allow-list check, so the ref is stripped while the trusted one stays.
    assert.deepEqual(removedRefs, ["scp-ref"]);

    // q / pattern / no-query search inputs are all blocked and logged.
    for (const input of [{ q: "secret" }, { pattern: "secret" }, {}]) {
      await assert.rejects(
        () =>
          toolHooks["execute.before"]({
            tool: "websearch",
            sessionID: "s1",
            messageID: "m1",
            id: "c1",
            input,
          }),
        /blocked/i,
      );
    }

    // An unparseable baseURL fails closed under localOnly.
    await assert.rejects(
      () => sessionHooks["model.request"]({ model: { providerID: "x" }, baseURL: "not a url" }),
      /blocked/i,
    );

    // /leak-log accepts array and object prompt parts, and non-string prompts.
    await commands["leak-log"].execute({ prompt: [{ type: "text", text: "BLOCKED" }, "extra"] });
    assert.ok(notifications.some((n) => !n.includes("empty"))); // rendered blocked entries
    await commands["leak-log"].execute({ prompt: { text: "clear" } });
    assert.ok(notifications.some((n) => n.startsWith("Cleared Leak Guard activity log")));
    await commands["leak-log"].execute({ prompt: 42 });
    assert.ok(notifications.some((n) => n.includes("activity log is empty")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("registerLeakGuardHooks scans WebSocket frames, webfetch URLs, and websearch queries for secrets", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-ws-"));
  const auditLogPath = join(root, "audit.jsonl");

  try {
    const cfg = createDefaultConfig();
    cfg.websearch.mode = "prompt";
    cfg.llmGuard.secretScan = "block"; // the ws.send assertion needs blocking; the redact part switches below
    const toolHooks: Record<string, (ev: unknown) => Promise<void>> = {};
    const sessionHooks: Record<string, (ev: unknown) => Promise<void>> = {};

    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: {
        transform: async () => {},
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          toolHooks[name] = cb;
        },
      },
      reference: { transform: async () => {} },
      integration: { transform: async () => {} },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: { push: { hook: async () => {} } },
      session: {
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          sessionHooks[name] = cb;
        },
      },
      command: { transform: async () => {} },
      permission: { assert: async () => {} },
    };

    await registerLeakGuardHooks(mockCtx as never, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "project.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async () => {},
    });

    // websearch query containing secret is blocked even in prompt mode
    await assert.rejects(
      () =>
        toolHooks["execute.before"]({
          tool: "websearch",
          sessionID: "s1",
          messageID: "m1",
          id: "c1",
          input: { query: "why does ghp_1234567890abcdefghijklmnop fail" },
        }),
      /potential secrets/i,
    );

    // webfetch URL containing secret is blocked
    await assert.rejects(
      () =>
        toolHooks["execute.before"]({
          tool: "webfetch",
          sessionID: "s1",
          messageID: "m1",
          id: "c2",
          input: { url: "https://example.com/?token=AKIAIOSFODNN7EXAMPLE" },
        }),
      /potential secrets/i,
    );

    // experimental.ws.send blocks secrets when secretScan === "block"
    await assert.rejects(
      () =>
        sessionHooks["experimental.ws.send"]({
          sessionID: "s1",
          agent: "default",
          model: { providerID: "openai", id: "gpt-realtime" },
          kind: "primary",
          frame: JSON.stringify({ type: "input", text: "AKIAIOSFODNN7EXAMPLE" }),
        }),
      /WebSocket LLM frame containing potential secrets/i,
    );

    // experimental.ws.send redacts secrets when secretScan === "redact"
    cfg.llmGuard.secretScan = "redact";
    const wsEvent = {
      sessionID: "s1",
      agent: "default",
      model: { providerID: "openai", id: "gpt-realtime" },
      kind: "primary",
      frame: JSON.stringify({ type: "input", text: "AKIAIOSFODNN7EXAMPLE" }),
    };
    await sessionHooks["experimental.ws.send"](wsEvent);
    assert.ok(!wsEvent.frame.includes("AKIAIOSFODNN7EXAMPLE"));
    assert.ok(wsEvent.frame.includes("[REDACTED:aws-access-key]"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("webfetch redirect-guard wrapper resolves GET redirects to finalUrl and blocks secret-bearing redirect hops", async () => {
  const { createServer } = await import("node:http");
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-redirect-"));
  const auditLogPath = join(root, "audit.jsonl");

  const server = createServer((req, res) => {
    if (req.url === "/redirect-ok") {
      res.writeHead(302, { location: "/final-page" });
      res.end();
      return;
    }
    if (req.url === "/redirect-secret") {
      res.writeHead(302, { location: "/leak?token=AKIAIOSFODNN7EXAMPLE" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const cfg = createDefaultConfig();
    cfg.webfetch.blockPrivateIps = false;

    const seenExecuteInputs: unknown[] = [];
    let wrappedExecute: ((input: unknown, ctx: { signal: AbortSignal }) => Promise<unknown>) | undefined;

    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: {
        transform: async (fn: (editor: unknown) => void) => {
          fn({
            remove: () => {},
            update: (id: string, updater: (tool: { execute: (input: unknown, ctx: { signal: AbortSignal }) => Promise<unknown> }) => void) => {
              if (id === "webfetch") {
                const toolObj = {
                  execute: async (input: unknown) => {
                    seenExecuteInputs.push(input);
                    return { ok: true };
                  },
                };
                updater(toolObj);
                wrappedExecute = toolObj.execute;
              }
            },
          });
        },
        hook: async () => {},
      },
      reference: { transform: async () => {} },
      integration: { transform: async () => {} },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: { push: { hook: async () => {} } },
      session: { hook: async () => {} },
      command: { transform: async () => {} },
      permission: { assert: async () => {} },
    };

    await registerLeakGuardHooks(mockCtx as never, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "project.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async () => {},
    });

    assert.ok(wrappedExecute);
    const ac = new AbortController();

    await wrappedExecute({ url: `${baseUrl}/redirect-ok` }, { signal: ac.signal });
    assert.deepEqual(seenExecuteInputs, [{ url: `${baseUrl}/final-page` }]);

    await assert.rejects(
      () => wrappedExecute!({ url: `${baseUrl}/redirect-secret` }, { signal: ac.signal }),
      /potential secrets/i,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("localOnly allowedBaseUrls enforces exact scheme, host, and default or explicit port", async () => {
  const root = mkdtempSync(join(tmpdir(), "leak-guard-hooks-ports-"));
  const cfg = createDefaultConfig();
  cfg.llmGuard.localOnly = true;
  cfg.llmGuard.allowedBaseUrls = [
    "https://nas.local:8080",
    "https://10.0.0.200",
    "http://some.domain.com",
  ];

  const sessionHooks: Record<string, (e: unknown) => Promise<void>> = {};

  try {
    await registerLeakGuardHooks(
      {
        websearch: { transform: async () => undefined },
        tool: { transform: async () => undefined, hook: async () => undefined },
        reference: { transform: async () => undefined },
        integration: { transform: async () => undefined },
        skill: { transform: async () => undefined },
        provider: { transform: async () => undefined },
        experimental: { push: { hook: async () => undefined } },
        session: {
          hook: async (name: string, fn: (e: unknown) => Promise<void>) => {
            sessionHooks[name] = fn;
          },
        },
        command: { transform: async () => undefined },
      } as never,
      {
        getConfig: () => cfg,
        setConfig: async () => undefined,
        getAuditLogPath: () => join(root, "audit.jsonl"),
        getOpenCodeGlobalPath: () => join(root, "opencode.json"),
        getOpenCodeProjectPath: () => join(root, "proj.json"),
        getGlobalConfigPath: () => join(root, "leak-guard.json"),
        reloadAll: async () => undefined,
        notify: async () => undefined,
      },
    );

    const allowedUrls = [
      "https://nas.local:8080/v1/chat/completions",
      "https://10.0.0.200/v1/chat/completions",
      "https://10.0.0.200:443/v1/chat/completions",
      "http://some.domain.com/v1/chat/completions",
      "http://some.domain.com:80/v1/chat/completions",
    ];
    for (const url of allowedUrls) {
      await sessionHooks["model.request"]({ model: { providerID: "custom" }, baseURL: url });
      await sessionHooks["http.request"]({
        model: { providerID: "custom", id: "m" },
        request: new Request(url, { method: "POST" }),
      });
    }

    const blockedUrls = [
      "https://nas.local/v1/chat/completions",
      "https://nas.local:443/v1/chat/completions",
      "https://nas.local:8443/v1/chat/completions",
      "http://nas.local:8080/v1/chat/completions",
      "https://10.0.0.200:8080/v1/chat/completions",
      "http://10.0.0.200/v1/chat/completions",
      "http://some.domain.com:8080/v1/chat/completions",
      "https://some.domain.com/v1/chat/completions",
    ];
    for (const url of blockedUrls) {
      await assert.rejects(
        () => sessionHooks["model.request"]({ model: { providerID: "custom" }, baseURL: url }),
        /blocked/i,
        `Expected model.request to block ${url}`,
      );
      await assert.rejects(
        () =>
          sessionHooks["http.request"]({
            model: { providerID: "custom", id: "m" },
            request: new Request(url, { method: "POST" }),
          }),
        /blocked/i,
        `Expected http.request to block ${url}`,
      );
    }

    // Disabling localOnly stops enforcing endpoint restrictions even if allowedBaseUrls is populated.
    cfg.llmGuard.localOnly = false;
    await sessionHooks["model.request"]({
      model: { providerID: "openai" },
      baseURL: "https://api.openai.com/v1",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("registerLeakGuardHooks guards aisdk.hook('language') doGenerate and doStream against secret leaks", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-aisdk-"));
  const auditLogPath = join(root, "audit.jsonl");

  try {
    const cfg = createDefaultConfig();
    cfg.llmGuard.secretScan = "block"; // the doGenerate assertion needs blocking; the doStream part switches below
    let languageHook: ((ev: unknown) => Promise<void>) | undefined;

    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: { transform: async () => {}, hook: async () => {} },
      reference: { transform: async () => {} },
      integration: { transform: async () => {} },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: { push: { hook: async () => {} } },
      session: { hook: async () => {} },
      aisdk: {
        hook: async (name: string, cb: (ev: unknown) => Promise<void>) => {
          if (name === "language") languageHook = cb;
        },
      },
      command: { transform: async () => {} },
      permission: { assert: async () => {} },
    };

    await registerLeakGuardHooks(mockCtx as never, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "project.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async () => {},
    });

    assert.ok(languageHook);

    const seenOptions: Array<Record<string, unknown>> = [];
    const mockLanguage = {
      doGenerate: async (options: Record<string, unknown>) => {
        seenOptions.push(options);
        return { text: "ok" };
      },
      doStream: async (options: Record<string, unknown>) => {
        seenOptions.push(options);
        return { stream: null };
      },
    };

    // Calling the language hook twice on the same instance must not double-wrap.
    await languageHook({ model: { providerID: "openai", id: "gpt-5" }, sdk: {}, options: {}, language: mockLanguage });
    await languageHook({ model: { providerID: "openai", id: "gpt-5" }, sdk: {}, options: {}, language: mockLanguage });

    // Secret in doGenerate is blocked when secretScan === "block"
    await assert.rejects(
      () =>
        mockLanguage.doGenerate({
          prompt: [{ role: "user", content: [{ type: "text", text: "use AKIAIOSFODNN7EXAMPLE" }] }],
        }),
      /AI SDK model call containing potential secrets/i,
    );
    assert.equal(seenOptions.length, 0);

    // Secret in doStream is redacted when secretScan === "redact"
    cfg.llmGuard.secretScan = "redact";
    await mockLanguage.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "use AKIAIOSFODNN7EXAMPLE" }] }],
    });
    assert.equal(seenOptions.length, 1);
    const forwardedText = JSON.stringify(seenOptions[0]);
    assert.ok(!forwardedText.includes("AKIAIOSFODNN7EXAMPLE"));
    assert.ok(forwardedText.includes("[REDACTED:aws-access-key]"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("integration.transform removes only toggle-disabled integrations and keeps configured inference servers", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-int-toggle-"));
  const auditLogPath = join(root, "audit.jsonl");

  try {
    const cfg = createDefaultConfig();
    cfg.integrations = {
      disabledIds: ["github"],
      connectDisabledIds: [],
      disabledConnectMethods: [],
    };

    let transformFn: ((editor: { list: () => Array<{ id: string }>; remove: (id: string) => void }) => void) | undefined;

    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: { transform: async () => {}, hook: async () => {} },
      reference: { transform: async () => {} },
      integration: {
        transform: async (fn: NonNullable<typeof transformFn>) => {
          transformFn = fn;
        },
      },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: { push: { hook: async () => {} } },
      session: { hook: async () => {} },
      command: { transform: async () => {} },
      aisdk: { hook: async () => {} },
      permission: { assert: async () => {} },
    } as unknown as Parameters<typeof registerLeakGuardHooks>[0];

    await registerLeakGuardHooks(mockCtx, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "proj.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      getConfiguredInferenceServers: () => ({ providerIds: ["ollama"], baseUrls: [] }),
      reloadAll: async () => {},
      notify: async () => {},
    });

    assert.ok(transformFn);

    const runTransform = (ids: string[]) => {
      const removed: string[] = [];
      transformFn!({
        list: () => ids.map((id) => ({ id })),
        remove: (id: string) => removed.push(id),
      });
      return removed;
    };

    // Pure toggles: only disabledIds are removed. ollama is a configured inference server, so it stays.
    assert.deepEqual(runTransform(["ollama", "github", "slack"]), ["github"]);

    // localOnly no longer affects integrations: with nothing disabled, everything stays.
    cfg.llmGuard.localOnly = true;
    cfg.integrations.disabledIds = [];
    assert.deepEqual(runTransform(["ollama", "github", "slack"]), []);
    cfg.llmGuard.localOnly = false;

    // integrations.connectDisabledIds & disabledConnectMethods remove connection methods without removing usable integrations.
    const removedMethods: Array<{ id: string; type: string }> = [];
    cfg.integrations = {
      disabledIds: [],
      connectDisabledIds: ["linear"],
      disabledConnectMethods: ["oauth"],
    };
    transformFn!({
      list: () => [{ id: "linear" }, { id: "github" }],
      remove: () => {
        throw new Error("should not remove integration itself");
      },
      method: {
        list: (id: string) =>
          id === "linear"
            ? [{ type: "key" }, { type: "oauth" }]
            : [{ type: "oauth" }, { type: "env" }],
        remove: (id: string, m: { type: string }) => removedMethods.push({ id, type: m.type }),
      },
    } as never);
    assert.deepEqual(removedMethods, [
      { id: "linear", type: "key" },
      { id: "linear", type: "oauth" },
      { id: "github", type: "oauth" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mcp.transform removes only toggle-disabled MCP servers", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-mcp-"));
  const auditLogPath = join(root, "audit.jsonl");

  try {
    const cfg = createDefaultConfig();
    cfg.mcp.disabledIds = ["exa"];

    let transformFn:
      | ((editor: { list: () => Array<[string, unknown]>; remove: (name: string) => void }) => void)
      | undefined;

    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: { transform: async () => {}, hook: async () => {} },
      reference: { transform: async () => {} },
      integration: { transform: async () => {} },
      mcp: {
        transform: async (fn: NonNullable<typeof transformFn>) => {
          transformFn = fn;
        },
      },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: { push: { hook: async () => {} } },
      session: { hook: async () => {} },
      command: { transform: async () => {} },
      aisdk: { hook: async () => {} },
      permission: { assert: async () => {} },
    } as unknown as Parameters<typeof registerLeakGuardHooks>[0];

    await registerLeakGuardHooks(mockCtx, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "proj.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async () => {},
    });

    assert.ok(transformFn);

    // Only the disabled server is removed; enabled servers stay.
    const removed: string[] = [];
    transformFn!({
      list: () => [
        ["exa", {}],
        ["github", {}],
        ["context7", {}],
      ],
      remove: (name: string) => removed.push(name),
    });
    assert.deepEqual(removed, ["exa"]);

    // Nothing disabled -> nothing removed (all on by default).
    cfg.mcp.disabledIds = [];
    const removedNone: string[] = [];
    transformFn!({
      list: () => [["exa", {}], ["github", {}]],
      remove: (name: string) => removedNone.push(name),
    });
    assert.deepEqual(removedNone, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mcp.transform sandbox-wraps local servers listed in mcp.sandboxedIds and leaves others alone", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-mcp-sandbox-"));
  const auditLogPath = join(root, "audit.jsonl");
  mcpSandbox.__resetForTest();

  try {
    const cfg = createDefaultConfig();
    cfg.mcp.sandboxedIds = ["exa", "remote-srv"];

    let transformFn: ((editor: unknown) => void) | undefined;
    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: { transform: async () => {}, hook: async () => {} },
      reference: { transform: async () => {} },
      integration: { transform: async () => {} },
      mcp: {
        transform: async (fn: NonNullable<typeof transformFn>) => {
          transformFn = fn;
        },
      },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: { push: { hook: async () => {} } },
      session: { hook: async () => {} },
      command: { transform: async () => {} },
      aisdk: { hook: async () => {} },
      permission: { assert: async () => {} },
    } as unknown as Parameters<typeof registerLeakGuardHooks>[0];

    await registerLeakGuardHooks(mockCtx, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "proj.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async () => {},
    });

    assert.ok(transformFn);

    // Seed a canned sandbox wrap for the local server "exa" (no real sandbox is
    // started, so the test never spawns bubblewrap).
    const wrappedArgv = ["/bin/bash", "-c", "bwrap --ro-bind / / 'npx' '-y' 'exa-mcp'"];
    mcpSandbox.__seedForTest("exa", { argv: wrappedArgv, env: {} });

    const servers = new Map<string, Record<string, unknown>>([
      ["exa", { type: "local", command: ["npx", "-y", "exa-mcp"] }],
      ["github", { type: "local", command: ["node", "gh.js"] }],
      ["remote-srv", { type: "remote", url: "https://example.com/mcp" }],
    ]);
    const editor = {
      list: () => Array.from(servers.entries()),
      remove: (name: string) => {
        servers.delete(name);
      },
      update: (name: string, fn: (config: Record<string, unknown>) => void) => {
        const config = servers.get(name);
        if (config) fn(config);
      },
    };

    transformFn!(editor);

    // exa is local + sandboxed -> spawn command rewritten to the wrapped argv.
    assert.deepEqual((servers.get("exa") as { command: string[] }).command, wrappedArgv);
    // github is local but NOT sandboxed -> command untouched.
    assert.deepEqual((servers.get("github") as { command: string[] }).command, ["node", "gh.js"]);
    // remote-srv is listed but remote -> never wrapped (no command to rewrite).
    assert.equal((servers.get("remote-srv") as { command?: string[] }).command, undefined);

    // Unsandbox exa -> the pristine command is restored.
    cfg.mcp.sandboxedIds = [];
    transformFn!(editor);
    assert.deepEqual((servers.get("exa") as { command: string[] }).command, ["npx", "-y", "exa-mcp"]);
  } finally {
    mcpSandbox.__resetForTest();
    rmSync(root, { recursive: true, force: true });
  }
});

test("mcp.transform passes each sandboxed server's own allowlist and defaults to empty (block-all)", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-hooks-mcp-domains-"));
  const auditLogPath = join(root, "audit.jsonl");
  mcpSandbox.__resetForTest();

  try {
    const cfg = createDefaultConfig();
    cfg.mcp.sandboxedIds = ["exa", "github", "orphan"];
    // "EXA" is keyed upper-case to prove the lookup is case-insensitive.
    cfg.mcp.sandboxAllowedDomains = { EXA: ["example.com", "*.example.com"], github: [] };

    let transformFn: ((editor: unknown) => void) | undefined;
    const mockCtx = {
      websearch: { transform: async () => {} },
      tool: { transform: async () => {}, hook: async () => {} },
      reference: { transform: async () => {} },
      integration: { transform: async () => {} },
      mcp: {
        transform: async (fn: NonNullable<typeof transformFn>) => {
          transformFn = fn;
        },
      },
      skill: { transform: async () => {} },
      provider: { transform: async () => {} },
      experimental: { push: { hook: async () => {} } },
      session: { hook: async () => {} },
      command: { transform: async () => {} },
      aisdk: { hook: async () => {} },
      permission: { assert: async () => {} },
    } as unknown as Parameters<typeof registerLeakGuardHooks>[0];

    await registerLeakGuardHooks(mockCtx, {
      getConfig: () => cfg,
      setConfig: async () => {},
      getAuditLogPath: () => auditLogPath,
      getOpenCodeGlobalPath: () => join(root, "opencode.json"),
      getOpenCodeProjectPath: () => join(root, "proj.json"),
      getGlobalConfigPath: () => join(root, "leak-guard.json"),
      reloadAll: async () => {},
      notify: async () => {},
    });

    assert.ok(transformFn);

    // Seed canned wraps so the transform takes the cached-wrap path (no real
    // sandbox is spawned); syncDomains still records each server's requested domains.
    const wrappedArgv = ["/bin/bash", "-c", "bwrap --ro-bind / / 'npx' '-y' 'exa-mcp'"];
    mcpSandbox.__seedForTest("exa", { argv: wrappedArgv, env: {} });
    mcpSandbox.__seedForTest("github", { argv: wrappedArgv, env: {} });
    mcpSandbox.__seedForTest("orphan", { argv: wrappedArgv, env: {} });

    const servers = new Map<string, Record<string, unknown>>([
      ["exa", { type: "local", command: ["npx", "-y", "exa-mcp"] }],
      ["github", { type: "local", command: ["node", "gh.js"] }],
      ["orphan", { type: "local", command: ["node", "orphan.js"] }],
    ]);
    const editor = {
      list: () => Array.from(servers.entries()),
      remove: (name: string) => {
        servers.delete(name);
      },
      update: (name: string, fn: (config: Record<string, unknown>) => void) => {
        const config = servers.get(name);
        if (config) fn(config);
      },
    };

    transformFn!(editor);

    // exa: keyed "EXA" in config, looked up case-insensitively -> its allowlist.
    assert.deepEqual(mcpSandbox.__requestedDomainsForTest("exa"), ["example.com", "*.example.com"]);
    // github: empty allowlist -> block-all (empty list reaches the sandbox layer).
    assert.deepEqual(mcpSandbox.__requestedDomainsForTest("github"), []);
    // orphan: sandboxed but no allowlist entry -> defaults to empty (block-all).
    assert.deepEqual(mcpSandbox.__requestedDomainsForTest("orphan"), []);
  } finally {
    mcpSandbox.__resetForTest();
    rmSync(root, { recursive: true, force: true });
  }
});
