import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  COMPANION_PLUGINS,
  defaultInstallOpenCodePlugin,
  detectCompanionPlugins,
  installCompanionPlugins,
  matchesCompanionSpec,
} from "../src/companions.js";
import {
  compareSemver,
  createPluginUpdateTracker,
  isNewerVersion,
  UPDATE_CHECK_INTERVAL_MS,
} from "../src/plugin-updates.js";

test("matchesCompanionSpec recognizes npm, versioned, and local path specs", () => {
  const sandboxDef = COMPANION_PLUGINS[0]!;
  assert.equal(matchesCompanionSpec("@bramvanoploo/opencode-sandbox", sandboxDef), true);
  assert.equal(matchesCompanionSpec("@bramvanoploo/opencode-sandbox@0.8.0", sandboxDef), true);
  assert.equal(matchesCompanionSpec("opencode-sandbox@latest", sandboxDef), true);
  assert.equal(matchesCompanionSpec("/home/user/Projects/opencode-sandbox", sandboxDef), true);
  assert.equal(matchesCompanionSpec("/home/user/Projects/opencode-mcp-sandbox", sandboxDef), false);
});

test("detectCompanionPlugins detects missing, active, failed, and pendingRestart states", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-comp-"));
  const globalPath = join(root, "opencode.json");
  const projectPath = join(root, "project-opencode.json");

  try {
    writeFileSync(
      globalPath,
      JSON.stringify({ plugins: ["@bramvanoploo/opencode-mcp-sandbox@latest"] }),
      "utf8",
    );
    writeFileSync(
      projectPath,
      JSON.stringify({ plugin: ["/workspace/opencode-sandbox"] }),
      "utf8",
    );

    const status = detectCompanionPlugins(
      [
        {
          id: "opencode-sandbox",
          source: { type: "local", path: "/workspace/opencode-sandbox" },
          state: { status: "active" },
        },
      ],
      globalPath,
      projectPath,
    );

    const sb = status.find((c) => c.id === "opencode-sandbox")!;
    const mcp = status.find((c) => c.id === "opencode-mcp-sandbox")!;
    assert.equal(sb.installed, true);
    assert.equal(sb.active, true);
    assert.equal(sb.pendingRestart, false);

    assert.equal(mcp.installed, true);
    assert.equal(mcp.active, false);
    assert.equal(mcp.pendingRestart, true);

    const failedStatus = detectCompanionPlugins(
      [
        {
          id: "opencode-sandbox",
          state: { status: "failed", error: "missing srt binary" },
        },
      ],
      join(root, "missing.json"),
      join(root, "missing.json"),
    );
    const failedSb = failedStatus.find((c) => c.id === "opencode-sandbox")!;
    const missingMcp = failedStatus.find((c) => c.id === "opencode-mcp-sandbox")!;
    assert.equal(failedSb.installed, true);
    assert.equal(failedSb.active, false);
    assert.equal(failedSb.failedError, "missing srt binary");
    assert.equal(missingMcp.installed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installCompanionPlugins installs missing plugins and handles CLI errors", async () => {
  const initial = detectCompanionPlugins([], "/nonexistent/a.json", "/nonexistent/b.json");
  const installedCalls: string[] = [];

  const resAll = await installCompanionPlugins("all", initial, async (pkg) => {
    installedCalls.push(pkg);
  });
  assert.equal(resAll.ok, true);
  assert.deepEqual(installedCalls, [
    "@bramvanoploo/opencode-sandbox",
    "@bramvanoploo/opencode-mcp-sandbox",
  ]);
  assert.match(resAll.message, /Restart OpenCode/);

  const enoent = await installCompanionPlugins("opencode-sandbox", initial, async () => {
    const err = new Error("spawn opencode ENOENT") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  });
  assert.equal(enoent.ok, false);
  assert.match(enoent.message, /opencode plugin add @bramvanoploo\/opencode-sandbox/);
});

test("matchesCompanionSpec handles empty, scoped-no-version, and index.js path specs", () => {
  const sandboxDef = COMPANION_PLUGINS[0]!;
  assert.equal(matchesCompanionSpec("", sandboxDef), false);
  assert.equal(matchesCompanionSpec("   ", sandboxDef), false);
  // Scoped name without a slash: stripPackageVersion returns it verbatim, no match.
  assert.equal(matchesCompanionSpec("@bramvanoploo", sandboxDef), false);
  // index.js/index.ts inside a directory named after the companion matches.
  assert.equal(matchesCompanionSpec("/x/opencode-sandbox/index.js", sandboxDef), true);
  assert.equal(matchesCompanionSpec("C:\\x\\opencode-sandbox\\index.ts", sandboxDef), true);
  assert.equal(matchesCompanionSpec("/x/other-plugin/index.js", sandboxDef), false);
  assert.equal(matchesCompanionSpec("/x/opencode-sandbox.js", sandboxDef), true);
});

test("detectCompanionPlugins matches package-source plugins and tolerates bad config files", () => {
  const root = mkdtempSync(join(tmpdir(), "lg-comp-pkg-"));
  try {
    const malformedPath = join(root, "malformed.json");
    const arrayPath = join(root, "array.json");
    writeFileSync(malformedPath, "{ not json at all", "utf8");
    writeFileSync(arrayPath, "[]", "utf8");

    // Loaded via a package source with a versioned target.
    const status = detectCompanionPlugins(
      [
        {
          source: { type: "package", target: "@bramvanoploo/opencode-sandbox@1.2.3" },
          state: { status: "active" },
        },
      ],
      malformedPath,
      arrayPath,
    );
    const sb = status.find((c) => c.id === "opencode-sandbox")!;
    assert.equal(sb.active, true);
    assert.equal(sb.installed, true);
    assert.equal(sb.failedError, undefined);

    // Malformed and non-record configs contribute no specs but must not throw.
    const none = detectCompanionPlugins([], malformedPath, arrayPath);
    assert.ok(none.every((c) => !c.installed && !c.active));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installCompanionPlugins short-circuits installed targets and reports failure details", async () => {
  const initial = detectCompanionPlugins([], "/nonexistent/a.json", "/nonexistent/b.json");
  const installedStatuses = initial.map((c) => ({ ...c, installed: true, active: true }));
  const shouldNotRun = async (): Promise<never> => {
    throw new Error("installFn must not run for installed plugins");
  };

  const allDone = await installCompanionPlugins("all", installedStatuses, shouldNotRun);
  assert.equal(allDone.ok, true);
  assert.equal(allDone.message, "All companion sandbox plugins are already installed.");

  const oneDone = await installCompanionPlugins("opencode-sandbox", installedStatuses, shouldNotRun);
  assert.equal(oneDone.ok, true);
  assert.equal(oneDone.message, "opencode-sandbox is already installed.");

  // stderr detail wins over the generic message.
  const stderrRes = await installCompanionPlugins("opencode-sandbox", initial, async () => {
    const err = new Error("cmd failed") as NodeJS.ErrnoException & { stderr?: string };
    err.stderr = "  npm ERR! 404 Not Found  ";
    throw err;
  });
  assert.equal(stderrRes.ok, false);
  assert.match(stderrRes.message, /Failed to install @bramvanoploo\/opencode-sandbox: npm ERR! 404 Not Found$/);

  // Non-Error throws fall back to String(error).
  const plainRes = await installCompanionPlugins("opencode-sandbox", initial, async () => {
    throw "plain string failure";
  });
  assert.equal(plainRes.ok, false);
  assert.match(plainRes.message, /Failed to install @bramvanoploo\/opencode-sandbox: plain string failure$/);
});

test("defaultInstallOpenCodePlugin shells out to the opencode CLI", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-comp-cli-"));
  const binDir = join(root, "bin");
  const argsFile = join(root, "args.txt");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(
    join(binDir, "opencode"),
    `#!/bin/sh\necho "$@" > ${JSON.stringify(argsFile)}\n`,
    { mode: 0o755 },
  );

  const originalPath = process.env.PATH;
  try {
    process.env.PATH = `${binDir}:${originalPath ?? ""}`;
    await defaultInstallOpenCodePlugin("@bramvanoploo/opencode-sandbox");
    assert.equal(readFileSync(argsFile, "utf8").trim(), "plugin add @bramvanoploo/opencode-sandbox");

    // A failing CLI surfaces as a rejection.
    writeFileSync(join(binDir, "opencode"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await assert.rejects(() => defaultInstallOpenCodePlugin("@bramvanoploo/opencode-sandbox"), /Command failed/);
  } finally {
    process.env.PATH = originalPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test("compareSemver and isNewerVersion compare semantic versions accurately", () => {
  assert.equal(isNewerVersion("0.6.0", "0.5.2"), true);
  assert.equal(isNewerVersion("1.0.0", "1.0.0-beta.1"), true);
  assert.equal(isNewerVersion("0.5.2", "0.5.2"), false);
  assert.equal(isNewerVersion("0.5.1", "0.5.2"), false);
  assert.equal(compareSemver("v1.2.3", "1.2.3"), 0);
});

test("createPluginUpdateTracker checks periodically, enriches companions, and updates plugins", async () => {
  const root = mkdtempSync(join(tmpdir(), "lg-upd-"));
  const sandboxDir = join(root, "opencode-sandbox");
  mkdirSync(sandboxDir, { recursive: true });
  writeFileSync(join(sandboxDir, "package.json"), JSON.stringify({ version: "0.8.0" }), "utf8");

  try {
    let nowMs = 1_000_000;
    let fetchCalls = 0;
    const updatedPackages: string[] = [];

    const tracker = createPluginUpdateTracker("opencode-leak-guard", {
      selfVersion: "0.5.2",
      now: () => nowMs,
      env: { XDG_CACHE_HOME: root, XDG_CONFIG_HOME: root },
      fetchLatestVersion: async (pkg) => {
        fetchCalls++;
        if (pkg === "@bramvanoploo/opencode-leak-guard") return "0.6.0";
        if (pkg === "@bramvanoploo/opencode-sandbox") return "0.8.1";
        return undefined;
      },
      updatePlugin: async (pkg) => {
        updatedPackages.push(pkg);
      },
    });

    const loaded = [
      { id: "opencode-sandbox", source: { type: "local", path: sandboxDir }, state: { status: "active" } },
    ];

    await tracker.checkAll(loaded);
    assert.equal(fetchCalls, 2);

    // Within TTL window, checkAll does not re-fetch.
    nowMs += 1000;
    await tracker.checkAll(loaded);
    assert.equal(fetchCalls, 2);

    // After TTL window, checkAll refreshes.
    nowMs += UPDATE_CHECK_INTERVAL_MS + 1;
    await tracker.checkAll(loaded);
    assert.equal(fetchCalls, 4);

    const self = tracker.getSelfStatus(loaded);
    assert.equal(self.updateAvailable, true);
    assert.equal(self.installedVersion, "0.5.2");
    assert.equal(self.latestVersion, "0.6.0");

    const baseCompanions = detectCompanionPlugins(loaded, "/nonexistent/a.json", "/nonexistent/b.json");
    const enriched = tracker.enrichCompanions(baseCompanions, loaded);
    const sb = enriched.find((c) => c.id === "opencode-sandbox")!;
    assert.equal(sb.updateAvailable, true);
    assert.equal(sb.installedVersion, "0.8.0");
    assert.equal(sb.latestVersion, "0.8.1");

    const res = await tracker.updateTarget("all", loaded);
    assert.equal(res.ok, true);
    assert.deepEqual(updatedPackages, [
      "@bramvanoploo/opencode-sandbox",
      "@bramvanoploo/opencode-leak-guard",
    ]);
    assert.equal(tracker.getSelfStatus(loaded).updateAvailable, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
