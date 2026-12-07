# Desktop UI & TUI Commands

## OpenCode Desktop

- **Settings → Leak Guard**:
  - Toggle Leak Guard on/off or switch between **Balanced**, **Maximum Lockdown**, and **Audit Only** presets.
  - Show or hide the **prompt bubble** and the **header toggle button** under **Interface** (`showBubble` / `showHeaderButton` in `leak-guard.json`).
  - Install missing companion plugins (`opencode-sandbox`, `opencode-mcp-sandbox`), check npm for updates, and update `opencode-leak-guard` or companion plugins (**Check Updates**, **Update Leak Guard**, **Update All**).
  - View `opencode.json` audit findings and click **Apply Hardened Config**.
  - Configure per-channel modes (`websearch`, `webfetch`, `references`, `integrations`, `push`, `llmGuard`) and denied domains.
  - Inspect and filter the bounded activity log (`all`, `blocked`, `redacted`, `allowed`).
- **Composer Pill**: shows active protection status and audit warning count; clicking opens **Settings → Leak Guard**. Hide it with the **Show prompt bubble** setting or `"showBubble": false`.
- **Titlebar Button**: green (`Leak Guard active`), amber (`Leak Guard warnings`), or red (`Leak Guard off`). Hide it with the **Show header toggle button** setting or `"showHeaderButton": false`.

## TUI Command Palette & Slash Commands

### Command Palette (`Ctrl+P` / command menu)
- `Leak Guard: Show status & config audit`
- `Leak Guard: Install companion sandbox plugins` — installs the missing companion plugins (`opencode-sandbox`, `opencode-mcp-sandbox`), both or one at a time.
- `Leak Guard: Check & update security plugins` — checks npm for updates and updates `opencode-leak-guard` and installed companion plugins.
- `Leak Guard: Harden opencode.json`
- `Leak Guard: Switch preset`
- `Leak Guard: Toggle enabled/paused`
- `Leak Guard: View activity log`

### Slash Commands
- `/leak-audit` — prints the current `opencode.json` audit summary.
- `/leak-lockdown` — switches to the `lockdown` preset and hardens `opencode.json`.
- `/leak-log [blocked|redacted|clear]` — views or clears `~/.config/opencode/leak-guard-audit.jsonl`.
