# `@scanhub/mcp-server`

Stdio **MCP** bridge for [ScanHub](https://scanhub.com). Forwards JSON-RPC 2.0 `initialize`, `tools/list`, `tools/call`, and `ping` to `POST https://scanhub.com/api/mcp`.

This package is a thin client: it uses Node 18+ built-in `fetch` only. Detection, scoring, and report generation run on ScanHub servers — not in this package.

MCP Registry name: `io.github.scanhub-hq/mcp-server`

## Install

```bash
npx -y @scanhub/mcp-server
```

Or install globally:

```bash
npm i -g @scanhub/mcp-server
scanhub-mcp
```

## Environment

| Variable | Description |
| --- | --- |
| `SCANHUB_API_URL` | Base URL (default `https://scanhub.com`) |
| `SCANHUB_API_KEY` | Optional API key for Pro+ quotas |

## Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "scanhub": {
      "command": "npx",
      "args": ["-y", "@scanhub/mcp-server"],
      "env": {
        "SCANHUB_API_KEY": "YOUR_KEY_OPTIONAL"
      }
    }
  }
}
```

## Cursor

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "scanhub": {
      "command": "npx",
      "args": ["-y", "@scanhub/mcp-server"],
      "env": {
        "SCANHUB_API_KEY": "${env:SCANHUB_API_KEY}"
      }
    }
  }
}
```

## VS Code

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "scanhub": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@scanhub/mcp-server"],
      "env": {
        "SCANHUB_API_KEY": "${input:scanhub-api-key}"
      }
    }
  }
}
```

## Tools

Proxied from ScanHub (`tools/list` / `tools/call`):

| Tool | Description |
| --- | --- |
| `scan_url` | Run a live ScanHub URL security scan with SSRF protections. |
| `scan_github_repo` | Scan a public GitHub repository for secrets, CVEs, MCP/AI risks, and AIBOM signals. |
| `scan_mcp_config` | Scan pasted MCP JSON / SKILL.md content or a public HTTPS config URL. |
| `lookup_trust_registry` | Search the public ScanHub Trust Registry. |
| `check_threat_indicator` | Lookup an indicator in ScanHub threat telemetry. |

## Rate limits and visibility

- The ScanHub MCP HTTP endpoint (`POST /api/mcp`) is rate-limited to **30 requests per minute** per client (IP or API key).
- Optional `SCANHUB_API_KEY` raises available quotas for Pro+ plans.
- The companion CLI (`npx scanhub`) defaults new scans to **unlisted** (report URL works; not listed in the Trust Registry or sitemap). Use `--public` on the CLI to publish. MCP scan tools do not currently accept a visibility argument; Trust Registry updates for MCP config scans require an authenticated API key.

## Security

All detection runs **server-side** on ScanHub. This npm package only forwards JSON-RPC over stdio and does not ship detection rules, scoring weights, signatures, classifiers, or heuristics.

Report security issues to [security@scanhub.com](mailto:security@scanhub.com) or https://scanhub.com/security.

## Docs

- Product docs: https://scanhub.com/docs
- OpenAPI: https://scanhub.com/openapi.json

## Develop

```bash
npm install
npm run build
npm test
```
