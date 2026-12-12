# Desktop UI & TUI Commands

## OpenCode Desktop

- **Settings → Leak Guard**:
  - Switch between the **Settings & Info**, **Global**, and per-project tabs (one per known OpenCode project) to view or change each project's `.opencode/leak-guard.json` overrides. The project tab shows which keys override global settings and offers **Reset all overrides**; a project tab whose OpenCode instance is unreachable shows the RPC error instead of another project's status.
  - Toggle Leak Guard on/off for the current scope (the Global tab or a project tab) or switch between the **Balanced**, **Maximum Lockdown**, and **Audit Only** presets and any custom presets saved from the current config (**Save current as preset** / delete under **Quick Protection Levels**).
  - Switch between the section sub-tabs under the status hero — **Data Leak Rules**, **Provider integrations**, **MCP servers**, **Agent tools**, **Connection methods**, **AI Privacy & Secret Scanning**, **OpenCode Security Check**, and **Activity Log** — one card at a time (with Previous/Next arrow buttons and wheel scrolling); the choice persists when you switch between the Global tab and project tabs. Configure **Data Leak Rules** (`websearch` mode, plus `webfetch` mode and maximum redirect hops, blocked websites, remote Git links, push notifications), **Provider integrations** (turn each third-party integration's use and connection on or off), **MCP servers** (turn each MCP server on or off, sandbox each local server in an OS-level sandbox, and expand a sandboxed server to whitelist the domains or IPs it may reach — its network is blocked by default; every row is marked **Local** or **Remote**), **Agent tools** (turn each tool on or off and mark which ones count as web or code search), **Connection methods** (which authentication and connection methods integrations may offer), and **AI Privacy & Secret Scanning** (`secretScan`, **Local-only AI models**, **Approved private AI servers**).
  - Configure private network IP blocking (SSRF), skills access, custom secret regexes, and per-project `leak-guard.json` loading directly in **AI Privacy & Secret Scanning** (the options are always visible, no drawer). Turning **Load per-project leak-guard.json** off hides the project tabs and the bubble's project toggle and warns how many projects already have a project config, whose files are then ignored.
  - View **OpenCode Security Check** (`opencode.json` audit findings with severity filter & search).
  - Inspect, filter (`all`, `blocked`, `redacted`, `allowed`), search, and clear the bounded **Activity Log**.
  - Show or hide the **prompt bubble** and the **header toggle button** under **Display & Controls** (`showBubble` / `showHeaderButton` in `leak-guard.json`) or open `leak-guard.json`.
  - Install missing companion plugins (`opencode-sandbox`, `opencode-mcp-sandbox`), check npm for updates, and update `opencode-leak-guard` or companion plugins (**Check Updates**, **Update Leak Guard**, **Update All**).
- **Composer Pill**: shows active protection status and audit warning count; the pill icon reflects the color of the preset in force — the project's preset when the project guard is on, otherwise the global preset when the global guard is on (so turning the project off while global stays on shows the global preset's color, not gray), and gray only when both scopes are off. Custom presets are always amber. Clicking reveals per-channel status rows, the **Turn off Leak Guard for this project** / **Turn off Leak Guard globally** rows (and their **Enable** counterparts when protection is off) whose icons also take their own scope's preset color and go gray when that scope is off, or opens **Settings → Leak Guard**. The project row is hidden when per-project loading is off. Hide the pill with the **Show prompt bubble** setting or `"showBubble": false`.
- **Titlebar Button**: the shield icon takes the color of the preset in force (project when on, else global when on) — green (`Leak Guard active`), amber (`Leak Guard warnings`), or red (`Leak Guard (audit only)`) — and gray (`Leak Guard off`) only when both scopes are off. Custom presets are always amber. Hide it with the **Show header toggle button** setting or `"showHeaderButton": false`.

## TUI Command Palette & Slash Commands

### Command Palette (`Ctrl+P` / command menu)
- `Leak Guard: Show status & config audit`
- `Leak Guard: Install companion sandbox plugins` — installs the missing companion plugins (`opencode-sandbox`, `opencode-mcp-sandbox`), both or one at a time.
- `Leak Guard: Check & update security plugins` — checks npm for updates and updates `opencode-leak-guard` and installed companion plugins.
- `Leak Guard: Harden opencode.json`
- `Leak Guard: Switch preset`
- `Leak Guard: Toggle protection`
- `Leak Guard: View activity log`

### Slash Commands
- `/leak-audit` — prints the current `opencode.json` audit summary.
- `/leak-lockdown` — switches to the `lockdown` preset and hardens `opencode.json`.
- `/leak-log [blocked|redacted|clear]` — views or clears `~/.config/opencode/leak-guard-audit.jsonl`.
