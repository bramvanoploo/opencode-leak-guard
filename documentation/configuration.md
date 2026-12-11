# Configuration & Presets

`@bramvanoploo/opencode-leak-guard` reads its configuration from:

- **Global:** `~/.config/opencode/leak-guard.json` (respects `$XDG_CONFIG_HOME`)
- **Project:** `.opencode/leak-guard.json` (optional; JSONC comments and trailing commas supported)

## Built-in Presets

| Preset | Summary |
| :--- | :--- |
| `balanced` *(default)* | Guards `webfetch` redirects & private IPs, blocks remote `references`, asks permission before each `websearch` query, and redacts secrets in LLM payloads & push notifications; `integrations`, `skills`, and cloud AI stay available. |
| `lockdown` | Blocks `websearch`, `webfetch`, remote `references`, non-allowlisted `skills`, and `push`; disables every integration connection method; restricts LLM requests to `localOnly` endpoints (`localhost`, the `127.0.0.0/8` loopback range, `::1`) while allowing local AI service providers (`ollama`, `lmstudio`, `llamacpp`, `local`, `vllm`, `localai`). |
| `audit-only` | Disables runtime blocking; keeps `opencode.json` auditing and status reporting active. |

## Custom Presets

When the current config differs from the selected preset, **Save current as preset** appears under **Quick Protection Levels** in **Settings → Leak Guard**. Custom presets:

- each preset gets its own file — `<sanitized-name>.leak-guard.json`, the name lowercased with spaces and other punctuation replaced by `-` (e.g. "My Strict Preset" → `my-strict-preset.leak-guard.json`) — in the config directory of the scope it was saved from: the global `~/.config/opencode/` folder for the Global tab, or the project's `.opencode/` folder for a project tab (so project presets can be committed and reused from the repository, and any preset file can be copied into another project's `.opencode/` folder);
- need a unique name that does not collide with a built-in preset name or id, nor with a preset in the other scope;
- saving a config identical to an existing preset is blocked — the GUI offers to **Switch to** the matching preset instead of creating a duplicate;
- can be deleted from the preset list;
- the TUI's **Leak Guard: Switch preset** only offers the three built-in presets.

## Example `leak-guard.json`

```jsonc
{
  "enabled": true,
  "preset": "balanced",
  "showBubble": true,
  "showHeaderButton": true,
  "loadProjectConfig": true,
  "websearch": {
    "mode": "prompt", // "block" | "prompt" | "allow"
    "blockedTools": ["websearch", "codesearch"]
  },
  "webfetch": {
    "mode": "redirect-guard", // "redirect-guard" | "block" | "allow"
    "maxRedirects": 5,
    "allowedDomains": [],
    "deniedDomains": ["pastebin.com", "*.ngrok.io"],
    "blockPrivateIps": true
  },
  "references": {
    "mode": "block-remote", // "block-remote" | "allowlist" | "allow"
    "allowedUrls": []
  },
  "integrations": {
    "disabledIds": [], // turn specific integrations off (per-integration on/off toggles)
    "connectDisabledIds": [], // block specific integrations from new connections
    "disabledConnectMethods": [] // e.g. ["oauth", "env"]
  },
  "mcp": {
    "disabledIds": [], // turn specific MCP servers off (per-server on/off toggles)
    "sandboxedIds": [], // run specific LOCAL MCP servers in an OS-level sandbox (per-server sandbox toggles)
    "sandboxAllowedDomains": {} // per-server network allowlists, e.g. { "exa": ["exa.ai", "*.example.com"] }; empty = block all network
  },
  "skills": {
    "mode": "allow", // "allow" | "allowlist" | "block"
    "allowedIds": []
  },
  "agents": {
    "disabledTools": []
  },
  "push": {
    "mode": "redact" // "block" | "redact" | "allow"
  },
  "llmGuard": {
    "secretScan": "redact", // "block" | "redact" | "off"
    "customPatterns": [],
    "localOnly": false,
    "allowedProviders": [],
    "allowedBaseUrls": []
  }
}
```

`showBubble` and `showHeaderButton` control the desktop UI: the prompt bubble above the input and the toggle button in the window header. Both can also be flipped under **Settings → Leak Guard → Display & Controls** in OpenCode Desktop.

