---
name: opencode-security-suite-ui
description: >-
  Canonical settings UI design system and cross-plugin parity checklist for the
  OpenCode Security Suite (opencode-sandbox, opencode-mcp-sandbox, and
  opencode-leak-guard). Use when designing, editing, or auditing src/gui.tsx in
  any of the three companion plugins so all three stay coherent and easy for
  non-technical users.
---

# OpenCode Security Suite — Settings UI Design System

The three companion plugins are separate repositories that form one unified security suite:
- `opencode-sandbox` (built-in file, terminal, and network protection)
- `opencode-mcp-sandbox` (local & remote MCP server isolation and blocking)
- `opencode-leak-guard` (websearch, webfetch, remote links, secret scanning, and `opencode.json` hardening)

All three `SettingsPage` implementations (`src/gui.tsx`) MUST share the exact same visual language, page structure, terminology tone, and component patterns.

---

## 1. Core UX Principles

1. **Design for non-technical users first.** Assume the user does not know what `srt`, `PTY`, `Unix sockets`, `SSRF`, `JSONC`, or `CWD dotfiles` mean.
2. **Plain English everywhere.** Every card and setting row MUST have a clear plain-English title and a concise 1-sentence description explaining what it actually does for the user.
3. **Tabbed sections instead of collapsible rows.** Group settings into section sub-tabs under the hero rather than stacking collapsible accordion cards or hidden `Advanced ...` drawers; technical options stay visible inside their section sub-tab.
4. **Restrained, helpful tooltips (`InfoTip`).** Add an `<InfoTip>` (`ctx.ui.Icon name="info"` wrapped in `<ctx.ui.Tooltip>`) only where extra context or an example genuinely helps (typically 3–8 per page). Never put tooltips on self-explanatory switches like "Show prompt bubble".
5. **Contextual actions.** Bulk buttons MUST live inside the header of the exact card they affect (never scattered in an unrelated overview card).
6. **Never remove existing functionality.** Every existing RPC, setting, command, composer pill, titlebar item, and `SettingsPage.entries` anchor must keep working.

---

## 2. Canonical Page Skeleton (Top to Bottom)

Every plugin's `SettingsPage` container uses:
```tsx
<div style={{ display: "flex", "flex-direction": "column", gap: "14px", padding: "12px 0" }}>
```

Sections appear in this exact order:

Plugins with per-project settings render a **scope tab bar** above the sections: one scrollable `role="tablist"` line (a **Settings & Info** tab first and default, a **Global** tab, plus one tab per known project) with Previous/Next chevron step buttons. Per-tab rules:

- Project tabs open with a **project-overrides summary card** (override count, project config path, per-setting reset, `Reset all overrides`).
- The **Settings & Info** tab (default) renders the **Display & Controls** card, the **OpenCode Security Suite** card, and the **Links** section — no enable toggle, no rules, no hero. The hero (including the 3-pill strip and the per-scope enable toggle) renders on every tab except Settings & Info.
- The enable toggle is per-scope: on the Global tab it writes to the global config, on a project tab it writes only to that project's config (a legitimate per-project choice, tracked as a project override).
- **Display & Controls**, the **OpenCode Security Suite** card, and **Links** render on the Settings & Info tab only (global scope).

1. **Status Hero Card (`SettingsCard`)**
   - `CardHeader` with plugin icon (`lock` / `mcp` / `shield`), title, live `StatusBadge` (`dot: true`), plain-English subtitle, and `Refresh` button (wrapped in `Tooltip`).
   - Error/warning `CalloutBanner`s when `configError`, warnings, or missing runtime occur.
   - 3-pill horizontal summary bar (`StatPill`s with `flex: "1 1 130px"`).
   - Contextual control rows (divided, where applicable) and, where applicable, clickable preset cards (`flex: "1 1 180px"`, title + `Active` badge + 1-line plain summary). The enable toggle lives here as a divided per-scope switch row: each tab's toggle writes only to that scope's config.
2. **Section Sub-Tabs & Core Protection Cards (`SettingsCard`)**
   - Directly under the hero, render a scrollable pill **section sub-tab bar** (`12px` text, `5px 11px` padding, `999px` radius, no icons) with Previous/Next chevron step buttons so one section card shows at a time (persisting across scope switches; no stacked collapsible accordions).
   - `CardHeader` with icon, title, live status badge (when meaningful), description, and contextual bulk buttons.
   - Divided `SettingRow`s (`divided` prop adds `padding-top: 10px; border-top: 1px solid var(--border-weak-base)`).
   - Mutually exclusive choices use `SegmentedControl` with semantic tones (`safe` / `caution` / `open` / `neutral`).
   - Lists of domains, paths, ports, or URLs ALWAYS use `RuleListEditor` / `PolicyListEditorView` (scrollable item list with `×` remove buttons + `TextInput` + `Add` button supporting Enter and comma/newline paste).
   - Technical/rare controls stay visible inside their section sub-tab (no collapsible `Advanced ...` drawer).
