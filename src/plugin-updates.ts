import { execFile } from "node:child_process";
import { existsSync, readFileSync, type PathLike } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  matchesCompanionSpec,
  TRIAD_PLUGINS,
  type CompanionPluginStatus,
  type LoadedPluginInfo,
  type TriadPluginDef,
  type TriadPluginId,
} from "./companions.js";

const execFileAsync = promisify(execFile);

export interface PluginUpdateInfo {
  id: TriadPluginId;
  packageName: string;
  title: string;
  installedVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  checkedAt?: number;
}

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const clean = v.trim().replace(/^v/i, "");
    const dashIdx = clean.indexOf("-");
    const core = dashIdx === -1 ? clean : clean.slice(0, dashIdx);
    const pre = dashIdx === -1 ? "" : clean.slice(dashIdx + 1);
    const parts = core.split(".").map((n) => Number.parseInt(n, 10));
    return {
      major: Number.isFinite(parts[0]) ? parts[0] : 0,
      minor: Number.isFinite(parts[1]) ? parts[1] : 0,
      patch: Number.isFinite(parts[2]) ? parts[2] : 0,
      pre: pre ?? "",
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre === pb.pre) return 0;
  return pa.pre > pb.pre ? 1 : -1;
}

export function isNewerVersion(latest: string, current: string): boolean {
  if (!latest.trim() || !current.trim()) return false;
  return compareSemver(latest, current) > 0;
}

