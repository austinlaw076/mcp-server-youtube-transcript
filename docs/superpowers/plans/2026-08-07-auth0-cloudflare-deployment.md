# Auth0 and Cloudflare Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Configure a dedicated Auth0 tenant, deploy the Remote MCP user service, publish it through the existing Cloudflare Tunnel, and prove a real ChatGPT OAuth/tool round trip with rollback intact.

**Architecture:** Auth0 issues scoped RS256 access tokens after a Post-Login email allowlist Action. A user-level service injects non-repository configuration from BWS and listens on loopback; the existing locally-managed Cloudflare Tunnel publishes one hostname before its catch-all 404 rule.

**Tech Stack:** Auth0 tenant/Actions/API, BWS CLI, systemd user services, cloudflared 2026.3.0, Cloudflare DNS/Tunnel, MCP Inspector, ChatGPT Connector.

## Global Constraints

- Hostname: `youtube.openvm067.space`.
- Use the existing Cloudflare tunnel `7d08d601-1280-4b95-b03b-00b4ed9e18b6`.
- Keep the Remote MCP origin on `127.0.0.1` and an explicitly verified unused port.
- Use a dedicated Auth0 tenant and explicit email allowlist.
- Store Auth0 management/runtime secrets in BWS; never print secret values.
- Back up material configuration with zstd before mutation.
- Use user-level systemd units/drop-ins; do not edit existing service unit files directly.
- Preserve and verify every existing Cloudflare hostname and the OpenAI Tunnel fallback.

---

### Task 1: Establish Auth0 tenant and automation prerequisites

**Files:**
- Create: `deploy/auth0/README.md`
- Create: `deploy/auth0/tenant.yaml`
- Create: `deploy/auth0/actions/mcp-email-allowlist.js`

**Interfaces:**
- Produces: dedicated tenant issuer, API audience, scopes, Action, and ChatGPT-compatible client-registration choice

- [ ] **Step 1: Create the dedicated tenant in the Auth0 dashboard**

Create one production tenant dedicated to this MCP service. Record only its public issuer domain in `deploy/auth0/tenant.yaml`; do not commit credentials.

- [ ] **Step 2: Create the Auth0 API definition**

Set identifier/audience to `https://youtube.openvm067.space`, signing algorithm RS256, and permissions `transcript:read` plus `video:analyze`.

- [ ] **Step 3: Configure Authorization Code + PKCE client behavior**

Prefer CIMD when the tenant and ChatGPT connector expose it. If unavailable, enable DCR with the narrowest registration policy supported; record the selected method and the exact ChatGPT callback URL displayed by the connector.

- [ ] **Step 4: Write the allowlist Action**

Normalize `event.user.email` to lowercase, require `event.user.email_verified === true`, deny addresses absent from an Auth0 Action secret named `MCP_ALLOWED_EMAILS`, and set access-token claim `https://youtube.openvm067.space/mcp_allowed` to boolean true.

- [ ] **Step 5: Deploy Action and attach it to Post Login**

Use Auth0 CLI/deploy tooling after interactive administrator login. Export and diff tenant configuration to prove only the dedicated tenant changed.

- [ ] **Step 6: Verify with two accounts**

An allowlisted verified email receives the required audience/claims/scopes; a non-allowlisted account is denied before token issuance. Decode headers/claims only, never print full tokens.

- [ ] **Step 7: Commit declarative non-secret configuration**

Commit as `ops: define dedicated auth0 mcp tenant`.

### Task 2: Store runtime configuration in BWS and build the injection wrapper

**Files:**
- Create: `deploy/systemd/tunnel-youtube-remote-mcp.env.example`
- Create: `/home/austin/.local/libexec/youtube-remote-mcp` via an approved deployment patch
- Test: `deploy/systemd/wrapper.bats` or equivalent shell test

**Interfaces:**
- Produces: environment containing public Auth0 issuer/audience plus BWS-injected backend secrets
- Consumes: BWS secret IDs, not literal secret values

- [ ] **Step 1: Inventory BWS secret names and IDs safely**

Confirm Groq and TwelveLabs IDs already used by the stdio wrapper. Create separate Auth0 configuration secrets only where values are actually confidential. Do not output values.

- [ ] **Step 2: Write a failing wrapper test**

Stub `bws` and assert fail-closed behavior for missing secret, no value echoed to stdout/stderr, exact executable path, and preserved public configuration.

- [ ] **Step 3: Implement the minimal wrapper**

Fetch secrets at process start into environment, use `exec` for the Node HTTP entrypoint, and clear temporary shell variables. Do not write dotenv files.

- [ ] **Step 4: Run wrapper tests and a redacted dry run**

- [ ] **Step 5: Commit repository-side examples/tests**

Commit as `ops: add bws wrapper contract for remote mcp`.

### Task 3: Install the loopback Remote MCP user service

**Files:**
- Create: `/home/austin/.config/systemd/user/youtube-remote-mcp.service`
- Create: `deploy/systemd/youtube-remote-mcp.service`

**Interfaces:**
- Produces: restartable loopback service with `/healthz` and `/readyz`

- [ ] **Step 1: Select and prove an unused loopback port**

Use `ss -ltnp` and choose a port absent from listeners and existing service configs. Record it in the deployment report.

