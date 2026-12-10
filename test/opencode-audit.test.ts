import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  applyHardenedOpenCodeConfig,
  auditOpenCodeConfigs,
  reapplyHardenedOpenCodeConfig,
  revertHardenedOpenCodeConfig,
  RECOMMENDED_DENY_POLICIES,
} from "../src/opencode-audit.js";

test("auditOpenCodeConfigs flags unsafe defaults and applyHardenedOpenCodeConfig fixes them", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-"));
  try {
    const globalPath = join(root, "opencode.json");
    const projectPath = join(root, "project-opencode.json");

    writeFileSync(
      globalPath,
      JSON.stringify({
        model: "anthropic/claude-sonnet",
        plugins: ["@bramvanoploo/opencode-sandbox"],
        share: "manual",
      }),
    );

    const before = auditOpenCodeConfigs(globalPath, projectPath);
    assert.ok(before.highCount >= 2);
    assert.ok(before.findings.some((f) => f.key === "websearch"));
    assert.ok(before.findings.some((f) => f.key === "share"));

    const applied = applyHardenedOpenCodeConfig(globalPath);
    assert.equal(applied.changed, true);

    const parsed = JSON.parse(readFileSync(globalPath, "utf8")) as Record<string, unknown>;
    assert.equal(parsed.model, "anthropic/claude-sonnet");
    assert.deepEqual(parsed.plugins, ["@bramvanoploo/opencode-sandbox"]);
    assert.equal(parsed.websearch, false);
    assert.equal(parsed.share, "disabled");
    assert.equal(parsed.update, "disable");
    assert.equal(parsed.automations, false);
    assert.equal((parsed.policies as unknown[]).length, RECOMMENDED_DENY_POLICIES.length);

    const after = auditOpenCodeConfigs(globalPath, projectPath);
    assert.equal(after.highCount, 0);
    assert.equal(after.mediumCount, 0);

    const secondApply = applyHardenedOpenCodeConfig(globalPath);
    assert.equal(secondApply.changed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditOpenCodeConfigs inspects project configs, remote MCPs, and missing files", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-proj-"));
  try {
    const globalPath = join(root, "missing-global.json");
    const projectPath = join(root, "project-opencode.json");

    writeFileSync(
      projectPath,
      JSON.stringify({
        websearch: true,
        share: "auto",
        mcp: {
          servers: {
            remoteApi: { type: "remote", url: "https://mcp.example.com" },
          },
        },
      }),
    );

    const report = auditOpenCodeConfigs(globalPath, projectPath);
    assert.equal(report.globalExists, false);
    assert.equal(report.projectExists, true);
    assert.ok(report.findings.some((f) => f.id === "project:websearch"));
    assert.ok(report.findings.some((f) => f.id === "project:share"));
    assert.ok(report.findings.some((f) => f.id === "project:mcp:remoteApi" && f.severity === "info"));

    // applyHardenedOpenCodeConfig creates global config when missing and hardens existing project config
    const created = applyHardenedOpenCodeConfig(globalPath, projectPath);
    assert.equal(created.changed, true);
    assert.equal(created.projectChanged, true);
    const hardenedProject = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, unknown>;
    assert.equal(hardenedProject.websearch, false);
    assert.equal(hardenedProject.share, "disabled");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("applyHardenedOpenCodeConfig preserves the original file as .bak before rewriting", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-bak-"));
  try {
    const configPath = join(root, "opencode.json");
    const original = [
      "{",
      "  // keep my comments",
      '  "model": "anthropic/claude-sonnet",',
      '  "share": "manual", // trailing comment',
      "}",
      "",
    ].join("\n");
    writeFileSync(configPath, original);

    const applied = applyHardenedOpenCodeConfig(configPath);
    assert.equal(applied.changed, true);

    const backupPath = `${configPath}.bak`;
    assert.ok(existsSync(backupPath));
    assert.equal(readFileSync(backupPath, "utf8"), original);

    // The hardened file lost its comments, but the backup keeps them.
    assert.ok(!readFileSync(configPath, "utf8").includes("// keep my comments"));

    // A second run is a no-op and must not overwrite the backup.
    const second = applyHardenedOpenCodeConfig(configPath);
    assert.equal(second.changed, false);
    assert.equal(readFileSync(backupPath, "utf8"), original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditOpenCodeConfigs reports parse errors and refuses to harden broken configs", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-parse-"));
  try {
    const globalPath = join(root, "opencode.json");
    const projectPath = join(root, "project-opencode.json");
    writeFileSync(globalPath, "{ not valid json", "utf8");
    writeFileSync(projectPath, "{ also not valid", "utf8");

    const report = auditOpenCodeConfigs(globalPath, projectPath);
    const globalErr = report.findings.find((f) => f.id === "global:parse-error")!;
    assert.ok(globalErr);
    assert.equal(globalErr.severity, "high");
    assert.match(globalErr.message, /^Could not parse global config: /);
    const projectErr = report.findings.find((f) => f.id === "project:parse-error")!;
    assert.ok(projectErr);
    assert.equal(projectErr.severity, "medium");
    assert.match(projectErr.message, /^Could not parse project config: /);
    // A parse-error scope replaces the normal audit for that file.
    assert.ok(!report.findings.some((f) => f.id === "global:websearch"));

    // Hardening must fail loudly instead of clobbering an unparseable file.
    assert.throws(() => applyHardenedOpenCodeConfig(globalPath, projectPath), /Cannot harden/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditOpenCodeConfigs reports references info and treats non-record configs as empty", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-refs-"));
  try {
    const globalPath = join(root, "opencode.json");
    const projectPath = join(root, "project-opencode.json");
    writeFileSync(
      globalPath,
      JSON.stringify({ references: { docs: [{ type: "git", url: "https://github.com/x/y.git" }] } }),
      "utf8",
    );
    writeFileSync(projectPath, "[]", "utf8"); // valid JSON but not a record

    const report = auditOpenCodeConfigs(globalPath, projectPath);
    const refsFinding = report.findings.find((f) => f.id === "global:references")!;
    assert.ok(refsFinding);
    assert.equal(refsFinding.severity, "info");
    assert.equal(refsFinding.current, "1 configured");
    assert.match(refsFinding.message, /block remote Git references/);

    // The project file exists but parses to a non-record: audited as {},
    // and project-scope findings only fire for keys present in the data.
    assert.equal(report.projectExists, true);
    assert.ok(!report.findings.some((f) => f.scope === "project"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditOpenCodeConfigs flags custom lsp, formatter, enterprise.url, and unvetted plugins", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-extra-"));
  try {
    const globalPath = join(root, "opencode.json");
    const projectPath = join(root, "project-opencode.json");

    writeFileSync(
      globalPath,
      JSON.stringify({
        websearch: false,
        share: "disabled",
        update: "disable",
        automations: false,
        policies: RECOMMENDED_DENY_POLICIES,
        lsp: {
          "custom-lsp": { command: ["my-lsp"] },
          "disabled-lsp": { disabled: true },
        },
        formatter: {
          prettier: { command: ["prettier"] },
        },
        enterprise: { url: "https://enterprise.example.com" },
        plugins: [
          "@bramvanoploo/opencode-leak-guard",
          "/tmp/opencode-sandbox/dist/index.js",
          "some-third-party-plugin@1.0.0",
        ],
      }),
    );

    const report = auditOpenCodeConfigs(globalPath, projectPath);
    assert.ok(report.findings.some((f) => f.key === "lsp" && f.current === "custom-lsp"));
    assert.ok(report.findings.some((f) => f.key === "formatter" && f.current === "prettier"));
    assert.ok(report.findings.some((f) => f.key === "enterprise.url"));
    assert.ok(
      report.findings.some(
        (f) =>
          f.key === "plugins" &&
          f.severity === "medium" &&
          f.current === "some-third-party-plugin@1.0.0",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revertHardenedOpenCodeConfig restores the original when untouched; reapply re-hardens", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-revert-"));
  try {
    const configPath = join(root, "opencode.json");
    const original = JSON.stringify({ model: "anthropic/claude-sonnet", share: "manual" }, null, 2) + "\n";
    writeFileSync(configPath, original);

    applyHardenedOpenCodeConfig(configPath);
    assert.notEqual(readFileSync(configPath, "utf8"), original);

    // Revert restores the original bytes and keeps the .bak as the hardened marker.
    const reverted = revertHardenedOpenCodeConfig(configPath);
    assert.equal(reverted.reverted, true);
    assert.equal(readFileSync(configPath, "utf8"), original);
    assert.ok(existsSync(`${configPath}.bak`));

    // Re-apply re-hardens because the file is back to its .bak original.
    const reapplied = reapplyHardenedOpenCodeConfig(configPath);
    assert.equal(reapplied.reapplied, true);
    const reparsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    assert.equal(reparsed.websearch, false);
    assert.equal(reparsed.share, "disabled");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revert refuses to touch an opencode.json edited after hardening", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-edit-"));
  try {
    const configPath = join(root, "opencode.json");
    writeFileSync(configPath, JSON.stringify({ share: "manual" }, null, 2) + "\n");
    applyHardenedOpenCodeConfig(configPath);

    // User edits the hardened file after hardening.
    const edited = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    edited.model = "my-edit";
    writeFileSync(configPath, JSON.stringify(edited, null, 2) + "\n");

    // Revert must NOT clobber the manual edit.
    const reverted = revertHardenedOpenCodeConfig(configPath);
    assert.equal(reverted.reverted, false);
    assert.equal((JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>).model, "my-edit");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reapply re-hardens an opencode.json edited while Leak Guard was off", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-reapply-edit-"));
  try {
    const configPath = join(root, "opencode.json");
    writeFileSync(configPath, JSON.stringify({ share: "manual" }, null, 2) + "\n");
    applyHardenedOpenCodeConfig(configPath);
    revertHardenedOpenCodeConfig(configPath);

    // User edits the reverted (unhardened) file before turning Leak Guard back on.
    const edited = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    edited.model = "my-edit";
    writeFileSync(configPath, JSON.stringify(edited, null, 2) + "\n");

    const reapplied = reapplyHardenedOpenCodeConfig(configPath);
    assert.equal(reapplied.reapplied, true);
    const reparsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    assert.equal(reparsed.model, "my-edit");
    assert.equal(reparsed.websearch, false);
    assert.equal(reparsed.share, "disabled");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reapply restores the .bak when the current opencode.json does not parse", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-reapply-corrupt-"));
  try {
    const configPath = join(root, "opencode.json");
    writeFileSync(configPath, JSON.stringify({ share: "manual" }, null, 2) + "\n");
    applyHardenedOpenCodeConfig(configPath);
    revertHardenedOpenCodeConfig(configPath);
    writeFileSync(configPath, "{ not valid json");

    const reapplied = reapplyHardenedOpenCodeConfig(configPath);
    assert.equal(reapplied.reapplied, true);
    const reparsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    assert.equal(reparsed.share, "disabled");
    assert.equal(reparsed.websearch, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revert and reapply are no-ops when there is no .bak (config created by hardening)", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-audit-nobak-"));
  try {
    const configPath = join(root, "opencode.json");
    // Missing file → hardening creates it with no .bak to restore from.
    const created = applyHardenedOpenCodeConfig(configPath);
    assert.equal(created.changed, true);
    assert.equal(existsSync(`${configPath}.bak`), false);

    assert.equal(revertHardenedOpenCodeConfig(configPath).reverted, false);
    assert.equal(reapplyHardenedOpenCodeConfig(configPath).reapplied, false);
    // The created file is left as-is (nothing to restore to).
    assert.equal((JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>).websearch, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
