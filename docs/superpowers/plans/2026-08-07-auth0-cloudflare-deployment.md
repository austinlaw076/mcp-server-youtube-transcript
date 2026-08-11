# Auth0 and Cloudflare Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Configure a dedicated Auth0 tenant, deploy the Remote MCP user service, publish it through the existing Cloudflare Tunnel, and prove a real ChatGPT OAuth/tool round trip with rollback intact.

**Architecture:** Auth0 issues scoped RS256 access tokens after a Post-Login email allowlist Action. A user-level service injects non-repository configuration from BWS and listens on a fixed verified loopback port persisted in deployment configuration; the existing system-level Docker `cloudflared.service` publishes one hostname before its catch-all 404 rule.

**Tech Stack:** Auth0 tenant/Actions/API, BWS CLI, systemd user services, cloudflared 2026.3.0, Cloudflare DNS/Tunnel, MCP Inspector, ChatGPT Connector.

## Global Constraints

- Hostname: `youtube.openvm067.space`.
- Use the existing Cloudflare tunnel `7d08d601-1280-4b95-b03b-00b4ed9e18b6`.
- Keep the Remote MCP origin on `127.0.0.1` and one explicitly verified unused
  port persisted in the Remote MCP deployment configuration.
- Use a dedicated Auth0 tenant and explicit email allowlist.
- Store Auth0 management/runtime secrets in BWS; never print secret values.
- Back up material configuration with zstd before mutation.
- Use user-level systemd units/drop-ins for the Remote MCP; do not edit existing
  service unit files directly. Use the existing system-level Docker
  `cloudflared.service` for the tunnel and prove its effective loaded config.
- Preserve and verify every existing Cloudflare hostname. Preserve the OpenAI
  Tunnel wrapper untouched; only local stdio `initialize`/`list_tools` is
  required, while its upstream organization-context problem remains unresolved
  and is not a rollout health requirement.

---

### Task 1: Establish Auth0 tenant and automation prerequisites

**Files:**
- Create: `deploy/auth0/README.md`
- Create: `deploy/auth0/tenant.yaml`
- Create: `deploy/auth0/actions/mcp-email-allowlist.js`

**Interfaces:**
- Produces: dedicated tenant issuer, API audience, scopes, fail-closed Action,
  and Auth0-only PKCE/allowlist evidence before any public route

- [ ] **Step 1: Create the dedicated tenant in the Auth0 dashboard**

Create one production tenant dedicated to this MCP service. Record only its public issuer domain in `deploy/auth0/tenant.yaml`; do not commit credentials.

- [ ] **Step 2: Create the Auth0 API definition**

Set identifier/audience to `https://youtube.openvm067.space`, signing algorithm RS256, and permissions `transcript:read` plus `video:analyze`.


- [ ] **Step 3: Validate Auth0-only PKCE and allowlist before public routing**

Before public DNS/ingress, validate dedicated-tenant issuer and PKCE metadata,
authorization behavior, and the fail-closed Action with local
issuer/authorization tests. Record redacted evidence for verified allowlisted,
non-allowlisted, missing-email, and unverified-email cases. This is not the
ChatGPT CIMD discovery gate, because ChatGPT needs the later reachable endpoint.
Keep DCR registration disabled and prove a registration attempt is denied before
every later CIMD window.

- [ ] **Step 4: Write the fail-closed allowlist Action**

Require `MCP_ALLOWED_EMAILS` to be a strictly parsed serialized JSON array of
strings. Trim and lowercase entries into an exact set; deny invalid JSON, empty
arrays, non-string/empty values, and normalized duplicates. Deny a missing,
unverified, or non-member email before token issuance, do not log email
addresses, and set access-token claim
`https://youtube.openvm067.space/mcp_allowed` to boolean true only after all
checks pass.

- [ ] **Step 5: Deploy Action and attach it to Post Login**

Use Auth0 CLI/deploy tooling after interactive administrator login. Export and diff tenant configuration to prove only the dedicated tenant changed.

- [ ] **Step 6: Verify fail-closed behavior with controlled accounts and secrets**

