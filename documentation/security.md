# Security Model & Limits

## What `opencode-leak-guard` Protects

1. **Tool & Search Egress**: Removes or blocks `websearch` and `codesearch` (including inside `batch` tool calls), and scans `websearch`/`codesearch` queries (e.g., in `prompt` mode) for secrets before prompting or executing.
2. **`webfetch` Redirect, URL Secret & SSRF Protection**: Before OpenCode's built-in `webfetch` runs, Leak Guard resolves any HTTP `301`/`302`/`303`/`307`/`308` redirect chain using `GET` with `redirect: "manual"`, validating every hop against domain/private-IP rules (`localhost`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `.local`, `.internal`) and scanning every hop URL for secrets, then forwards the resolved final URL to the underlying tool. For hard OS-level isolation, use the `opencode-sandbox` companion plugin.
3. **External Sources & Notifications**: Strips remote Git `references`, blocks unapproved `integrations` and `skills`, and suppresses or redacts `experimental.push` notifications (redaction covers `title`, `body`, and the `data` payload phones render from).
4. **Outbound LLM Secret Scanning (HTTP, WebSocket & AI SDK)**: Scans `session` HTTP request bodies (`http.request`), outbound WebSocket frames (`experimental.ws.send`), and AI SDK language model calls (`aisdk.hook("language")`, covering `doGenerate`/`doStream` and stateless `experimental.generate`) for common credentials (AWS keys, GitHub tokens, OpenAI/Anthropic keys, Slack tokens, Google API keys, PEM private keys, JWTs, Bearer tokens, and `.env` secret assignments) plus user-defined `customPatterns`, with `block` or `redact` modes. Request bodies with `content-encoding` other than `identity` are blocked rather than forwarded unscanned, and `model.request` / `experimental.ws.handshake` endpoints are checked against `llmGuard.localOnly` / `allowedBaseUrls`.
5. **Private Atomic Config & Log Writes**: Writes `leak-guard.json`, `opencode.json`, and `leak-guard-audit.jsonl` with `0o600` permissions, `0o700` directories, and symlink refusal.

## Hard Architectural Limits (What a Plugin Cannot Do)

- **Cloud LLM Providers**: If you select a cloud model, OpenCode must send your prompt and any files the agent reads to that provider's API. Use `llmGuard.localOnly: true` with a local model (e.g., Ollama / llama.cpp) if code must never leave your machine.
- **OpenCode / Electron Internal Traffic**: Plugins cannot intercept raw `fetch()` or sockets opened by OpenCode internals outside plugin hooks (e.g., Electron webviews, OAuth flows, `models.dev` metadata, or npm downloads). For zero-egress at the process level, run OpenCode behind an OS firewall or network namespace (`bwrap --unshare-net`).
- **Other Plugins**: Other OpenCode plugins run in the same JS runtime and can call Node/Bun APIs directly.
- **DNS Rebinding (TOCTOU)**: URL validation and the actual HTTP fetch resolve DNS separately. A hostile DNS server can answer the validation lookup with a public IP and the fetch lookup with a private one (e.g. `169.254.169.254`). Per-hop private-IP checks mitigate this but cannot close the gap in-process; use an OS firewall, network namespace, or the sandbox companion for hard isolation.
- **Push Without a Registered Phone**: `experimental.push` hooks only run when a phone is registered with OpenCode; delivery through other channels is out of scope.
- **Remote MCP Servers**: Intentionally left to [`@bramvanoploo/opencode-mcp-sandbox`](https://github.com/bramvanoploo/opencode-mcp-sandbox).
