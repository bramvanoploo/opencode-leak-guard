import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { isRecord, LOCAL_SERVICE_INTEGRATIONS, parseJsonc } from "./config.js";

export interface ConfiguredInferenceServers {
  providerIds: string[];
  baseUrls: string[];
}

const LOCAL_SERVICE_SET = new Set<string>(LOCAL_SERVICE_INTEGRATIONS);

const KNOWN_CLOUD_PROVIDERS = new Set<string>([
  "opencode",
  "anthropic",
  "openai",
  "google",
  "googlevertex",
  "google-vertex",
  "githubcopilot",
  "github-copilot",
  "claudeagent",
  "claude-agent",
  "amazonbedrock",
  "amazon-bedrock",
  "bedrock",
  "vertex",
  "azure",
  "openrouter",
  "mistral",
  "gitlab",
  "deepseek",
  "xai",
  "groq",
  "cohere",
  "perplexity",
  "togetherai",
  "fireworks",
]);

const URL_KEYS = ["baseURL", "baseUrl", "url", "endpoint", "api"] as const;

export function normalizeInferenceBaseUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return undefined;

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    // Allow bare host:port(/path) or [ipv6]:port(/path) entries from user configs.
    if (/^(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+):\d+(\/.*)?$/.test(candidate)) {
      candidate = `http://${candidate}`;
    } else {
      return undefined;
    }
  }

  try {
    const parsed = new URL(candidate);
    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:" &&
      parsed.protocol !== "ws:" &&
      parsed.protocol !== "wss:"
    ) {
      return undefined;
    }
    if (!parsed.hostname) return undefined;
    return candidate;
  } catch {
    return undefined;
  }
}

function collectUrlsFromObject(obj: unknown, out: string[]): void {
  if (!isRecord(obj)) return;
  for (const key of URL_KEYS) {
    const val = obj[key];
    if (typeof val === "string") {
      const normalized = normalizeInferenceBaseUrl(val);
      if (normalized) out.push(normalized);
    } else if (key === "api" && isRecord(val)) {
      for (const nestedKey of ["url", "baseURL", "baseUrl", "endpoint"] as const) {
        const normalized = normalizeInferenceBaseUrl(val[nestedKey]);
        if (normalized) out.push(normalized);
      }
    }
  }
}

function extractProviderUrls(entry: unknown): string[] {
  if (!isRecord(entry)) return [];
  const urls: string[] = [];
  collectUrlsFromObject(entry, urls);
  collectUrlsFromObject(entry.options, urls);
  collectUrlsFromObject(entry.settings, urls);

  if (isRecord(entry.models)) {
    for (const modelEntry of Object.values(entry.models)) {
      if (!isRecord(modelEntry)) continue;
      collectUrlsFromObject(modelEntry, urls);
      collectUrlsFromObject(modelEntry.options, urls);
      collectUrlsFromObject(modelEntry.settings, urls);
    }
  }
  return urls;
}

function addProviderIdFromModelSpec(spec: unknown, addProvider: (id: string) => void): void {
  if (typeof spec !== "string") return;
  const slash = spec.indexOf("/");
  if (slash <= 0) return;
  const providerId = spec.slice(0, slash).trim();
  if (LOCAL_SERVICE_SET.has(providerId.toLowerCase())) {
    addProvider(providerId);
  }
}

export function extractInferenceServersFromOpenCodeData(data: unknown): ConfiguredInferenceServers {
  if (!isRecord(data)) return { providerIds: [], baseUrls: [] };

  const providerIds: string[] = [];
  const seenProviders = new Set<string>();
  const baseUrls: string[] = [];
  const seenUrls = new Set<string>();

  const addProvider = (id: string) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seenProviders.has(key)) return;
    seenProviders.add(key);
    providerIds.push(trimmed);
  };

  const addUrl = (url: string) => {
    if (seenUrls.has(url)) return;
    seenUrls.add(url);
    baseUrls.push(url);
  };

  for (const mapKey of ["provider", "providers"] as const) {
    const map = data[mapKey];
    if (!isRecord(map)) continue;
    for (const [providerId, entry] of Object.entries(map)) {
      if (isRecord(entry) && entry.disabled === true) continue;
      const urls = extractProviderUrls(entry);
      for (const url of urls) addUrl(url);

      if (
        urls.length > 0 ||
        LOCAL_SERVICE_SET.has(providerId.toLowerCase()) ||
        !KNOWN_CLOUD_PROVIDERS.has(providerId.toLowerCase())
      ) {
        addProvider(providerId);
      }
    }
  }

  addProviderIdFromModelSpec(data.model, addProvider);
  addProviderIdFromModelSpec(data.small_model, addProvider);

  for (const agentsKey of ["agent", "agents"] as const) {
    const agents = data[agentsKey];
    if (!isRecord(agents)) continue;
    for (const agentEntry of Object.values(agents)) {
      if (isRecord(agentEntry)) {
        addProviderIdFromModelSpec(agentEntry.model, addProvider);
      }
    }
  }

  return { providerIds, baseUrls };
}

function readOpenCodeConfigData(configPath: string): unknown {
  const candidates = [configPath];
  const dir = dirname(configPath);
  if (configPath.endsWith(".json")) {
    candidates.unshift(join(dir, "opencode.jsonc"));
  } else if (configPath.endsWith(".jsonc")) {
    candidates.push(join(dir, "opencode.json"));
  }

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      return parseJsonc(readFileSync(candidate, "utf8"));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function loadConfiguredInferenceServers(
  globalOpenCodePath: string,
  projectOpenCodePath?: string,
): ConfiguredInferenceServers {
  const providerIds: string[] = [];
  const seenProviders = new Set<string>();
  const baseUrls: string[] = [];
  const seenUrls = new Set<string>();

  const mergeFrom = (data: unknown) => {
    const extracted = extractInferenceServersFromOpenCodeData(data);
    for (const id of extracted.providerIds) {
      const key = id.toLowerCase();
      if (!seenProviders.has(key)) {
        seenProviders.add(key);
        providerIds.push(id);
      }
    }
    for (const url of extracted.baseUrls) {
      if (!seenUrls.has(url)) {
        seenUrls.add(url);
        baseUrls.push(url);
      }
    }
  };

  mergeFrom(readOpenCodeConfigData(globalOpenCodePath));
  if (projectOpenCodePath && projectOpenCodePath !== globalOpenCodePath) {
    mergeFrom(readOpenCodeConfigData(projectOpenCodePath));
  }

  return { providerIds, baseUrls };
}

export function areConfiguredInferenceServersEqual(
  a: ConfiguredInferenceServers,
  b: ConfiguredInferenceServers,
): boolean {
  if (a.providerIds.length !== b.providerIds.length || a.baseUrls.length !== b.baseUrls.length) {
    return false;
  }
  return (
    a.providerIds.every((id, i) => id === b.providerIds[i]) &&
    a.baseUrls.every((url, i) => url === b.baseUrls[i])
  );
}