An allowlisted verified email receives the required audience/claims/scopes; a
non-allowlisted, missing-email, and unverified-email case are denied before
token issuance. Exercise invalid JSON, empty, invalid-entry, and duplicate
normalized allowlists in a controlled Action test. Decode headers/claims only,
never print full tokens or email addresses.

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

Use `ss -ltnp` and existing service/config searches to choose a port absent from
listeners and configuration. Store that exact numeric port in the persistent
Remote MCP deployment configuration used by both the user service and
Cloudflare ingress; record it in the deployment report and never substitute an
ephemeral shell variable.

- [ ] **Step 2: Write and verify the unit offline**

Use `systemd-analyze --user verify`. Include `After=network-online.target`, bounded restart policy, working directory, wrapper executable, and hardening compatible with yt-dlp/faster-whisper temporary files.

- [ ] **Step 3: Install, daemon-reload, enable, and start**

Back up any pre-existing exact target file first. Confirm ActiveState, MainPID, restart count, loopback listener, and both probes.

- [ ] **Step 4: Exercise unauthenticated and signed-token requests locally**

Confirm 401 challenge without token and MCP initialization with a valid Auth0 token.

- [ ] **Step 5: Commit the unit template**

Commit as `ops: add remote mcp user service`.

### Task 3A: Install and prove the scoped Cloudflare rollback watchdog

**Files:**
- Create later during the scoped deployment: root-owned, non-user-writable helper
  `/usr/local/libexec/youtube-mcp-cloudflared-rollback`
- Create later during the scoped deployment: separately named root-owned oneshot
  unit `/etc/systemd/system/youtube-mcp-cloudflared-rollback@.service`
- Create later during each arm procedure: root-owned SHA-256 manifest and zstd
  snapshot under a dedicated non-user-writable state directory

**Interfaces:**
- Produces: a transient 15-minute watchdog timer that invokes the root-owned
  oneshot restore helper without modifying `cloudflared.service`
- Consumes: only the validated effective config path, its SHA-256 manifest, and
  the zstd snapshot generated by the same arm procedure

- [ ] **Step 1: Define and validate the arm inputs**

Resolve the effective persistent Cloudflare config to an absolute validated path.
In the same procedure, create its zstd snapshot and SHA-256 manifest in the
root-owned state directory, then verify both before arming. The helper rejects
missing, mismatched, user-writable, or separately supplied path/manifest/snapshot
inputs.

- [ ] **Step 2: Install the isolated helper and watchdog unit**

Install the helper and separately named oneshot unit root-owned and non-user-
writable. Do not edit `cloudflared.service`; use the separate unit and a
transient systemd timer to invoke it. The expiry action atomically restores the
zstd snapshot to the validated config path, verifies the SHA-256 checksum,
reloads system `cloudflared.service`, validates the actually loaded config, and
proves public `/mcp` fails closed.

- [ ] **Step 3: Run a pre-public firing canary**

Before any public ingress change, arm the transient watchdog against the
validated current snapshot and let it fire. Prove active state before expiry,
atomic restore, checksum verification, `cloudflared.service` reload and loaded-
config validation, and public `/mcp` fail-closed behavior. Fail the rollout if
the canary does not complete exactly.

- [ ] **Step 4: Record the arm/disarm contract**

For every route window, enforce this order: snapshot/manifest verification,
watchdog-active proof, then ingress reload. The helper may be explicitly
disarmed only after all ChatGPT CIMD tool calls pass and recorded success is
present; no DCR-only result authorizes a success disarm.

### Task 4: Publish the hostname through the existing Cloudflare Tunnel

**Files:**
- Modify: the effective persistent config loaded by system-level Docker `cloudflared.service` (resolve and record exact path before mutation)
- Create: `deploy/cloudflare/ingress-snippet.yml`
- Create: a timestamped zstd backup beside the active configuration

**Interfaces:**
- Produces: `youtube.openvm067.space` routed to the loopback service

- [ ] **Step 1: Resolve and validate exact mutation targets**

