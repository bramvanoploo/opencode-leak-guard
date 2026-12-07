import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  appendAuditLog,
  clearAuditLogs,
  formatAuditLogEntry,
  readAuditLogs,
} from "../src/audit-log.js";

test("appendAuditLog redacts secrets, reads/filters/limits, and clears logs", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-log-"));
  const logPath = join(root, "nested", "audit.jsonl");

  try {
    // Missing file returns empty summary
    const empty = readAuditLogs(logPath);
    assert.deepEqual(empty, {
      entries: [],
      sizeBytes: 0,
      blockedCount: 0,
      redactedCount: 0,
      allowedCount: 0,
    });

    appendAuditLog(logPath, {
      category: "llm-guard",
      outcome: "blocked",
      target: "openai: AKIAIOSFODNN7EXAMPLE",
      reason: "Found sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    });
    appendAuditLog(logPath, {
      category: "push",
      outcome: "redacted",
      target: "turn:p1",
      reason: "Scrubbed secret",
    });
    appendAuditLog(logPath, {
      category: "websearch",
      outcome: "allowed",
      target: "websearch: docs",
      reason: "Approved",
    });

    // Inject a malformed line to ensure reader skips it gracefully
    writeFileSync(logPath, `${readFileSyncSafe(logPath)}not-json\n`, "utf8");

    const all = readAuditLogs(logPath, "all");
    assert.equal(all.blockedCount, 1);
    assert.equal(all.redactedCount, 1);
    assert.equal(all.allowedCount, 1);
    assert.equal(all.entries.length, 3);
    // Newest first
    assert.equal(all.entries[0].outcome, "allowed");
    assert.equal(all.entries[2].outcome, "blocked");
    // Secrets were redacted before writing
    assert.ok(!all.entries[2].target.includes("AKIAIOSFODNN7EXAMPLE"));
    assert.ok(!all.entries[2].reason.includes("sk-proj-abcdefghijklmnopqrstuvwxyz123456"));

    const blockedOnly = readAuditLogs(logPath, "blocked", 1);
    assert.equal(blockedOnly.entries.length, 1);
    assert.equal(blockedOnly.entries[0].category, "llm-guard");

    const formatted = formatAuditLogEntry(all.entries[0]);
    assert.match(formatted, /\[ALLOWED\] \(websearch\) websearch: docs — Approved$/);

    clearAuditLogs(logPath);
    assert.equal(existsSync(logPath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("appendAuditLog rotates oversized log and refuses symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-rot-"));
  const logPath = join(root, "audit.jsonl");
  const symlinkPath = join(root, "sym.jsonl");
  const realTarget = join(root, "real.jsonl");

  try {
    // Write >256KB to trigger rotation
    writeFileSync(logPath, "x".repeat(260 * 1024), "utf8");
    appendAuditLog(logPath, {
      category: "websearch",
      outcome: "blocked",
      target: "websearch: q",
      reason: "Blocked",
    });
    assert.equal(existsSync(`${logPath}.1`), true);
    assert.equal(readAuditLogs(logPath).entries.length, 1);

    clearAuditLogs(logPath);
    assert.equal(existsSync(logPath), false);
    assert.equal(existsSync(`${logPath}.1`), false);

    // Symlink refusal for both append and clear
    writeFileSync(realTarget, "keep\n", "utf8");
    symlinkSync(realTarget, symlinkPath);
    appendAuditLog(symlinkPath, {
      category: "websearch",
      outcome: "blocked",
      target: "t",
      reason: "r",
    });
    clearAuditLogs(symlinkPath);
    assert.equal(readFileSyncSafe(realTarget), "keep\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { readFileSync } from "node:fs";
function readFileSyncSafe(p: string): string {
  return readFileSync(p, "utf8");
}

test("appendAuditLog strips control characters and readAuditLogs handles limit 0", () => {
  const root = mkdtempSync(join(tmpdir(), "leak-guard-audit-ctrl-"));
  const logPath = join(root, "audit.jsonl");
  try {
    appendAuditLog(logPath, {
      category: "webfetch",
      outcome: "blocked",
      target: "https://user:secretpass@evil.test/\x1b[31mred\nline",
      reason: "bad\r\nreason",
    });
    const all = readAuditLogs(logPath);
    assert.equal(all.entries.length, 1);
    assert.equal(all.entries[0]?.target.includes("secretpass"), false);
    assert.equal(all.entries[0]?.target.includes("\x1b"), false);
    assert.equal(all.entries[0]?.target.includes("\n"), false);
    assert.equal(readAuditLogs(logPath, "all", 0).entries.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("appendAuditLog and clearAuditLogs swallow filesystem permission errors", () => {
  // readAuditLogs' statSync catch is a race-window defense (file removed between
  // existsSync and statSync) and is not deterministically testable.
  const root = mkdtempSync(join(tmpdir(), "lg-audit-perm-"));
  const logPath = join(root, "audit.jsonl");
  try {
    writeFileSync(logPath, "original\n", "utf8");
    chmodSync(logPath, 0o444);
    // Append to a read-only file must not throw and must leave the file untouched.
    appendAuditLog(logPath, {
      category: "push",
      outcome: "blocked",
      target: "t",
      reason: "r",
    });
    assert.equal(readFileSyncSafe(logPath), "original\n");
    chmodSync(logPath, 0o644);

    // Unlink inside a non-writable directory must not throw; the file survives.
    chmodSync(root, 0o500);
    clearAuditLogs(logPath);
    assert.equal(existsSync(logPath), true);
    chmodSync(root, 0o755);
  } finally {
    chmodSync(root, 0o755); // ensure rmSync can clean up even if assertions threw
    rmSync(root, { recursive: true, force: true });
  }
});
