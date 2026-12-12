# @bramvanoploo/opencode-leak-guard

Egress and data-leak prevention plugin for [OpenCode](https://opencode.ai/) Desktop and TUI (v2 plugin API).

`opencode-leak-guard` closes the remaining data-exfiltration channels that OS-level process sandboxing alone does not cover:

- **`websearch` / `codesearch` blocking or gating**: disables OpenCode's default web search (`ctx.websearch.transform`), removes or prompts on search tools (including nested `batch` calls), and scans search queries for secrets so queries containing code or credentials cannot leave to external search providers.
- **`webfetch` redirect & URL secret guard**: resolves HTTP `301`/`302`/`303`/`307`/`308` redirect chains, scans every hop URL for secrets, and blocks SSRF/private/loopback targets (`localhost`, `127.0.0.1`, `169.254.169.254`, RFC1918, `::1`), closing the initial-URL-only gap.
- **Remote Git `references`, `integrations`, `skills`, & `agents` filtering**: strips remote Git references and unapproved skills, toggles individual provider integrations (Use and Connect) and connection methods (`oauth`, `key`, `command`, `external`, `env`), and enables/disables agent tools at runtime.
- **MCP server controls & local OS-level sandboxing**: turns individual local or remote MCP servers on or off at runtime (`ctx.mcp.transform`), and optionally runs local MCP servers inside per-server OS sandboxes via `@bramvanoploo/sandbox-runtime` (Seatbelt on macOS, bubblewrap on Linux) — denying credential reads, confining writes to a temp directory, and blocking all outbound network by default until domains/IPs are allowlisted per server.
- **Push notification suppression / scrubbing**: blocks or redacts secrets from outbound `experimental.push` phone notifications.
- **Outbound LLM payload guard**: scans `session` HTTP requests, outbound WebSocket frames, and AI SDK language model calls for secrets (AWS keys, GitHub tokens, OpenAI/Anthropic keys, PEM private keys, JWTs, `.env` secrets, and custom regexes) with `block` or `redact` modes, and optionally enforces `localOnly` / `allowedBaseUrls` / `allowedProviders` while automatically keeping inference servers configured in `opencode.json` reachable.
- **Per-project overrides & custom presets**: supports full-override `.opencode/leak-guard.json` project configs, global or per-project custom preset files (`<name>.leak-guard.json`), and a tabbed Desktop Settings UI (**Settings & Info**, **Global**, per-project tabs, and section sub-tabs).
- **`opencode.json` Hardening Audit & Fix**: audits `~/.config/opencode/opencode.json` (and project `opencode.json`) for unsafe defaults (`websearch`, `share`, `update`, `automations`, `policies`, plus custom `lsp`, `formatter`, `enterprise.url`, remote `mcp.servers`, external `references`, and unvetted `plugins`) and applies hardened settings from a slash command or the TUI.
- **Activity Log**: records blocked, redacted, and allowed events with secret redaction to a bounded, rotating JSONL log (`~/.config/opencode/leak-guard-audit.jsonl`).

## Companion Plugins

[`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) ([npm](https://www.npmjs.com/package/@bramvanoploo/opencode-sandbox)) and [`@bramvanoploo/opencode-mcp-sandbox`](https://github.com/bramvanoploo/opencode-mcp-sandbox) ([npm](https://www.npmjs.com/package/@bramvanoploo/opencode-mcp-sandbox)) are **companion plugins** designed to be used together with `@bramvanoploo/opencode-leak-guard`:

- **`@bramvanoploo/opencode-sandbox`** sandboxes OpenCode's built-in file tools (`read`, `write`, `edit`, `patch`, `glob`, `grep`, `list`), `webfetch` initial URLs, and `shell`/`bash` commands via `srt`.
- **`@bramvanoploo/opencode-mcp-sandbox`** sandboxes local MCP server processes via `srt` (and handles MCP server controls).
- **`@bramvanoploo/opencode-leak-guard`** (this plugin) closes `websearch`, `webfetch` redirects, remote `references`, `integrations`, per-server MCP controls & local MCP sandboxing, `push` notifications, outbound LLM secret scanning, and `opencode.json` hardening.

In the TUI, run **Leak Guard: Install companion sandbox plugins** from the command palette to install both with one command, or **Leak Guard: Check & update security plugins** (or **Check Updates** in **Settings → Leak Guard**) to check npm for updates and update `opencode-leak-guard` and its companions.

## Installation

### Via npm (recommended)

```bash
opencode plugin add @bramvanoploo/opencode-leak-guard
```

Or add `"@bramvanoploo/opencode-leak-guard"` to `"plugins"` in `~/.config/opencode/opencode.json` (or a project-level `opencode.json`):

```jsonc
{
  "plugins": [
    "@bramvanoploo/opencode-leak-guard"
  ]
}
```

### From a local checkout

Clone and build the plugin:

```bash
git clone https://github.com/bramvanoploo/opencode-leak-guard.git
cd opencode-leak-guard
npm install
npm run build
```

Then add `/path/to/opencode-leak-guard` to `"plugins"` in `~/.config/opencode/opencode.json`:

```jsonc
{
  "plugins": [
    "/path/to/opencode-leak-guard"
  ]
}
```

## Uninstallation

1. Remove `"@bramvanoploo/opencode-leak-guard"` (or the local path) from `"plugins"` in `opencode.json` (or run `opencode plugin remove @bramvanoploo/opencode-leak-guard`).
2. Optional — remove saved Leak Guard config and audit logs:
   ```bash
   rm -f ~/.config/opencode/leak-guard.json ~/.config/opencode/leak-guard-audit.jsonl .opencode/leak-guard.json
   ```
3. Restart OpenCode (and `opencode service restart` if the background server is running).

## Documentation

- [Configuration & Presets](./documentation/configuration.md) — `leak-guard.json`, JSONC support, built-in presets (`balanced`, `lockdown`, `audit-only`), custom presets, and project overrides.
- [`opencode.json` Hardening & Audit](./documentation/opencode-hardening.md) — static OpenCode settings (`websearch`, `share`, `update`, `automations`, `policies`) and hardening.
- [Desktop UI & TUI Commands](./documentation/desktop-and-tui.md) — **Settings → Leak Guard**, composer pill, titlebar status button, slash commands (`/leak-audit`, `/leak-lockdown`, `/leak-log`), and TUI Command Palette actions.
- [Security Model & Limits](./documentation/security.md) — what the plugin covers, secret-scanning rules, and OS-level boundaries it cannot cross.

## Development

```bash
npm install
npm run all
npm run test:coverage
```

## Credits

- [`@opencode/plugin`](https://www.npmjs.com/package/@opencode/plugin) — OpenCode v2 plugin SDK
- [`solid-js`](https://www.solidjs.com/) — reactive UI for the OpenCode Desktop settings interface
- [`@bramvanoploo/sandbox-runtime`](https://www.npmjs.com/package/@bramvanoploo/sandbox-runtime) — OS-level process & network sandboxing for local MCP servers
- [`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) and [`@bramvanoploo/opencode-mcp-sandbox`](https://github.com/bramvanoploo/opencode-mcp-sandbox) — companion OpenCode sandboxing plugins

## License

[MIT](./LICENSE)
