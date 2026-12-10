import assert from "node:assert/strict";
import test from "node:test";

import {
  formatListInput,
  formatRpcError,
  LeakGuardRpc,
  parseListInput,
} from "../src/rpc.js";

test("formatRpcError formats Error, string, structured objects, and fallbacks", () => {
  assert.equal(formatRpcError(new Error("boom")), "boom");
  assert.equal(formatRpcError("plain error"), "plain error");
  assert.equal(formatRpcError({ message: "direct msg" }), "direct msg");
  assert.equal(formatRpcError({ data: { message: "nested data msg" } }), "nested data msg");
  assert.equal(formatRpcError({ error: { message: "wrapped error" } }), "wrapped error");
  assert.equal(formatRpcError({ code: 500 }), '{"code":500}');

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(formatRpcError(circular), "[object Object]");
  assert.equal(formatRpcError(42), "42");
});

test("formatListInput and parseListInput round-trip comma and newline lists", () => {
  assert.equal(formatListInput(["a.com", "*.b.io"]), "a.com, *.b.io");
  assert.deepEqual(parseListInput(" a.com, \n *.b.io , , c.net "), [
    "a.com",
    "*.b.io",
    "c.net",
  ]);
  assert.deepEqual(parseListInput("   "), []);
});

test("LeakGuardRpc exposes expected id and methods", () => {
  assert.equal((LeakGuardRpc as { id: string }).id, "leak-guard");
  const methods = Object.keys((LeakGuardRpc as { methods: Record<string, unknown> }).methods);
  assert.deepEqual(methods.sort(), [
    "applyHardening",
    "applyPreset",
    "checkUpdates",
    "clearLogs",
    "countProjectConfigs",
    "deleteCustomPreset",
    "installCompanion",
    "logs",
    "saveCustomPreset",
    "setEnabled",
    "status",
    "updateConfig",
    "updatePlugin",
  ]);
});
