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

## Project Overrides

A repository's `.opencode/leak-guard.json` **fully overrides** the global config for that project. Every option the project sets wins; options it leaves unset fall back to the global value. This includes:

- The master `enabled` flag — a project can turn Leak Guard off for itself even when it is on globally.
- Containment modes — `websearch.mode`, `webfetch.mode`, `references.mode`, `integrations.mode`, `skills.mode`, `push.mode`, and `llmGuard.secretScan`.
- Hardening flags — `webfetch.blockPrivateIps` and `llmGuard.localOnly` can be set per project.
- Allow-lists — `webfetch.allowedDomains`, `references.allowedUrls`, `integrations.allowedIds`, `skills.allowedIds`, `llmGuard.allowedBaseUrls`, and `llmGuard.allowedProviders` can be set per project.
- Arrays — `websearch.blockedTools`, `webfetch.deniedDomains`, `agents.disabledTools`, and `llmGuard.customPatterns` are replaced by the project's values, not merged with the global ones. To keep a global entry, list it in the project config as well.

`showBubble`, `showHeaderButton`, and `loadProjectConfig` remain global-only display and master settings.

## Reloading Configuration

RPC-driven changes (`setEnabled`, `applyPreset`, `updateConfig`) reload all transforms immediately. The GUI also polls the `status` RPC every 15 seconds; when `leak-guard.json` (global or project) changes on disk outside OpenCode, the next `status` poll detects the new modification time and re-applies the transforms automatically. Static keys in `opencode.json` (deny policies, removed tools) still require an OpenCode restart after hardening.
