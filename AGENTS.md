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
- Technical options (private IP blocking / SSRF, skills mode, custom regex patterns, per-project `leak-guard.json`) are always visible in the `AI Privacy & Secret Scanning` sub-tab — no drawer or toggle button.

### 2. Mandatory Page Structure
Keep `SettingsPage` in this exact top-to-bottom order (gap `14px`, padding `12px 0`):

Plugins with per-project settings render a **scope tab bar** above everything else: a **Settings & Info** tab (first and default — Display & Controls, the OpenCode Security Suite card, and Links), a **Global** tab, and one tab per known project, with Previous/Next chevron buttons and mouse-wheel horizontal scrolling. Scope tabs are the **primary** tabs and are deliberately bigger than the section sub-tabs: `14px` text, `10px 16px` padding, folder-tab styling (rounded top corners, active tab sits on the bar's bottom border), with an icon. Project tabs open with a **project-overrides summary card** (project config path, per-setting reset, `Reset all overrides`). The hero (including the per-scope `Enable Leak Guard` toggle) renders on every tab except Settings & Info; sections 10–12 render on the Settings & Info tab only. On the Global and project tabs, sections 2–9 do **not** stack as collapsible cards: they render as a **section sub-tab bar** directly under the hero — smaller pill tabs (`12px` text, `5px 11px` padding, `999px` radius, no icons) with Previous/Next chevron buttons (`Previous section` / `Next section`) and wheel horizontal scrolling — showing exactly one section card at a time (default: Data Leak Rules). The selected sub-tab persists across scope switches. Sub-tab ids match the `SettingsCard` ids (`SECTION_TABS`), so settings-search targets (`render({ target })`) open the Global tab and the matching sub-tab. The `Enable Leak Guard` toggle is per-scope: on the Global tab it writes `enabled` to only the global config, on a project tab it writes only to that project's config (`enabled` is a legitimate per-project choice but is not counted as a project override).

1. **Status Hero (`SettingsCard`)**: `shield` icon, title `Leak Guard`, live `StatusBadge` (`dot: true`), plain subtitle, `Refresh` button, `configError` / `warnings` `CalloutBanner`s, 3-pill `StatPill` strip (`Protection level`, `Secret scanning`, `Config security check`), the divided per-scope `Enable Leak Guard` toggle (`id="leak-guard-enabled"`), and 3 clickable `Quick Protection Levels` preset cards with plain summaries.
2. **Data Leak Rules (sub-tab, `SettingsCard`, `id="channel-policies"`)**: `Web & code search`, `Web page fetching`, `Blocked websites (WebFetch)` (via `RuleListEditor`), `Remote Git links` (plus `Allowed remote Git URLs` when `allowlist`), and `Push notifications`.
3. **Provider integrations (sub-tab, `SettingsCard`, `id="integrations"`)**: `extensions` icon, title + subtitle, `Modified from preset` badge when `integrations.disabledIds` / `connectDisabledIds` differ from the preset; a filter `ctx.ui.TextInput`, an access `SegmentedControl` (All / Allowed / Blocked), and a scrollable per-integration list with `Allow integration …` (Use) and `Allow connecting …` (Connect) switches. Pure on/off toggles only — no mode selector (see behavior-contract item 17). Configured inference servers are listed but their Use toggle is disabled (they must stay reachable). A shared `ToggleAllRow` (Turn all on / Turn all off) flips every non-configured integration's Use **and** Connect switches at once.
4. **MCP servers (sub-tab, `SettingsCard`, `id="mcp-servers"`)**: `mcp` icon, title + subtitle, `Modified from preset` badge when `mcp.disabledIds`, `mcp.sandboxedIds`, or `mcp.sandboxAllowedDomains` differs from the preset; a filter `ctx.ui.TextInput`, a scrollable per-server list where each row shows a **Local**/**Remote** badge and an `Allow MCP server …` switch, and — for LOCAL servers only — a `Sandbox MCP server …` switch writing `mcp.sandboxedIds`. A sandboxed LOCAL server's row is itself expandable (collapsed by default) and reveals a `RuleListEditor` writing that server's `mcp.sandboxAllowedDomains` entry — its network is blocked by default until domains/IPs are whitelisted (hostnames/IPs only, no ports). Servers come from `availableMcpServers` (seen + `ctx.mcp.list()` + configured disabled ids); empty state says none are configured in `opencode.json`. A `ToggleAllRow` (Turn all on / Turn all off) flips every Allow switch at once; a second `ToggleAllRow` (Sandbox all local servers / Remove all sandboxes) flips every local server's sandbox switch and is hidden with a `CalloutBanner` when `mcpSandbox.available` is false. Sandboxing is powered by `@bramvanoploo/sandbox-runtime` (see `src/mcp-sandbox.ts`, `documentation/configuration.md`).
5. **Agent tools (sub-tab, `SettingsCard`, `id="agent-tools"`)**: `terminal` icon, title + subtitle, `Modified from preset` badge when the tool or search lists differ from the preset; a filter `ctx.ui.TextInput`, access/search `SegmentedControl`s, and per-tool Enabled + Search switches. A `ToggleAllRow` (Turn all on / Turn all off) flips the **Enabled** column for every tool; the Search column is a classifier and is deliberately left untouched.
6. **Connection methods (sub-tab, `SettingsCard`, `id="connection-methods"`)**: `key` icon, title + subtitle, `Modified from preset` badge; one switch per `CONNECT_METHOD_META` entry, plus a `ToggleAllRow` (Turn all on / Turn all off) that flips every method switch at once.
7. **AI Privacy & Secret Scanning (sub-tab, `SettingsCard`, `id="ai-privacy"`)**: `Scan outgoing prompts for secrets`, `Local-only AI models` switch, `Approved private AI servers` (when `localOnly`, validated with `isValidLlmEndpointUrl`), and — always visible, no drawer toggle — private IP blocking, skills access, custom secret patterns, and per-project `leak-guard.json` loading.
8. **OpenCode Security Check (sub-tab, `SettingsCard`, `id="security-check"`)**: Live issue-count / `All checks passed` badge and findings list with severity filter pills and `ctx.ui.TextInput` search.
9. **Activity Log (sub-tab, `SettingsCard`, `id="activity-log"`)**: `console` icon + `Activity Log` title + event count `StatusBadge`; filter `SegmentedControl`, search `ctx.ui.TextInput`, `Refresh`, `Clear log`, and color-coded log rows.
10. **Display & Controls (`SettingsCard`, Settings & Info tab)**: `Show prompt bubble` (`id="show-bubble"`), `Show header toggle button` (`id="show-header-button"`), and `Open leak-guard.json`.
11. **OpenCode Security Suite (`SettingsCard`, Settings & Info tab)**: Companion status cards, `Check Updates`, `Update All`, `Install Both` — must match `opencode-sandbox` and `opencode-mcp-sandbox`.
12. **Links (`ctx.ui.SettingsSection title="Links"`, Settings & Info tab)**: GitHub, Issues, npm.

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
- Suite-wide toggle naming: the enable switch is labelled `Enable Leak Guard`, its off action is `Turn off Leak Guard`, and the off-state badge reads `Disabled` (danger tone) everywhere. The toggle is per-scope: each tab's toggle writes `enabled` to only that scope's config file.
- Always call `refreshStatus()` and `refreshLogs()` immediately in `setup()` (in addition to reactive/periodic refreshes), and `.unref?.()` any `setInterval` timer so Node test runs exit cleanly.
- **Never** add `integration.connect` or `integration.use` (`resource: "*"`, `effect: "deny"`) to `RECOMMENDED_DENY_POLICIES` in `src/opencode-audit.ts`. In OpenCode, `integration.use` gates all providers and models supplied by integrations (including configured/local inference servers); writing a blanket `deny *` into `opencode.json` strips every provider (`provider.list` becomes empty) even when Leak Guard is disabled. Integration filtering is handled dynamically at runtime by `integration.transform` in `src/hooks.ts`, which preserves configured inference servers.
- **Never** add `experimental.tool.auto` or `experimental.permission.save` to `RECOMMENDED_DENY_POLICIES` in `src/opencode-audit.ts` or to presets/settings UI; OpenCode already manages auto-approval via its own Auto-accept permissions toggle.
- For deeper cross-plugin UI reference and the parity checklist, read `.agents/skills/opencode-security-suite-ui/SKILL.md`.

## Verification
Before finishing any change, always run:
```bash
npm run all
```
All type checks (`tsc --noEmit`), builds (`dist/gui-experimental.cjs`), and tests MUST pass.

---

## Review guardrails (external audits)

Before running or acting on an external review/audit (`/ponytail-review`, `/ponytail-audit`, `/caveman-review`, `/code-review`):

1. **Checkpoint first.** Commit the current state to the branch you are reviewing on, with a message that marks it as a pre-review checkpoint, e.g. `before-review: <short state>`. This keeps every state revertible (`git restore` / `git reset`). Never review a tree you cannot get back to.
2. **These tools are report-only.** They list findings and change no code. The danger is the follow-up "apply the findings" step: check each proposed fix against `documentation/behavior-contract.md` first. If the behavior is a documented deliberate decision, it is **not a bug** — do not change it.
3. **Stay in scope.** Do not edit sibling plugins or the user's global config from this repo. Keep `src/gui.tsx` parity across the suite.
4. **Gate.** After any applied change, `npm run all` must pass.

---

## Branch workflow (git)

- `development` is the working branch; `main` is the release branch. **All commits — including pre-review checkpoints — go to `development`, never to `main`.**
- `main` must never be ahead of `development`, except for a deliberate `development`→`main` merge commit. Before any review, check `git rev-list --left-right --count main...development`; if the **left** number is greater than 0, `main` is ahead — fast-forward `development` to `main` first (`git branch -f development main` when `development` is an ancestor, otherwise `git checkout development && git merge main`).
- **Never push to `main`.** Merge `development` into `main` only when the user explicitly asks for it.
