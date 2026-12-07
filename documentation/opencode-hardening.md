# `opencode.json` Hardening & Audit

Some OpenCode features are evaluated before plugins load or control background behavior outside plugin hooks. `opencode-leak-guard` audits both `~/.config/opencode/opencode.json` and project `opencode.json` for these settings and can apply recommended defaults in one click.

## Audited Settings

| Key | Recommended | Why |
| :--- | :--- | :--- |
| `websearch` | `false` | Disables built-in web search at the OpenCode config level. |
| `share` | `"disabled"` | Prevents uploading session transcripts to a share server (`"manual"` or `"auto"`). |
| `update` | `"disable"` | Stops background auto-update checks and downloads. |
| `automations` | `false` | Disables scheduled background automations. |
| `policies` | Deny rules | Enforces `websearch.use`, `integration.connect`, `integration.use`, `experimental.tool.auto`, and `experimental.permission.save` as `deny`. |

In addition, the audit surfaces informational/medium findings when `opencode.json` configures remote `mcp.servers`, external `references`, active `lsp` servers, custom `formatter` commands, `enterprise.url`, or third-party `plugins` outside the companion triad (`opencode-sandbox`, `opencode-mcp-sandbox`, `opencode-leak-guard`).

## Hardened `opencode.json` Example

Clicking **Apply Hardened Config** in **Settings → Leak Guard** (or running `/leak-lockdown` or **Leak Guard: Harden opencode.json** in TUI) writes these keys atomically while preserving your existing `model`, `providers`, `plugins`, and other settings:

```jsonc
{
  "websearch": false,
  "share": "disabled",
  "update": "disable",
  "automations": false,
  "policies": [
    { "action": "websearch.use", "resource": "*", "effect": "deny" },
    { "action": "integration.connect", "resource": "*", "effect": "deny" },
    { "action": "integration.use", "resource": "*", "effect": "deny" },
    { "action": "experimental.tool.auto", "resource": "*", "effect": "deny" },
    { "action": "experimental.permission.save", "resource": "*", "effect": "deny" }
  ]
}
```

> [!NOTE]
> Restart OpenCode (and `opencode service restart` if running a background daemon) after hardening `opencode.json` so static boot-time keys take effect.
