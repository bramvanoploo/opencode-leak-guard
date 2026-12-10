# Desktop UI & TUI Commands

## OpenCode Desktop

- **Settings → Leak Guard**:
  - Switch between the **Global** tab and per-project tabs (one per known OpenCode project) to view or change each project's `.opencode/leak-guard.json` overrides. The project tab shows which keys override global settings and offers **Reset all overrides**; a project tab whose OpenCode instance is unreachable shows an honest error instead of another project's status.
  - Toggle Leak Guard on/off for the current scope (the Global tab or a project tab) or switch between **Balanced**, **Maximum Lockdown**, and **Audit Only** presets.
  - Configure **Data Leak Rules** (`websearch` mode with a combined agent tools list — turn each tool on or off and mark which ones count as web or code search — plus `webfetch` mode and maximum redirect hops, blocked websites, remote Git links, external integrations, push notifications) and **AI Privacy & Secret Scanning** (`secretScan`, **Local-only AI models**, **Approved private AI servers**).
  - Expand **Advanced protection options** to configure private network IP blocking (SSRF), skills access, custom secret regexes, and per-project `leak-guard.json` loading. Turning **Load per-project leak-guard.json** off hides the project tabs and the bubble's project toggle and warns how many projects already have a project config, whose files are then ignored.
  - View **OpenCode Security Check** (`opencode.json` audit findings with severity filter & search) and click **Apply Hardened Config**.
  - Inspect, filter (`all`, `blocked`, `redacted`, `allowed`), search, and clear the bounded **Activity Log**.
  - Show or hide the **prompt bubble** and the **header toggle button** under **Display & Controls** (`showBubble` / `showHeaderButton` in `leak-guard.json`) or open `leak-guard.json`.
  - Install missing companion plugins (`opencode-sandbox`, `opencode-mcp-sandbox`), check npm for updates, and update `opencode-leak-guard` or companion plugins (**Check Updates**, **Update Leak Guard**, **Update All**).
- **Composer Pill**: shows active protection status and audit warning count; clicking reveals per-channel status rows, the **Turn off Leak Guard for this project** / **Turn off Leak Guard globally** rows (and their **Enable** counterparts when protection is off), or opens **Settings → Leak Guard**. The project row is hidden when per-project loading is off. Hide the pill with the **Show prompt bubble** setting or `"showBubble": false`.
- **Titlebar Button**: green (`Leak Guard active`), amber (`Leak Guard warnings (...)`), or red (`Leak Guard off`). Hide it with the **Show header toggle button** setting or `"showHeaderButton": false`.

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
