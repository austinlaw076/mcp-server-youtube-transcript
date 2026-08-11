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
| `REMOTE_MCP_STATE_DIR` | service-owned durable job state; default `/home/austin/.local/state/yt-transcript-mcp` |
| `GROQ_API_KEY` / `GROQ_BWS_SECRET_ID` | optional Groq path |
| `DEEPINFRA_API_KEY` / `DEEPINFRA_BWS_SECRET_ID` | optional DeepInfra fallback |
| `TWELVELABS_API_KEY` / `TWELVELABS_BWS_SECRET_ID` | analyze_video |
| `WHISPER_PYTHON` / `WHISPER_MODEL` | local faster-whisper |

The HTTP backend does not parse OAuth metadata or scopes; access policy belongs to `mcp-auth-proxy`.

## Async audio transcription

`start_transcription` keeps the MCP request short: it returns a UUIDv4 job id and a
five-second poll interval while work is queued or running. Poll with
`get_transcription_status` and obtain completed text with `get_transcription_result`;
use `cancel_transcription` to abort work. Captions remain synchronous, and the hard
audio-duration limit is **7,200 seconds (two hours)**.

One HTTP service owns one SQLite job store and one worker. It runs an hourly cleanup;
terminal jobs and their transcript text are unreadable after 24 hours. The worker tries
Groq, DeepInfra, then local Whisper per chunk without logging BWS values or provider
authorization headers.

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