- [ ] **Step 2: Write and verify the unit offline**

Use `systemd-analyze --user verify`. Include `After=network-online.target`, bounded restart policy, working directory, wrapper executable, and hardening compatible with yt-dlp/faster-whisper temporary files.

- [ ] **Step 3: Install, daemon-reload, enable, and start**

Back up any pre-existing exact target file first. Confirm ActiveState, MainPID, restart count, loopback listener, and both probes.

- [ ] **Step 4: Exercise unauthenticated and signed-token requests locally**

Confirm 401 challenge without token and MCP initialization with a valid Auth0 token.

- [ ] **Step 5: Commit the unit template**

Commit as `ops: add remote mcp user service`.

### Task 4: Publish the hostname through the existing Cloudflare Tunnel

**Files:**
- Modify: `/home/austin/.cloudflared/config.yml`
- Create: `deploy/cloudflare/ingress-snippet.yml`
- Create: a timestamped zstd backup beside the active configuration

**Interfaces:**
- Produces: `youtube.openvm067.space` routed to the loopback service

- [ ] **Step 1: Resolve and validate exact mutation targets**

Record current config checksum, tunnel UUID, service state, connector count, and all existing hostnames. Confirm the final rule is `http_status:404`.

- [ ] **Step 2: Create a zstd backup**

Back up only the exact active config with timestamp and checksum; verify decompression with `zstd -t`.

- [ ] **Step 3: Add the hostname rule before catch-all**

Export the verified port as `REMOTE_MCP_PORT`, then point
`youtube.openvm067.space` to `http://127.0.0.1:${REMOTE_MCP_PORT}`. Keep every
existing rule byte-for-byte except necessary insertion.

- [ ] **Step 4: Validate configuration before reload**

Run `cloudflared tunnel ingress validate` and `cloudflared tunnel ingress rule https://youtube.openvm067.space/mcp`; expect the new rule and exact origin.

- [ ] **Step 5: Create/verify DNS route**

Use `cloudflared tunnel route dns 7d08d601-1280-4b95-b03b-00b4ed9e18b6 youtube.openvm067.space`. Verify DNS resolves to the tunnel route without exposing the origin IP.

- [ ] **Step 6: Reload the existing service and verify all routes**

Restart only after offline validation. Check service state/logs, new public discovery/401 behavior, and each pre-existing hostname's expected status.

- [ ] **Step 7: Commit the non-secret snippet**

Commit as `ops: document cloudflare ingress for youtube mcp`.

### Task 5: Complete ChatGPT OAuth linking and real tool E2E

**Files:**
- Create: `docs/deployment/chatgpt-e2e-report.md`

**Interfaces:**
- Produces: evidence of ChatGPT discovery and calls through public Remote MCP

- [ ] **Step 1: Create the ChatGPT connector in the correct workspace**

Select server-address connection, enter `https://youtube.openvm067.space/mcp`, choose OAuth, and let ChatGPT discover resource/Auth0 metadata. Do not choose OpenAI Tunnel for this connector.

- [ ] **Step 2: Complete allowlisted OAuth login**

Verify consent scopes and callback origin. Confirm Auth0 logs show the dedicated client/flow and no non-allowlisted success.

- [ ] **Step 3: Verify tool discovery**

Confirm exactly three tools with the correct schemas and security requirements.

- [ ] **Step 4: Run low-cost round trips**

Call `get_video_info`, then a short subtitle-backed `get_transcript`. Confirm journal request arrival, actual-source metadata, and no credential material in logs.

- [ ] **Step 5: Verify authorization boundaries**

Use a token lacking `video:analyze` to prove denial. Run a real TwelveLabs analysis only with explicit quota-canary approval.

- [ ] **Step 6: Verify non-allowlisted login denial**

Confirm Auth0 denies before issuing an access token and MCP receives no tool request.

- [ ] **Step 7: Write the evidence report and commit**

Include timestamps, HTTP status, tool names, source metadata, service state, and redacted request IDs. Commit as `docs: record chatgpt remote mcp e2e evidence`.

### Task 6: Prove fallback and rollback

**Files:**
- Modify: `docs/deployment/chatgpt-e2e-report.md`
- Create: `docs/deployment/rollback.md`

**Interfaces:**
- Produces: tested recovery path and independent OpenAI Tunnel fallback

- [ ] **Step 1: Stop only the Remote MCP user service**

Confirm the public hostname fails closed while the existing OpenAI Tunnel service remains active/ready and stdio list-tools still succeeds.

- [ ] **Step 2: Restore Remote MCP and verify recovery**

Start the service and repeat public health, OAuth challenge, and one tool call.

- [ ] **Step 3: Dry-run exact Cloudflare rollback**

Validate the backed-up config, document the commands to restore it, and verify the DNS deletion target without deleting it during the dry run.

- [ ] **Step 4: Run security and secret scans**

Scan repository diff, user unit, wrapper output, logs, and report for tokens, API keys, email allowlist values, and internal temporary paths.

- [ ] **Step 5: Final independent review**

Invoke an integration reviewer and adversarial security reviewer. Resolve every High/Medium finding, rerun affected checks, and require PASS before handoff.

- [ ] **Step 6: Commit rollback documentation**

Commit as `docs: add remote mcp rollback and fallback proof`.
