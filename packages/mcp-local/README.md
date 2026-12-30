# `@designmode-app/mcp-local`

Standalone Local MCP companion server for [Design Mode](https://designmode.app) — bridges the Design Mode browser extension directly to local coding agents over a `localhost` WebSocket (default port `9960`) without any cloud relay traffic or repo clone.

## Quick start (no clone needed)

Run directly with `npx` (or `pnpx` / `bunx`):

```bash
npx -y @designmode-app/mcp-local
```

Then switch the Design Mode browser extension to **Local** mode (header **MCP** chip).

### Agent configuration

**Claude Code** (`~/.claude.json` or `.mcp.json`):
```bash
claude mcp add design-mode -- npx -y @designmode-app/mcp-local
```

**Cursor / Windsurf / Claude Desktop** (`.cursor/mcp.json` / `mcpServers`):
```json
{
  "mcpServers": {
    "design-mode": {
      "command": "npx",
      "args": ["-y", "@designmode-app/mcp-local"]
    }
  }
}
```

**Codex** (`.codex/config.toml`):
```toml
[mcp_servers.design-mode]
command = "npx"
args = ["-y", "@designmode-app/mcp-local"]
```

**OpenCode** (`opencode.json`):
```json
{
  "mcp": {
    "design-mode": {
      "type": "local",
      "command": ["npx", "-y", "@designmode-app/mcp-local"]
    }
  }
}
```

### Shared Streamable HTTP server (global CLI)

Instead of spawning a separate `npx` stdio process per editor or agent session, install once globally and run a single persistent local server over Streamable HTTP (`http://127.0.0.1:9960/mcp`):

```bash
npm install -g @designmode-app/mcp-local

design-mode-mcp start          # start in background (or `design-mode-mcp serve` for foreground)
design-mode-mcp status         # check PID, extension status, and active HTTP sessions
design-mode-mcp stop           # stop the running server
```

Each connected HTTP client gets its own `Mcp-Session-Id` transport session so disconnecting one agent does not disrupt others, while existing `stdio` configs remain 100% supported. Point HTTP-capable clients to `http://127.0.0.1:9960/mcp` (or generate configs with `--http`):

```bash
design-mode-mcp setup --project . --agent claude-code --http --apply --yes
```

### Subcommands

- `design-mode-mcp serve [--port 9960]` (or `--http`) — run the shared Streamable HTTP + WebSocket bridge in the foreground.
- `design-mode-mcp start | status | stop [--port 9960] [--json]` — manage a detached background Local MCP server.
- `design-mode-mcp setup --project <dir> --agent <claude-code|cursor|codex|opencode|all>` — preview or write project-local MCP configuration and `/design-mode` workflow files (add `--http` for Streamable HTTP `http://127.0.0.1:<port>/mcp`, `--npx` for `npx -y @designmode-app/mcp-local` stdio entries, and `--apply --yes` to write).
- `design-mode-mcp doctor [--port 9960]` — verify the CLI binary and localhost owner / browser extension health.

### Environment variables

- `DM_PORT` — override localhost WebSocket port (default `9960`). Match the Local port in the extension if changed.
- `POSTHOG_PROJECT_TOKEN` — strictly opt-in analytics (never set by default; all selectors, payloads, error messages, and tokens are scrubbed).
