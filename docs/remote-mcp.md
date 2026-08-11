# Remote MCP (loopback HTTP + reverse-proxy bearer authentication)

## Endpoints

- Public MCP: `https://youtube.openvm067.space/mcp`
- Authentication: the outer `mcp-auth-proxy` strips client credentials and injects the dedicated proxy bearer token.
- Local health: `http://127.0.0.1:<port>/healthz` and `/readyz`

## Bind

The HTTP process **must** bind `127.0.0.1` only. Cloudflare Tunnel publishes the hostname.

## Environment

| Variable | Purpose |
|---|---|
| `MCP_PROXY_BEARER_TOKEN` | Required high-entropy bearer token accepted only from `mcp-auth-proxy` |
| `REMOTE_MCP_HOST` | default `127.0.0.1` |
| `REMOTE_MCP_PORT` | fixed verified loopback port |
| `REMOTE_MCP_PUBLIC_ORIGIN` | `https://youtube.openvm067.space` |
| `GROQ_API_KEY` / `GROQ_BWS_SECRET_ID` | optional Groq path |
| `TWELVELABS_API_KEY` / `TWELVELABS_BWS_SECRET_ID` | analyze_video |
| `WHISPER_PYTHON` / `WHISPER_MODEL` | local faster-whisper |

The HTTP backend does not parse OAuth metadata or scopes; access policy belongs to `mcp-auth-proxy`.

## Run

```bash
npm run build
MCP_PROXY_BEARER_TOKEN=REPLACE_WITH_SECRET REMOTE_MCP_PORT=8741 npm run start:http
```

## Probes (sanitized)

```bash
curl -sS http://127.0.0.1:8741/healthz
curl -i -H 'Authorization: Bearer REPLACE_WITH_SECRET' http://127.0.0.1:8741/mcp
curl -sS -D- http://127.0.0.1:8741/mcp -o /dev/null   # expect 401 + WWW-Authenticate
```

Never print bearer tokens, BWS secret values, or raw process environments.