## Project Overrides

A repository's `.opencode/leak-guard.json` **fully overrides** the global config for that project. Every option the project sets wins; options it leaves unset fall back to the global value. This includes:

- The master `enabled` flag — a project can turn Leak Guard off for itself even when it is on globally.
- Containment modes — `websearch.mode`, `webfetch.mode`, `references.mode`, `skills.mode`, `push.mode`, and `llmGuard.secretScan`.
- Hardening flags — `webfetch.blockPrivateIps` and `llmGuard.localOnly` can be set per project.
- Allow-lists — `webfetch.allowedDomains`, `references.allowedUrls`, `skills.allowedIds`, `llmGuard.allowedBaseUrls`, and `llmGuard.allowedProviders` can be set per project.
- Arrays and maps — `websearch.blockedTools`, `webfetch.deniedDomains`, `integrations.disabledIds`, `integrations.connectDisabledIds`, `integrations.disabledConnectMethods`, `mcp.disabledIds`, `mcp.sandboxedIds`, `mcp.sandboxAllowedDomains`, `agents.disabledTools`, and `llmGuard.customPatterns` are replaced by the project's values, not merged with the global ones. To keep a global entry, list it in the project config as well.

`showBubble`, `showHeaderButton`, and `loadProjectConfig` remain global-only. Custom presets can be project-scoped: **Save current as preset** on a project tab writes the preset into its own `<sanitized-name>.leak-guard.json` file in this project's `.opencode/` folder and points `preset` at it, so it can be committed and reused by everyone working on the repository. Project preset files merge with the global ones (deduplicated by id); global presets stay usable from the project scope. Policy rewrites never touch preset files — the main config never carries a preset list. Legacy inline `customPresets` arrays in a main config file are migrated into per-preset files on the next load/save.

## MCP Server Sandboxing

`mcp.sandboxedIds` lists LOCAL MCP servers (those started from a `command`, not a remote URL) to run inside an OS-level sandbox, powered by [`@bramvanoploo/sandbox-runtime`](https://www.npmjs.com/package/@bramvanoploo/sandbox-runtime) — Seatbelt on macOS, bubblewrap on Linux. The toggles live under **Settings → Leak Guard → MCP servers**; each row shows whether the server is **Local** or **Remote**, only local servers show a sandbox switch, and remote (URL) servers cannot be sandboxed. Expanding a sandboxed local server's row reveals its network allowlist editor.

Sandbox behaviour:

- **Filesystem isolation** — a sandboxed server cannot read common credential locations (`~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.kube`, `~/.azure`, `~/.git-credentials`, `~/.netrc`, `~/.npmrc`, `~/.pypirc`, `~/.config/gh`) and can only write to a temporary folder.
- **Network blocked by default** — a sandboxed server cannot reach anything until you whitelist the domains or IPs it may reach. Each server has its own allowlist in `mcp.sandboxAllowedDomains` (keyed by server id), and each sandboxed server runs in its own sandbox session, so allowlists are isolated per server. Entries are hostnames or IP addresses (with optional `*.` wildcards, e.g. `*.example.com`); **ports are not supported**.

Notes:

- Sandboxing rewrites how the server process is spawned, so turning a sandbox on or off **restarts that server**; the change applies when the server (re)starts. Editing a server's network allowlist does **not** restart it — the change applies live.
- Sandboxing is opt-in (off by default) and only active when the platform supports it and — on Linux — `bubblewrap` and `socat` are installed. When it is unavailable, the settings GUI shows why and disables the toggles.
- The sandbox runtime is loaded lazily and initialized only once a server is actually sandboxed, so users who never sandbox pay no runtime cost.

## Reloading Configuration

RPC-driven changes (`setEnabled`, `applyPreset`, `updateConfig`) reload all transforms immediately. The GUI also polls the `status` RPC every 15 seconds; when `leak-guard.json` (global or project) changes on disk outside OpenCode, the next `status` poll detects the new modification time and re-applies the transforms automatically. Static keys in `opencode.json` (deny policies, removed tools) still require an OpenCode restart after hardening.
