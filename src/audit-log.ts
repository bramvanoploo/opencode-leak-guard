import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname } from "node:path";

import { redactSecrets } from "./secrets.js";

export type AuditOutcome = "blocked" | "redacted" | "allowed" | "warning";

export type AuditCategory =
  | "websearch"
  | "webfetch"
  | "reference"
  | "integration"
  | "mcp"
  | "skill"
  | "push"
  | "llm-guard"
  | "config-audit";

export interface AuditLogEntry {
  ts: string;
  category: AuditCategory;
  outcome: AuditOutcome;
  target: string;
  reason: string;
}

export type AuditLogFilter = "all" | AuditOutcome;

const MAX_LOG_BYTES = 256 * 1024;
const MAX_READ_ENTRIES = 200;

function sanitizeLogText(text: string): string {
  return redactSecrets(text)
    .redacted.replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[REDACTED]@")
    .replace(/[\x00-\x1f\x7f]+/g, " ");
}

export function appendAuditLog(logPath: string, entry: Omit<AuditLogEntry, "ts">): void {
  try {
    const dir = dirname(logPath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });

    if (existsSync(logPath)) {
      const lstat = lstatSync(logPath);
      if (lstat.isSymbolicLink()) return;
      if (lstat.size >= MAX_LOG_BYTES) {
        const backup = `${logPath}.1`;
        if (existsSync(backup)) {
          unlinkSync(backup);
        }
        renameSync(logPath, backup);
      }
    }

    const safeTarget = sanitizeLogText(entry.target);
    const safeReason = sanitizeLogText(entry.reason);
    const full: AuditLogEntry = {
      ts: new Date().toISOString(),
      category: entry.category,
      outcome: entry.outcome,
      target: safeTarget,
      reason: safeReason,
    };

    appendFileSync(logPath, `${JSON.stringify(full)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Logging must never break tool or hook execution.
  }
}

export function readAuditLogs(
  logPath: string,
  filter: AuditLogFilter = "all",
  limit = MAX_READ_ENTRIES,
): {
  entries: AuditLogEntry[];
  sizeBytes: number;
  blockedCount: number;
  redactedCount: number;
  allowedCount: number;
} {
  if (!existsSync(logPath)) {
    return { entries: [], sizeBytes: 0, blockedCount: 0, redactedCount: 0, allowedCount: 0 };
  }

  let sizeBytes = 0;
  try {
    sizeBytes = statSync(logPath).size;
  } catch {
    return { entries: [], sizeBytes: 0, blockedCount: 0, redactedCount: 0, allowedCount: 0 };
  }

  const raw = readFileSync(logPath, "utf8");
  const parsed: AuditLogEntry[] = [];
  let blockedCount = 0;
  let redactedCount = 0;
  let allowedCount = 0;

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const item = JSON.parse(trimmed) as AuditLogEntry;
      if (!item || typeof item.category !== "string" || typeof item.outcome !== "string") continue;
      if (item.outcome === "blocked") blockedCount++;
      else if (item.outcome === "redacted") redactedCount++;
      else if (item.outcome === "allowed") allowedCount++;
      if (filter === "all" || item.outcome === filter) {
        parsed.push(item);
      }
    } catch {
      // Skip malformed line
    }
  }

  return {
    entries: limit <= 0 ? [] : parsed.slice(-limit).reverse(),
    sizeBytes,
    blockedCount,
    redactedCount,
    allowedCount,
  };
}

export function clearAuditLogs(logPath: string): void {
  for (const candidate of [logPath, `${logPath}.1`]) {
    try {
      if (existsSync(candidate) && !lstatSync(candidate).isSymbolicLink()) {
        unlinkSync(candidate);
      }
    } catch {
      // ignore
    }
  }
}

export function formatAuditLogEntry(entry: AuditLogEntry): string {
  const time = entry.ts.replace("T", " ").slice(0, 19);
  const target = entry.target.replace(/[\x00-\x1f\x7f]+/g, " ");
  const reason = entry.reason.replace(/[\x00-\x1f\x7f]+/g, " ");
  return `[${time}] [${entry.outcome.toUpperCase()}] (${entry.category}) ${target} — ${reason}`;
}