Inspect `systemctl cat cloudflared.service`, its Docker/container arguments, and
the running container to resolve the exact loaded persistent config path. Record
that config checksum, tunnel UUID, service state, container ID/image, connector
count, and all existing hostnames. Confirm the final rule is `http_status:404`.

- [ ] **Step 2: Create a zstd backup**

Back up only the exact loaded persistent config with timestamp and checksum;
verify decompression with `zstd -t` and retain the path for the restore drill.

- [ ] **Step 3: Add the hostname rule before catch-all**

Read the fixed verified port from persistent Remote MCP deployment configuration
and point `youtube.openvm067.space` to that literal
`http://127.0.0.1:<verified-port>` origin. Keep every existing rule byte-for-byte
except necessary insertion; do not use a transient `REMOTE_MCP_PORT` variable.

- [ ] **Step 4: Validate configuration before reload**

Run `cloudflared tunnel ingress validate` and `cloudflared tunnel ingress rule https://youtube.openvm067.space/mcp`; expect the new rule and exact origin.

- [ ] **Step 5: Create/verify DNS route**

Use `cloudflared tunnel route dns 7d08d601-1280-4b95-b03b-00b4ed9e18b6 youtube.openvm067.space`. Verify DNS resolves to the tunnel route without exposing the origin IP.



- [ ] **Step 6: Arm the 15-minute rollback watchdog, then create the controlled route**

Restart the existing system-level `cloudflared.service` only after offline
validation. Prove service state, effective loaded-config checksum, replacement
container identity/log readiness, new public discovery/401 behavior, ingress
rule selection, and each pre-existing hostname's expected status. Permit this
route only after the Remote MCP has passed `/healthz` and `/readyz` and a local
unauthenticated `/mcp` request has proved fail-closed 401 behavior. Treat the
route as a deterministic maximum 15-minute window for the next ChatGPT gate.
Immediately before this CIMD window, re-prove that DCR registration is disabled
and a registration attempt is denied.
Before enabling ingress, the designated operator must remain present and arm an
independent one-shot systemd rollback watchdog using only the validated config
path, same-procedure SHA-256 manifest, and exact zstd-backed Cloudflare ingress
snapshot from Task 3A. Enforce this fixed order: snapshot/manifest verification,
watchdog-active proof, then ingress reload. Unless explicitly disarmed after all
ChatGPT CIMD tool calls pass and recorded success exists, the watchdog must
atomically restore that exact snapshot, verify its checksum, reload and validate
the actually loaded `cloudflared.service` config, and prove the public endpoint
fails closed. Only protected-resource metadata and the 401 challenge are
anonymous; no unauthenticated MCP call may succeed.

- [ ] **Step 7: Commit the non-secret snippet**

Commit as `ops: document cloudflare ingress for youtube mcp`.

### Task 5: Complete ChatGPT OAuth linking and real tool E2E

**Files:**
- Create: `docs/deployment/chatgpt-e2e-report.md`

**Interfaces:**
- Produces: evidence of ChatGPT discovery and calls through public Remote MCP


- [ ] **Step 1: Run the live ChatGPT CIMD/PKCE gate on the controlled endpoint**

Select server-address connection, enter `https://youtube.openvm067.space/mcp`, choose OAuth, and let ChatGPT discover resource/Auth0 metadata. Do not choose OpenAI Tunnel for this connector.

- [ ] **Step 2: Complete allowlisted OAuth login**

Verify consent scopes and callback origin. Confirm Auth0 logs show the dedicated client/flow and no non-allowlisted success.

- [ ] **Step 3: Verify tool discovery**

Confirm exactly three tools with the correct schemas and security requirements.

- [ ] **Step 4: Run low-cost round trips**

Call `get_video_info`, then a short subtitle-backed `get_transcript`, and a
public Cloudflare-routed `source=whisper` canary. Confirm journal request
arrival, actual-source metadata (`whisper` for the canary), and no credential
material in logs.

- [ ] **Step 5: Verify authorization boundaries**

