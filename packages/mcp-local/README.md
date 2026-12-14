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

### Subcommands

- `design-mode-mcp setup --project <dir> --agent <claude-code|cursor|codex|opencode|all>` — preview or write project-local MCP configuration and `/design-mode` workflow files (dry-run by default; add `--npx` for `npx -y @designmode-app/mcp-local` entries instead of the local executable path, and `--apply --yes` to write).
- `design-mode-mcp doctor [--port 9960]` — verify the CLI binary and localhost owner / browser extension health.

### Environment variables

- `DM_PORT` — override localhost WebSocket port (default `9960`). Match the Local port in the extension if changed.
- `POSTHOG_PROJECT_TOKEN` — strictly opt-in analytics (never set by default; all selectors, payloads, error messages, and tokens are scrubbed).