function readPackageVersionFromFile(pkgJsonPath: PathLike): string | undefined {
  try {
    if (!existsSync(pkgJsonPath)) return undefined;
    const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function readSelfPluginVersion(): string | undefined {
  for (const rel of ["../package.json", "../../package.json"]) {
    try {
      const version = readPackageVersionFromFile(new URL(rel, import.meta.url));
      if (version) return version;
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

export function resolveInstalledPluginVersion(
  def: TriadPluginDef,
  loadedPlugins: ReadonlyArray<LoadedPluginInfo>,
  selfId: TriadPluginId,
  selfVersion?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (def.id === selfId && selfVersion) {
    return selfVersion;
  }

  const loaded = loadedPlugins.find((p) => {
    if (p.id === def.id) return true;
    if (p.source?.type === "package" && typeof p.source.target === "string") {
      return matchesCompanionSpec(p.source.target, def);
    }
    if (p.source?.type === "local" && typeof p.source.path === "string") {
      return matchesCompanionSpec(p.source.path, def);
    }
    return false;
  });

  if (loaded?.source?.type === "local" && typeof loaded.source.path === "string") {
    const v = readPackageVersionFromFile(join(loaded.source.path, "package.json"));
    if (v) return v;
  }

  const cacheRoot = env.XDG_CACHE_HOME?.trim() || join(homedir(), ".cache");
  const configRoot = env.OPENCODE_CONFIG_DIR?.trim() || env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  const candidates = [
    join(cacheRoot, "opencode", "node_modules", def.packageName, "package.json"),
    join(configRoot, "opencode", "node_modules", def.packageName, "package.json"),
    join(homedir(), ".opencode", "node_modules", def.packageName, "package.json"),
  ];
  for (const candidate of candidates) {
    const v = readPackageVersionFromFile(candidate);
    if (v) return v;
  }

  return undefined;
}

export async function defaultFetchLatestNpmVersion(packageName: string): Promise<string | undefined> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === "string" && data.version.trim() ? data.version.trim() : undefined;
  } catch {
    return undefined;
  }
}

export async function defaultUpdateOpenCodePlugin(packageName: string): Promise<void> {
  await execFileAsync("opencode", ["plugin", "update", packageName], {
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  });
}

export interface PluginUpdateTrackerDeps {
  fetchLatestVersion?: (packageName: string) => Promise<string | undefined>;
  updatePlugin?: (packageName: string) => Promise<void>;
  now?: () => number;
  selfVersion?: string;
  env?: NodeJS.ProcessEnv;
}

export function createPluginUpdateTracker(selfId: TriadPluginId, deps: PluginUpdateTrackerDeps = {}) {
  const fetchLatest = deps.fetchLatestVersion ?? defaultFetchLatestNpmVersion;
  const updateFn = deps.updatePlugin ?? defaultUpdateOpenCodePlugin;
  const now = deps.now ?? (() => Date.now());
  const selfVersion = deps.selfVersion ?? readSelfPluginVersion();
  const env = deps.env ?? process.env;

  const cache = new Map<TriadPluginId, PluginUpdateInfo>();
  const updatedInSession = new Set<TriadPluginId>();
  let lastCheckedAt = 0;
  let inFlightCheck: Promise<ReadonlyMap<TriadPluginId, PluginUpdateInfo>> | null = null;

  const computeEntry = (
    def: TriadPluginDef,
    loadedPlugins: ReadonlyArray<LoadedPluginInfo>,
    latestVersion?: string,
    checkedAt?: number,
  ): PluginUpdateInfo => {
    const installedVersion = resolveInstalledPluginVersion(def, loadedPlugins, selfId, selfVersion, env);
    const prev = cache.get(def.id);
    const effectiveLatest = latestVersion ?? prev?.latestVersion;
    const updateAvailable =
      !updatedInSession.has(def.id) &&
      Boolean(installedVersion && effectiveLatest) &&
      isNewerVersion(effectiveLatest!, installedVersion!);
    return {
      id: def.id,
      packageName: def.packageName,
      title: def.title,
      ...(installedVersion !== undefined ? { installedVersion } : {}),
      ...(effectiveLatest !== undefined ? { latestVersion: effectiveLatest } : {}),
      updateAvailable,
      ...(checkedAt !== undefined
        ? { checkedAt }
        : prev?.checkedAt !== undefined
          ? { checkedAt: prev.checkedAt }
          : {}),
    };
  };

  return {
    async checkAll(
      loadedPlugins: ReadonlyArray<LoadedPluginInfo>,
      forceRefresh = false,
    ): Promise<ReadonlyMap<TriadPluginId, PluginUpdateInfo>> {
      const ts = now();
      if (!forceRefresh && lastCheckedAt > 0 && ts - lastCheckedAt < UPDATE_CHECK_INTERVAL_MS) {
        for (const def of TRIAD_PLUGINS) {
          cache.set(def.id, computeEntry(def, loadedPlugins));
        }
        return cache;
      }

      if (inFlightCheck) {
        return inFlightCheck;
      }

      inFlightCheck = (async () => {
        try {
          await Promise.all(
            TRIAD_PLUGINS.map(async (def) => {
              const installedVersion = resolveInstalledPluginVersion(def, loadedPlugins, selfId, selfVersion, env);
              if (!installedVersion && def.id !== selfId) {
                cache.set(def.id, computeEntry(def, loadedPlugins, undefined, ts));
                return;
              }
              const latest = await fetchLatest(def.packageName);
              cache.set(def.id, computeEntry(def, loadedPlugins, latest, ts));
            }),
          );
          lastCheckedAt = ts;
          return cache;
        } finally {
          inFlightCheck = null;
        }
      })();
      return inFlightCheck;
    },

    getSelfStatus(loadedPlugins: ReadonlyArray<LoadedPluginInfo>): PluginUpdateInfo {
      const def = TRIAD_PLUGINS.find((p) => p.id === selfId)!;
      const entry = computeEntry(def, loadedPlugins);
      cache.set(def.id, entry);
      return entry;
    },

    enrichCompanions(
      companions: ReadonlyArray<CompanionPluginStatus>,
      loadedPlugins: ReadonlyArray<LoadedPluginInfo>,
    ): Array<CompanionPluginStatus & { installedVersion?: string; latestVersion?: string; updateAvailable: boolean }> {
      return companions.map((c) => {
        const def = TRIAD_PLUGINS.find((p) => p.id === c.id)!;
        const info = computeEntry(def, loadedPlugins);
        cache.set(def.id, info);
        return {
          ...c,
          ...(info.installedVersion !== undefined ? { installedVersion: info.installedVersion } : {}),
          ...(info.latestVersion !== undefined ? { latestVersion: info.latestVersion } : {}),
          updateAvailable: c.installed && info.updateAvailable,
        };
      });
    },

    async updateTarget(
      target: TriadPluginId | "all",
      loadedPlugins: ReadonlyArray<LoadedPluginInfo>,
    ): Promise<{ ok: boolean; message: string }> {
      const candidates =
        target === "all"
          ? TRIAD_PLUGINS.filter((def) => {
              const info = computeEntry(def, loadedPlugins);
              return info.updateAvailable;
            })
          : TRIAD_PLUGINS.filter((def) => def.id === target);

      if (candidates.length === 0) {
        return {
          ok: target === "all",
          message: target === "all" ? "All installed security plugins are up to date." : `Unknown plugin: ${target}`,
        };
      }

      const updated: string[] = [];
      for (const def of candidates) {
        try {
          await updateFn(def.packageName);
          updatedInSession.add(def.id);
          const current = cache.get(def.id);
          if (current) {
            cache.set(def.id, { ...current, updateAvailable: false });
          }
          updated.push(def.title);
        } catch (error) {
          const err = error as NodeJS.ErrnoException & { stderr?: string };
          if (err.code === "ENOENT") {
            return {
              ok: false,
              message: `OpenCode CLI ("opencode") was not found on PATH. Run manually: opencode plugin update ${def.packageName}`,
            };
          }
          const detail = err.stderr?.trim() || (error instanceof Error ? error.message : String(error));
          const prefix = updated.length > 0 ? `Updated ${updated.join(" and ")}; ` : "";
          return {
            ok: false,
            message: `${prefix}Failed to update ${def.packageName}: ${detail}`,
          };
        }
      }

      return {
        ok: true,
        message: `Updated ${updated.join(", ")}. Restart OpenCode to activate.`,
      };
    },
  };
}
