# Agent Guidelines — `opencode-leak-guard`

This repository is part of the **OpenCode Security Suite**, alongside two companion plugins:
- `opencode-sandbox` (built-in file, terminal, and network sandbox)
- `opencode-mcp-sandbox` (local & remote MCP server isolation and blocking)
- `opencode-leak-guard` (this repo — egress, redirect, secret-scanning, and `opencode.json` hardening)

All three plugins MUST maintain the same visual language, page structure, and beginner-friendly UX in `src/gui.tsx`.

---

## Settings UI Rules (`src/gui.tsx`)

### 1. Audience & Copy
- **Write for non-technical users.** Every policy row MUST have a plain-English title and a clear 1-sentence description (never render bare labels without explanations).
- Use `<InfoTip>` (`ctx.ui.Icon name="info"` + `ctx.ui.Tooltip`) **sparingly** — only where extra context or an example genuinely helps (e.g. redirect guard, secret scanning modes, SSRF / private IPs). Never add tooltips to obvious toggles like "Show prompt bubble".
- Keep technical options (private IP blocking / SSRF, skills mode, custom regex patterns, per-project `leak-guard.json`) inside a collapsible `Advanced protection options` drawer toggled with `<ctx.ui.Button variant="ghost" size="small">`.

### 2. Mandatory Page Section Order
Keep `SettingsPage` in this exact top-to-bottom order (gap `14px`, padding `12px 0`):
1. **Status Hero (`SettingsCard`)**: `shield` icon, title `Leak Guard`, live `StatusBadge` (`dot: true`), plain subtitle, `Refresh` button, `configError` / `warnings` `CalloutBanner`s, 3-pill `StatPill` strip (`Protection level`, `Secret scanning`, `Config security check`), divided `Enable Leak Guard` switch (`id="leak-guard-enabled"`), and 3 clickable `Quick Protection Levels` preset cards with plain summaries.
2. **Data Leak Rules (`SettingsCard`, `id="channel-policies"`)**: `Web & code search`, `Web page fetching`, `Blocked websites (WebFetch)` (via `RuleListEditor`), `Remote Git links` (plus `Allowed remote Git URLs` when `allowlist`), `External integrations` (plus `Allowed integrations` when `allowlist`), and `Push notifications`.
3. **AI Privacy & Secret Scanning (`SettingsCard`, `id="ai-privacy"`)**: `Scan outgoing prompts for secrets`, `Local-only AI models` switch, `Approved private AI servers` (when `localOnly`, validated with `isValidLlmEndpointUrl`), and collapsible `Advanced protection options`.
4. **OpenCode Security Check (`SettingsCard`, `id="security-check"`)**: Live issue-count / `All checks passed` badge, `Apply Hardened Config` button (with tooltip noting the `.bak` backup), and collapsible findings list with severity filter pills and `ctx.ui.TextInput` search.
5. **Activity Log (`SettingsCard`, collapsible)**: Chevron + `console` icon + `Activity Log` + event count `StatusBadge` + `View log` / `Hide log` button; expands to filter `SegmentedControl`, search `ctx.ui.TextInput`, `Refresh`, `Clear log`, and color-coded log rows.
6. **Display & Controls (`SettingsCard`)**: `Show prompt bubble` (`id="show-bubble"`), `Show header toggle button` (`id="show-header-button"`), and `Open leak-guard.json`.
7. **OpenCode Security Suite (`SettingsCard`)**: Companion status cards, `Check Updates`, `Update All`, `Install Both` — must match `opencode-sandbox` and `opencode-mcp-sandbox`.
8. **Links (`ctx.ui.SettingsSection title="Links"`)**: GitHub, Issues, npm.

### 3. Shared Design Tokens & Components (Do Not Drift)
- Colors (`PALETTE`):
  - `safe`: `#3f8f5b` (`63, 143, 91`)
  - `caution`: `#c28a2b` (`194, 138, 43`)
  - `danger`: `#d0605e` (`185, 74, 72`)
  - `info`: `#8a99ad` (`130, 145, 165`)
- Outer cards: `border: 1px solid var(--border-weak-base)`, `border-radius: 10px`, `padding: 16px`, `gap: 12px`.
- Nested item cards: `padding: 12px`, `border-radius: 8px`, `border: 1px solid var(--border-weak-base)`, `background: var(--surface-base)`.
- Every list of domains, URLs, IDs, or regexes MUST use `RuleListEditor` (never raw HTML `<input>`). Pass `splitCommas={false}` for regex patterns (`customPatterns`) so quantifiers like `{1,5}` are not split.
- Use `ctx.appearance?.font("mono") ?? "monospace"` for paths, URLs, patterns, and logs.

### 4. Repo-Specific Invariants
- Never remove existing RPC methods, `SettingsPage.entries` IDs, `ComposerPill`, `TitlebarItem`, or `Command` registrations.
- Always call `refreshStatus()` and `refreshLogs()` immediately in `setup()` (in addition to reactive/periodic refreshes), and `.unref?.()` any `setInterval` timer so Node test runs exit cleanly.
- For deeper cross-plugin UI reference and the parity checklist, read `.agents/skills/opencode-security-suite-ui/SKILL.md`.

## Verification
Before finishing any change, always run:
```bash
npm run all
```
All type checks (`tsc --noEmit`), builds (`dist/gui-experimental.cjs`), and tests MUST pass.