Use a token lacking `video:analyze` to prove denial. Through the public
Cloudflare route, exercise metadata availability during work, timeout behavior,
client cancellation, and bounded concurrency. Cover Groq with a fake-provider
contract; run a real Groq provider-quota canary only after separate approval.
Run a real TwelveLabs analysis only with explicit quota-canary approval.

- [ ] **Step 6: Verify non-allowlisted login denial**

Confirm Auth0 denies before issuing an access token and MCP receives no tool request.

- [ ] **Step 7: Explicitly disarm only after ChatGPT CIMD tools pass**

Keep the watchdog active through discovery, OAuth, tool discovery, and all
ChatGPT CIMD tool calls. Only after every CIMD tool test passes and recorded
success is present may the present operator explicitly disarm it; no partial,
DCR-only, or manual assertion qualifies.

- [ ] **Step 8: Fail closed immediately on any gate failure**

If any ChatGPT discovery, OAuth, or tool test fails, immediately remove the
new ingress rule or restore the zstd backup, restart the system-level Docker
`cloudflared.service`, and prove the public `/mcp` endpoint fails closed. Record
the failure and rollback evidence; do not leave a prolonged public
unauthenticated route.

- [ ] **Step 9: Consider the separately approved DCR branch only after CIMD rollback**

Only if CIMD discovery itself fails, first complete Step 8 and verify the first
controlled route is rolled back and publicly fail-closed. Then, and only after a
new explicit approval, prepare a verifiable strict DCR registration ACL and
record its domain-level connection, third-party-client grant, audience, scopes,
and callback prerequisites. Prove registration is denied while DCR remains
disabled; after enable, prove an unauthorized registration is still denied. If
either negative test or ACL proof fails, leave DCR disabled and stop the rollout.
Only then re-arm a new independent one-shot watchdog and open a new maximum
15-minute controlled window on the same `https://youtube.openvm067.space/mcp`
endpoint with the operator present. Run DCR token and allowlist tests; any
failure triggers the same immediate manual rollback, while ChatGPT
unavailability, abandonment, or missing explicit success by 15 minutes leaves
the watchdog to restore the exact zstd snapshot, reload/verify
`cloudflared.service`, and prove public fail-closed. This DCR-only branch may
not success-disarm the watchdog; it ends in rollback unless a later separately
approved CIMD-success criterion is met.

- [ ] **Step 10: Write the evidence report and commit**

Include timestamps, HTTP status, tool names, source metadata, service state, and redacted request IDs. Commit as `docs: record chatgpt remote mcp e2e evidence`.

### Task 6: Prove fallback and rollback

**Files:**
- Modify: `docs/deployment/chatgpt-e2e-report.md`
- Create: `docs/deployment/rollback.md`

**Interfaces:**
- Produces: tested recovery path and independent OpenAI Tunnel fallback

- [ ] **Step 1: Stop only the Remote MCP user service**

Confirm the public hostname fails closed. Leave the OpenAI Tunnel wrapper
untouched and run local stdio `initialize` plus `list_tools`; record that its
upstream `tunnel_active_organization_required` organization-context problem is
unresolved and is not a required live-healthy condition for this rollout.

- [ ] **Step 2: Restore Remote MCP and verify recovery**

Start the service and repeat public health, OAuth challenge, and one tool call.

- [ ] **Step 3: Dry-run exact Cloudflare rollback**

Perform a rollback restore drill: validate the zstd backup, restore it to the
exact effective config path with a recoverable saved copy of the changed config,
restart the system-level Docker `cloudflared.service`, prove the restored config
and container loaded it, and re-run all existing-hostname regressions. Restore
the approved forward config after the drill and repeat the same proofs. Verify
the DNS deletion target without deleting it.

- [ ] **Step 4: Run security and secret scans**

Scan repository diff, user unit, wrapper output, logs, and report for tokens, API keys, email allowlist values, and internal temporary paths.

- [ ] **Step 5: Final independent review**

Invoke an integration reviewer and adversarial security reviewer. Resolve every High/Medium finding, rerun affected checks, and require PASS before handoff.

- [ ] **Step 6: Commit rollback documentation**

Commit as `docs: add remote mcp rollback and fallback proof`.
