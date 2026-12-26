# agent-mcp-manager (MIT)

`../../config-writer.ts` adapts data from `agent-mcp-manager` (MIT, Copyright (c) 2026 Dani Akash;
inlined in BrowserOS at `packages/browseros-agent/packages/agent-mcp-manager`, commit a7e536e):

- the per-client config file locations (`~/.claude.json` or `$CLAUDE_CONFIG_DIR/.claude.json`, `~/.cursor/mcp.json`,
  `%APPDATA%/Code/User/mcp.json`, `~/.codex/config.toml`),
- the top-level keys (`mcpServers`, `servers`, `mcp_servers`) and entry shapes (`type: "http"` required for Claude Code,
  Cursor and VS Code HTTP entries; `http_headers` for Codex),
- the "atomic write + backup + rescan" approach.

No source file of the library is copied; the library is not a dependency (it needs jsonc-parser, @iarna/toml and yaml).
The upstream MIT license text is in `LICENSE` next to this file.

Second batch (also data only): the config file locations and entry shapes of OpenCode, Antigravity, VS Code Insiders, Cline, Goose, Kiro,
Roo Code, Amazon Q, Trae, LibreChat, Witsy, Enconvo, BoltAI and Tome come from the same `src/_catalog/client-configs.ts`
(`~/.gemini/config/mcp_config.json` and `serverUrl` for Antigravity, `type: "streamableHttp"` for Cline, `type: "streamable-http"` for Roo Code
and LibreChat, the `extensions` block with `cmd` / `envs` for Goose, `.aws/amazonq/mcp.json` for Amazon Q, and so on). Each was re-checked
against that client's own documentation where it was reachable (OpenCode 2 `mcp.servers`, Antigravity, Cline, Roo Code, Kiro, LibreChat); Witsy was checked in its source (the older mcpServers map is still read); Enconvo, BoltAI and Tome could not be checked and say so on the confirm dialog; Goose, Trae and Amazon Q are ported from the catalog without a docs check. YAML (Goose, LibreChat)
is edited as text in `../../config-writer.ts`; the library's yaml code is not used.
