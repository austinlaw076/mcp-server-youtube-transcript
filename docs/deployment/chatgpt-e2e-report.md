# ChatGPT Remote MCP E2E report (in progress)

Date: 2026-08-08 HKT
Worktree: `/home/austin/.codex/worktrees/yt-transcript-mcp-auth0`
HEAD: `e9d7b3a`

## Completed offline acceptance

| Gate | Result | Evidence |
|---|---|---|
| Superset unit/contract tests | PASS | `npm test -- --run` → 30/30 |
| Typecheck | PASS | `npm run typecheck` |
| Build | PASS | `npm run build` |
| Source fallback matrix | PASS | `src/transcription/pipeline.test.ts` |
| OAuth verifier + HTTP 401/metadata | PASS | `src/auth/auth0-verifier.test.ts`, `src/http/auth-challenge.test.ts` |
| Loopback port selection | PASS | `8741` free; stored in deploy templates |
| Cloudflare config path resolved | PASS | `/home/austin/.cloudflared/config.yml` tunnel `7d08d601-...` |
| systemd unit installed (not started) | PASS | `~/.config/systemd/user/youtube-remote-mcp.service` |
| BWS wrapper installed | PASS | `~/.local/libexec/youtube-remote-mcp` |

## Blocked live gates (require Austin)

1. **Dedicated Auth0 tenant + issuer** (`deploy/auth0/tenant.yaml` still `REPLACE_ME`)
2. Post-Login allowlist secret with Austin email
3. Start user service with `AUTH0_ISSUER`
4. Root-owned cloudflared rollback watchdog + 15-minute public route window
5. ChatGPT connector CIMD/PKCE against `https://youtube.openvm067.space/mcp`
6. Tool round-trips + non-allowlisted denial + rollback drill

## Explicit non-goals still open

- Real Groq provider-quota canary (needs separate approval)
- Real TwelveLabs canary (needs separate approval)
- OpenAI Tunnel org-context issue remains out of scope

## Rollback note

Do not publish Cloudflare hostname until Auth0 + local `/mcp` 401 are proven. On any CIMD failure, restore zstd snapshot of `/home/austin/.cloudflared/config.yml` and reload system `cloudflared.service`.
