# `opencode.json` Hardening & Audit

Some OpenCode features are evaluated before plugins load or control background behavior outside plugin hooks. `opencode-leak-guard` audits both `~/.config/opencode/opencode.json` and project `opencode.json` for these settings and can apply recommended defaults in one click.

## Audited Settings

| Key | Recommended | Why |
| :--- | :--- | :--- |
| `websearch` | `false` | Disables built-in web search at the OpenCode config level. |
| `share` | `"disabled"` | Prevents uploading session transcripts to a share server (`"manual"` or `"auto"`). |
| `update` | `"disable"` | Stops background auto-update checks and downloads. |
| `automations` | `false` | Disables scheduled background automations. |
| `policies` | Deny rules | Enforces `websearch.use` as `deny`. Integration and permission policies are deliberately **not** denied (see the note below). |

In addition, the audit surfaces informational/medium findings when `opencode.json` configures remote `mcp.servers`, external `references`, active `lsp` servers, custom `formatter` commands, `enterprise.url`, or third-party `plugins` outside the companion triad (`opencode-sandbox`, `opencode-mcp-sandbox`, `opencode-leak-guard`).

## Hardened `opencode.json` Example

Running `/leak-lockdown` or **Leak Guard: Harden opencode.json** (slash command, or in the TUI) writes these keys atomically while preserving your existing `model`, `providers`, `plugins`, and other settings:

```jsonc
{
  "websearch": false,
  "share": "disabled",
  "update": "disable",
  "automations": false,
  "policies": [
    { "action": "websearch.use", "resource": "*", "effect": "deny" }
  ]
}
```

> [!NOTE]
> `integration.connect` / `integration.use` blanket denies are deliberately **not** written: they strip every provider and model — including your configured and local inference servers — and Leak Guard filters integrations at runtime instead (`integration.transform`, see `documentation/behavior-contract.md`). Likewise, `experimental.tool.auto` / `experimental.permission.save` are left to OpenCode's own auto-approval toggle.

> [!NOTE]
> Restart OpenCode (and `opencode service restart` if running a background daemon) after hardening `opencode.json` so static boot-time keys take effect.
