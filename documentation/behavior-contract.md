# Behavior Contract — review guardrails

Source of truth for what `opencode-leak-guard` **deliberately** does. Run any audit or review against this first. If a finding says "fix this" but the behavior matches a decision below, it is **not a bug** — do not change it.

## How to use this in a review

- `/ponytail-review`, `/ponytail-audit`, `/caveman-review`, and `/code-review` are all **report-only** — they list findings and change no code. The real risk is the follow-up step where findings get applied. Before applying any finding, check it against the decisions here.
- `/code-review`'s Standards axis already honors documented repo standards ("the repo overrides"); this contract **is** that documented standard, so its false positives should drop on its own.

## Deliberate decisions — do not "fix" these

1. **Leak Guard can be off.** `enabled: false` is a legitimate state, global and per-project. The user runs it disabled on purpose in some places. An auditor asking "is protection on?" must NOT enable it. The off-state UI (`Disabled` badge, `Turn off Leak Guard`) is intentional.
2. **Project config fully overrides global.** A project's `.opencode/leak-guard.json` replaces the global config for that project; global is only a fallback for options the project leaves unset. This is the "full override" model, **not** "can only match or tighten global." A project may be deliberately *looser* than global.
3. **Arrays replace wholesale, not union.** A project's `deniedDomains` / `allowedUrls` / `allowedIds` / etc. replaces the global list entirely; `[]` clears it. Union-merging was deliberately removed — do not restore it.
4. **`integration.use` / `integration.connect` are never denied** with `resource: "*"`. A blanket deny strips every provider and model (see `AGENTS.md`). Runtime filtering is done by `integration.transform` in `src/hooks.ts`, which preserves configured inference servers.
5. **Configured inference servers are always accessible.** The `isConfiguredServer()` guards are intentional — a locally-configured server must never be gated out by Leak Guard.
6. **`showBubble`, `showHeaderButton`, `loadProjectConfig` are global-only.** They are deliberately NOT per-project; their `disabled` state on a project tab is correct, not a bug.
7. **No `experimental.tool.auto` / `experimental.permission.save`.** OpenCode manages auto-approval itself; adding these is a regression (see `AGENTS.md`).
8. **Defaults.** `createDefaultConfig()` equals the `balanced` preset. `maxRedirects` is validated to `0–20`.
9. **`localOnly` does not cut off configured inference servers.** Servers auto-discovered from `opencode.json` / `opencode.jsonc` (global + project) stay reachable even with `llmGuard.localOnly` on or the Lockdown preset — `isLlmEndpointAllowed` in `src/hooks.ts` allows any URL in the discovered `baseUrls` regardless of `localOnly`. A configured LAN/NAS server is never gated out. Enforcing "localOnly = localhost only" would break the user's own servers. Do not "fix."
10. **Inference discovery merges configs; `leak-guard.json` arrays replace.** `loadConfiguredInferenceServers` unions provider IDs and base URLs across global + project `opencode.json`. This is deliberately NOT the wholesale-replace semantics of `leak-guard.json` arrays (item 3). The two are intentionally different — do not "unify" them.
11. **Inference URL leniency is intentional.** `normalizeInferenceBaseUrl` accepts bare `host:port` / `[ipv6]:port` (auto-`http://`) and only http/https/ws/wss. A provider counts as a "configured server" only if it has an explicit base URL, is a local service, or is not a known cloud provider — plain cloud providers (Anthropic, OpenAI, …) with no custom URL are skipped. Do not tighten either.
12. **`gui.tsx` tab buttons and list separators are intentional shortcuts.** Project tabs use a raw `<button>` and pill lists use dash rows because `ctx.ui` primitives lack the needed tab/separator semantics (marked `shortcut:` in code). Don't convert them until `ctx.ui` grows those semantics.

## Scope boundary

- This repo is one of three siblings (`opencode-sandbox`, `opencode-mcp-sandbox`, `opencode-leak-guard`). Do not edit sibling plugins from this repo, and keep `src/gui.tsx` parity across all three (`.agents/skills/opencode-security-suite-ui/SKILL.md`).
- Hard invariants (never remove RPC methods, `ComposerPill`, `TitlebarItem`, `Command`, or `SettingsPage.entries` IDs) live in `AGENTS.md` → Repo-Specific Invariants.

## Verification gate

- Any change must pass `npm run all` (`tsc --noEmit` + vite build + tests). Tests load the **built** bundle; never run `node --test test/*.ts` directly.