3. **Activity Log Card (`SettingsCard`, section sub-tab)**
   - Rendered as its own section sub-tab (`id="activity-log"`): `console` icon + `Activity Log` + count `StatusBadge` (`N events`), semantic `SegmentedControl` filter, keyword search (`ctx.ui.TextInput`), `Refresh`, `Clear log`, and color-coded left-accented log entries (`height` or `max-height` `220px`, monospace `11px`).
4. **Display & Controls Card (`SettingsCard`)**
   - `CardHeader` with `appearance` icon, title `Display & Controls`.
   - `Show prompt bubble` switch (`id="show-bubble"`).
   - `Show header toggle button` switch (`id="show-header-button"`).
   - `Configuration file` row with path description and `Open <filename>.json` button (`icon="open-file"`).
5. **OpenCode Security Suite Card (`SettingsCard`)**
   - Shown when `companions().length > 0`.
   - Caution border/tint when any companion is missing.
   - `CardHeader` with `shield` icon, title `OpenCode Security Suite`, badge (`Complete (3/3)` or `X/3 installed`), and `Check Updates` / `Update <Self>` / `Update All` / `Install Both` actions.
   - Uniform companion rows (`ITEM_CARD_STYLE`): title + status `StatusBadge` (`dot: true`) + version (`vX.Y.Z`) + summary/recommendation + `Update` / `GitHub` / `npm` / `Install` buttons.
6. **Links (`ctx.ui.SettingsSection title="Links"`)**
   - Standard 3 rows: `GitHub repository` (`Open GitHub`), `Issue tracker` (`Open Issues`), `npm package` (`Open npm`).

---

## 3. Shared Visual Tokens

Keep these exact values identical across all three `src/gui.tsx` files:

```ts
const PALETTE = {
  safe:    { color: "#3f8f5b", rgb: "63, 143, 91" },
  caution: { color: "#c28a2b", rgb: "194, 138, 43" },
  danger:  { color: "#d0605e", rgb: "185, 74, 72" },
  info:    { color: "#8a99ad", rgb: "130, 145, 165" },
} as const;
```

- **Outer card (`SettingsCard`)**: `border: 1px solid var(--border-weak-base)`, `border-radius: 10px`, `padding: 16px`, `gap: 12px`.
- **Nested item card (`ITEM_CARD_STYLE`)**: `padding: 12px`, `border-radius: 8px`, `border: 1px solid var(--border-weak-base)`, `background: var(--surface-base)`.
- **Typography**:
  - Card title: `14px`, `font-weight: 600`
  - Row title: `13px`, `font-weight: 500`
  - Description / subtitle: `12px`, `opacity: 0.72`, `line-height: 1.4`–`1.45`
  - Badges / metadata / logs: `11px`
  - Monospace paths/domains/logs: `ctx.appearance?.font("mono") ?? "monospace"`
- **Semantic mapping**:
  - Green (`safe`): Protected, Sandboxed, Block (when blocking a leak vector), Installed, All checks passed
  - Amber (`caution`): Partially protected, No sandbox, Allowed (unisolated remote), Redact / Ask first / Allowlist, Unsaved changes, Restart OpenCode
  - Red (`danger` / `open`): Blocked (on a server row), Disabled / Paused, Unprotected, Unrestricted / Off, High-severity finding, Config error

---

## 4. Cross-Plugin Parity Checklist

Before finishing any GUI change in any of the three plugins, verify:
- [ ] Card spacing, padding, border radii, and `PALETTE` colors match the tokens above.
- [ ] Every visible setting row has a plain-English title + 1-sentence description.
- [ ] No raw `<input>` is used where `ctx.ui.TextInput` or `RuleListEditor` belongs.
- [ ] `InfoTip` tooltips are used selectively (helpful context only, not clutter).
- [ ] Section cards render behind the pill section sub-tab bar (no stacked collapsible rows or `Advanced ...` drawers).
- [ ] Plugins with per-project settings: scope tab bar present with **Settings & Info** as first/default tab (Display & Controls, Security Suite, Links — no enable toggle), hero rendered on every tab except Settings & Info with the per-scope enable toggle.
- [ ] Toggle naming is identical everywhere: label `Enable Leak Guard`, off action `Turn off Leak Guard`, off-state badge `Disabled` (danger tone). On plugins with per-project settings the toggle is per-scope — each tab writes only to that scope's config.
- [ ] `Display & Controls`, `OpenCode Security Suite`, and `Links` match the sibling plugins.
- [ ] Every `SettingsPage.entries` `id` matches an actual `id="..."` in the rendered DOM.
- [ ] `npm run all` (`tsc --noEmit`, `build`, and tests) passes cleanly.
