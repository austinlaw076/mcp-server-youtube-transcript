# Remote MCP (loopback HTTP + Auth0)

## Endpoints

- Public MCP: `https://youtube.openvm067.space/mcp`
- Protected resource metadata: `https://youtube.openvm067.space/.well-known/oauth-protected-resource`
- Local health: `http://127.0.0.1:<port>/healthz` and `/readyz`

## Bind

The HTTP process **must** bind `127.0.0.1` only. Cloudflare Tunnel publishes the hostname.

## Environment

| Variable | Purpose |
|---|---|
| `AUTH0_ISSUER` | Auth0 issuer URL (trailing slash normalized) |
| `AUTH0_AUDIENCE` | `https://youtube.openvm067.space` |
| `AUTH0_ALLOWED_CLAIM` | `https://youtube.openvm067.space/mcp_allowed` |
| `REMOTE_MCP_HOST` | default `127.0.0.1` |
| `REMOTE_MCP_PORT` | fixed verified loopback port |
| `REMOTE_MCP_PUBLIC_ORIGIN` | `https://youtube.openvm067.space` |
| `GROQ_API_KEY` / `GROQ_BWS_SECRET_ID` | optional Groq path |
| `TWELVELABS_API_KEY` / `TWELVELABS_BWS_SECRET_ID` | analyze_video |
| `WHISPER_PYTHON` / `WHISPER_MODEL` | local faster-whisper |

## Scopes

- `transcript:read` → `get_transcript`, `get_video_info`
- `video:analyze` → `analyze_video`

Required JWT claim: `https://youtube.openvm067.space/mcp_allowed === true`

## Run

```bash
npm run build
AUTH0_ISSUER=https://YOUR_TENANT.auth0.com/ REMOTE_MCP_PORT=8741 npm run start:http
```

## Probes (sanitized)

```bash
curl -sS http://127.0.0.1:8741/healthz
curl -sS http://127.0.0.1:8741/.well-known/oauth-protected-resource
curl -sS -D- http://127.0.0.1:8741/mcp -o /dev/null   # expect 401 + WWW-Authenticate
```

Never print bearer tokens, BWS secret values, or raw process environments.
