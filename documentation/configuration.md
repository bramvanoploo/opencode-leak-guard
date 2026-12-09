# Configuration & Presets

`@bramvanoploo/opencode-leak-guard` reads its configuration from:

- **Global:** `~/.config/opencode/leak-guard.json` (respects `$XDG_CONFIG_HOME`)
- **Project:** `.opencode/leak-guard.json` (optional; JSONC comments and trailing commas supported)

## Built-in Presets

| Preset | Summary |
| :--- | :--- |
| `balanced` *(default)* | Blocks `websearch`/`codesearch`, remote `references`, `integrations`, and `push`; guards `webfetch` redirects & private IPs; blocks secrets in outbound LLM payloads. |
| `lockdown` | Blocks `websearch`, `webfetch`, remote `references`, external `integrations`, non-allowlisted `skills`, and `push`; restricts LLM requests to `localOnly` endpoints (`localhost`, the `127.0.0.0/8` loopback range, `::1`) while allowing local AI service integrations (`ollama`, `lmstudio`, `llamacpp`, `local`, `vllm`, `localai`). |
| `audit-only` | Disables runtime blocking; keeps `opencode.json` auditing and status reporting active. |

## Example `leak-guard.json`

```jsonc
{
  "enabled": true,
  "preset": "balanced",
  "showBubble": true,
  "showHeaderButton": true,
  "loadProjectConfig": true,
  "websearch": {
    "mode": "block", // "block" | "prompt" | "allow"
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
    "mode": "block", // "block" | "allowlist" | "allow"
    "allowedIds": []
  },
  "skills": {
    "mode": "allow", // "allow" | "allowlist" | "block"
    "allowedIds": []
  },
  "agents": {
    "disabledTools": []
  },
  "push": {
    "mode": "block" // "block" | "redact" | "allow"
  },
  "llmGuard": {
    "secretScan": "block", // "block" | "redact" | "off"
    "customPatterns": [],
    "localOnly": false,
    "allowedProviders": [],
    "allowedBaseUrls": []
  }
}
```

`showBubble` and `showHeaderButton` control the desktop UI: the prompt bubble above the input and the toggle button in the window header. Both can also be flipped under **Settings → Leak Guard → Display & Controls** in OpenCode Desktop.

## Project Containment Rules

A repository's `.opencode/leak-guard.json` can **tighten** restrictions (for example, adding `deniedDomains`, `disabledTools`, or `customPatterns`), but it can **never weaken** global containment:

- It cannot set `enabled: false` if global `enabled` is `true`.
- It cannot relax `websearch.mode`, `webfetch.mode`, `references.mode`, `integrations.mode`, `skills.mode`, `push.mode`, or `llmGuard.secretScan`.
- It cannot disable `webfetch.blockPrivateIps` or `llmGuard.localOnly` when enabled globally.
- Allow-lists are global-only: `webfetch.allowedDomains`, `references.allowedUrls`, `integrations.allowedIds`, `skills.allowedIds`, `llmGuard.allowedBaseUrls`, and `llmGuard.allowedProviders` set in the project config are ignored (Leak Guard warns), because a project must not be able to widen what is allowed.
- Union arrays can only grow: `websearch.blockedTools`, `webfetch.deniedDomains`, `agents.disabledTools`, and `llmGuard.customPatterns` are merged as global+project unions. A project config cannot remove an entry the global config lists — Leak Guard keeps the global entry and warns.

## Reloading Configuration

RPC-driven changes (`setEnabled`, `applyPreset`, `updateConfig`) reload all transforms immediately. The GUI also polls the `status` RPC every 15 seconds; when `leak-guard.json` (global or project) changes on disk outside OpenCode, the next `status` poll detects the new modification time and re-applies the transforms automatically. Static keys in `opencode.json` (deny policies, removed tools) still require an OpenCode restart after hardening.
