# Desktop UI & TUI Commands

## OpenCode Desktop

- **Settings → Leak Guard**:
  - Toggle Leak Guard on/off or switch between **Balanced**, **Maximum Lockdown**, and **Audit Only** presets.
  - View `opencode.json` audit findings and click **Apply Hardened Config**.
  - Configure per-channel modes (`websearch`, `webfetch`, `references`, `integrations`, `push`, `llmGuard`) and denied domains.
  - Inspect and filter the bounded activity log (`all`, `blocked`, `redacted`, `allowed`).
- **Composer Pill**: shows active protection status and audit warning count; clicking opens **Settings → Leak Guard**.
- **Titlebar Button**: green (`Leak Guard active`), amber (`Leak Guard warnings`), or red (`Leak Guard off`).

## TUI Command Palette & Slash Commands

### Command Palette (`Ctrl+P` / command menu)
- `Leak Guard: Show status & config audit`
- `Leak Guard: Install companion sandbox plugins` — installs the missing companion plugins (`opencode-sandbox`, `opencode-mcp-sandbox`), both or one at a time.
- `Leak Guard: Harden opencode.json`
- `Leak Guard: Switch preset`
- `Leak Guard: Toggle enabled/paused`
- `Leak Guard: View activity log`

### Slash Commands
- `/leak-audit` — prints the current `opencode.json` audit summary.
- `/leak-lockdown` — switches to the `lockdown` preset and hardens `opencode.json`.
- `/leak-log [blocked|redacted|clear]` — views or clears `~/.config/opencode/leak-guard-audit.jsonl`.
