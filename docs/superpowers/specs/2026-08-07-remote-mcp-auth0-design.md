# Remote MCP with Auth0 Design

Date: 2026-08-07

## Objective

Rebase the customized YouTube Transcript MCP service on
`kimtaeyoon83/mcp-server-youtube-transcript`, then expose the resulting feature
superset to ChatGPT through a public Remote MCP endpoint at
`https://youtube.openvm067.space/mcp`. Use Auth0 OAuth 2.1 to authenticate an
explicit email allowlist, while retaining the existing OpenAI Tunnel and stdio
transport as an independent fallback.

This deployment avoids the OpenAI Tunnel control-plane path that currently
returns `tunnel_active_organization_required`. OAuth protects the new public
endpoint; it does not grant or repair OpenAI organization permissions.

## Scope

The implementation will:

- Use commit `50b21f90884fc02a3c3f4adef587ba6c6f87be3b` from
  `kimtaeyoon83/mcp-server-youtube-transcript` as the reviewed migration base.
- Preserve the new base's language selection, timestamp formatting, ad-chapter
  filtering, structured output, Shorts/video-ID handling, and tool annotations.
- Preserve the current `get_transcript`, `get_video_info`, and `analyze_video`
  behavior and their existing Groq, local Whisper, and TwelveLabs backends.
- Extract transport-independent MCP server construction from the current stdio
  entrypoint.
- Keep a stdio entrypoint for the existing OpenAI Tunnel.
- Add a Streamable HTTP entrypoint bound only to loopback.
- Add standards-compliant OAuth discovery, bearer-token validation, scopes,
  and allowlist enforcement using a dedicated Auth0 tenant.
- Route `youtube.openvm067.space` through the existing Cloudflare Tunnel.
- Deploy the Remote MCP endpoint as a separate user service.

The implementation will not replace or remove the current OpenAI Tunnel, move
Whisper inference away from the host, or expose Groq/TwelveLabs credentials to
ChatGPT or Auth0.

## Base Migration Strategy

The migration will be performed from a clean checkout of the reviewed
`kimtaeyoon83` commit rather than by changing the remote of the currently dirty
working tree. Existing local changes are treated as source material to port and
must not be overwritten or discarded.

The resulting public tool contract is a feature superset:

- `get_transcript` keeps the new base's `lang`, `include_timestamps`, and
  `strip_ads` inputs and adds the existing
  `source=auto|youtube_subtitles|whisper|groq_whisper` selection.
- `source=auto` attempts YouTube subtitles first. It enters the Groq Whisper
  then local CPU faster-whisper chain only when the subtitle adapter raises the
  explicit typed `SubtitleUnavailableError`; HTTP 429, authentication, timeout,
  parse, and other subtitle failures are returned without fallback. Within that
  chain, local Whisper is attempted only after an explicit typed Groq-unavailable
  result, never after Groq 429, authentication, timeout, or parse failures. The
  language, timestamp, and ad-filtering options apply when the selected source
  can support them; the result explicitly reports which options were applied.
- `source=groq_whisper` is a legacy explicit audio mode: it calls Groq Whisper
  directly, then local CPU faster-whisper only for an explicit typed
  Groq-unavailable result (never for Groq 429, authentication, timeout, or parse
  failures). Results still report the actual source, engine, and model.
- `get_video_info` is retained as a separate tool.
- `analyze_video` accepts both direct media URLs from the new base and YouTube
  watch URLs through the existing controlled download-and-upload path.
- All tool results preserve structured content while also returning ordinary
  MCP text content for client compatibility.

The migration will be delivered in reviewable stages: import new base, establish
behavior characterization tests, port transcript fallbacks, port video metadata
and analysis behavior, extract the shared server factory, and finally add HTTP
OAuth transport. This order keeps base migration failures distinguishable from
transport or authentication failures.

## Architecture

The codebase will have one tool core and two transport entrypoints:

1. The shared MCP server factory defines tools, schemas, annotations, handlers,
   and error normalization without starting a transport.
2. The existing stdio entrypoint attaches the factory to `StdioServerTransport`.
3. A new HTTP entrypoint attaches the same factory to Streamable HTTP and adds
   HTTP health, OAuth discovery, authorization, rate limits, and request bounds.

The primary request path is:

`ChatGPT -> Cloudflare Tunnel -> loopback HTTP MCP -> Auth0 JWT validation -> shared tool core`

The fallback remains:

`OpenAI Tunnel -> stdio entrypoint -> shared tool core`

The two transports run as separate processes. Failure or restart of the Remote
MCP process must not interrupt the stdio fallback.

## Public Ingress

The existing named Cloudflare Tunnel will gain one ingress rule:

- Hostname: `youtube.openvm067.space`
- Origin: the Remote MCP service on one fixed, preflight-verified
  `127.0.0.1` port persisted in the Remote MCP deployment configuration
- Default unmatched traffic continues to return HTTP 404

The origin will not listen on a public interface and no VPS inbound port will
be opened. Cloudflare provides public TLS; the MCP service remains reachable
locally for probes and controlled end-to-end tests.

## OAuth 2.1 Design

Auth0 will run in a dedicated MCP tenant. ChatGPT will use Authorization Code
with PKCE S256. The compatibility gate has a deliberately staged sequence:

1. Before any public route, validate the Auth0-only tenant configuration, PKCE
   metadata, and fail-closed allowlist with local issuer/authorization tests.
2. Only after the zstd configuration backup, loopback health proof, and proof
   that every unauthenticated `/mcp` request fails closed, have the designated
   operator arm an independent one-shot systemd rollback watchdog, remain
   present, and create one controlled production Cloudflare route with a hard
   maximum 15-minute exposure window. If no explicit success disarm occurs, the
   watchdog restores the exact zstd-backed ingress snapshot and reloads and
   verifies `cloudflared.service`.
3. Run live ChatGPT CIMD/PKCE discovery, authorization, callback, token
   exchange, and tool tests at `https://youtube.openvm067.space/mcp`.
4. On any discovery, OAuth, or tool-test failure, the present operator
   immediately removes or restores ingress and proves the public endpoint fails
   closed. If ChatGPT is unavailable, the attempt is abandoned, or explicit
   success is not recorded within 15 minutes, the watchdog performs that
   rollback and the same public fail-closed proof follows.

Dynamic Client Registration (DCR) is disabled by default and is an explicit
separately-approved branch, not a CIMD prerequisite. Before every CIMD window,
prove a registration attempt is denied. DCR can begin only after CIMD discovery
has failed, the first controlled route has been rolled back, and public
fail-closed status has been verified. Only then may DCR ACL, permitted
domain-level connection, third-party-client grant, audience, scopes, and
callback prerequisites be prepared and separately approved. The strict,
verifiable registration ACL must prove a negative registration test before
enable and an unauthorized negative registration test after enable; if the ACL
cannot be proven, leave DCR disabled and stop the rollout. That approval may
authorize a new controlled 15-minute window on the same
`https://youtube.openvm067.space/mcp` endpoint, with a newly armed watchdog, a
present operator, live token/allowlist tests, and the same
immediate/manual-or-watchdog rollback rule.

The Remote MCP server will expose protected-resource metadata at:

`https://youtube.openvm067.space/.well-known/oauth-protected-resource`

Unauthenticated MCP requests will return HTTP 401 with a `WWW-Authenticate`
challenge that points to this metadata. The metadata will identify the Remote
MCP resource, the dedicated Auth0 issuer, and supported scopes. Auth0 will
publish its OAuth/OIDC discovery metadata and JWKS.

Every protected request must pass all of these checks:

- Valid signature from the configured Auth0 JWKS
- Exact issuer match
- Exact audience/resource match for `https://youtube.openvm067.space`
- Current `exp` and valid `nbf`, when present
- Required scope for the selected tool
- A namespaced `mcp_allowed=true` authorization claim

The server will not trust an email string in an unverified request.

## Allowlist and Scopes

An Auth0 Post-Login Action will enforce the approved email allowlist. Its
`MCP_ALLOWED_EMAILS` secret must be a serialized JSON array of strings (or a
locked Auth0 secret value with that exact JSON representation). It must parse
strictly, trim and lowercase every entry, reject an empty array, non-string or
empty entries, invalid JSON, and normalized duplicates. The Action must reject
missing email, unverified email, or an email not in that exact normalized set
before token issuance; it must never log an email address. For an approved user,
the Action adds a namespaced `mcp_allowed=true` claim to the access token. The
Remote MCP server checks that claim in addition to standard JWT validation.

Scopes are intentionally narrow:

- `transcript:read`: `get_transcript` and `get_video_info`
- `video:analyze`: `analyze_video`

Tool security metadata will describe the required scope per tool. The
`analyze_video` tool receives a separate scope because it uploads video to
TwelveLabs and consumes materially different quota.

The exact allowlisted email addresses are deployment inputs and must be stored
in Auth0 configuration, not committed to this repository.

## Existing Tool Behavior

The transport refactor must preserve these contracts:

- `source=auto` preserves the subtitle-first contract: only an explicit
  `SubtitleUnavailableError` may enter Groq Whisper then local CPU
  faster-whisper fallback. It must not fall back for 429, authentication,
  timeout, parse, or other backend failures.
- `source=youtube_subtitles` uses only YouTube subtitles.
- `source=whisper` uses only local CPU Whisper and never Gemini or Groq.
- `source=groq_whisper` is accepted as a legacy explicit input mode and calls
  direct Groq Whisper, then local CPU Whisper only on typed Groq-unavailable.
- Transcript results report the actual source (`youtube_subtitles`,
  `groq_whisper`, or `whisper`), engine, model, and detected language; `auto`
  is an input selection only and must never be reported as the output source.
- `analyze_video` continues to use TwelveLabs and clearly reports its external
  upload/retention behavior. It supports both direct media URLs and the existing
  YouTube download path.
- BWS remains the runtime source for Groq and TwelveLabs secrets.

The merged contract additionally preserves language fallback, optional
timestamps, ad-chapter filtering, Shorts/direct-video-ID inputs, structured
content, and tool annotations from the new base.

## Resource Protection

Authentication endpoints and tool discovery must remain responsive while
transcription or analysis jobs are active. Transcript and video-analysis work
will therefore use separate bounded concurrency gates.

The HTTP layer will enforce:

- Per-identity request-rate limits
- Request-body size limits
- Transport and idle timeouts that do not terminate valid long-running tool
  operations prematurely
- A stricter concurrency limit for `analyze_video`
- Bounded error bodies and sanitized logs

No HTTP response or log may contain BWS values, bearer tokens, Auth0 secrets,
full temporary paths, or raw child-process environments.

## Health and Operations

The Remote MCP process exposes:

- `/healthz`: process and HTTP event-loop liveness
- `/readyz`: MCP initialization and required runtime dependency readiness

It runs as a dedicated user service with restart limits and explicit runtime
environment injection. Existing system service units will not be edited;
overrides must use user-level service units or drop-ins.

Cloudflare is operated by the existing system-level Docker
`cloudflared.service`; this rollout does not introduce a second tunnel manager.
Before changing its effective persistent configuration, the exact active config
will be backed up with zstd. The fixed verified loopback port is stored in the
persistent Remote MCP deployment configuration and used verbatim by ingress.
Acceptance requires restart, loaded-config, and Cloudflare container proof,
ingress-rule validation, regression probes for every existing hostname, and a
rollback restore drill from the zstd backup. The stdio/OpenAI Tunnel wrapper is
preservation-only: leave it untouched and prove local stdio `initialize` and
`list_tools`. Its upstream organization-context
`tunnel_active_organization_required` problem remains unresolved and is not a
required live-healthy condition for this rollout.

The controlled public route exposes only protected-resource metadata and the
standards-compliant 401 challenge before authentication; it must never create a
period in which unauthenticated MCP calls are accepted. Each route window has a
hard maximum of 15 minutes, a designated operator continuously present, and an
independent one-shot systemd rollback watchdog armed before ingress is enabled.
Absent an explicit success disarm, the watchdog restores the exact zstd-backed
Cloudflare ingress snapshot, reloads and verifies `cloudflared.service`, and
requires a public fail-closed probe. Any failed ChatGPT discovery, OAuth, or
tool canary triggers immediate manual ingress removal or backup restore followed
by that same proof.

The watchdog is a later scoped deployment task, not part of this documentation
change: install a dedicated root-owned, non-user-writable restore helper and a
separately named transient/oneshot systemd watchdog unit without modifying
`cloudflared.service`. The arm procedure accepts only a validated effective
config path, SHA-256 manifest, and zstd snapshot generated in that same
procedure. Its fixed order is snapshot/manifest verification, watchdog-active
proof, then ingress reload. On expiry it atomically restores the snapshot,
verifies the checksum, reloads system `cloudflared.service`, validates its
actually loaded config, and proves public `/mcp` fails closed. A pre-public
watchdog firing canary is required; success disarm is allowed only after ChatGPT
CIMD tools pass.

## Error Handling

- Missing or invalid authentication returns a standards-compliant OAuth 401
  challenge without internal details.
- A valid identity with insufficient scope receives an authorization error that
  identifies the missing scope.
- Invalid YouTube inputs remain MCP argument errors.
- Backend failures preserve the existing source/fallback semantics and return a
  concise provider-neutral failure to ChatGPT.
- Rate/concurrency exhaustion returns a retryable error with a bounded retry
  hint rather than silently queueing unlimited work.
- Health endpoints do not leak dependency versions, tenant IDs, or credentials.

## Verification and Acceptance

The deployment is complete only when all checks pass:

1. A request to `/mcp` without a token receives OAuth discovery information and
   a standards-compliant 401 challenge.
2. Before public routing, local issuer/authorization tests prove Auth0 PKCE
   metadata and the fail-closed allowlist; an account outside the allowlist
   cannot complete authorization.
   DCR registration remains disabled and a registration-denied test passes
   before every CIMD window.
3. The route is created only after its zstd backup, loaded-config/container
   proof, local health proof, unauthenticated `/mcp` 401 proof, and an
   independent one-shot systemd watchdog is armed. The designated operator stays
   present and the window lasts no more than 15 minutes.
4. An allowlisted account can link from ChatGPT at the reachable production
   endpoint and discover all three tools.
5. ChatGPT completes a public round trip through `get_video_info`.
6. `get_transcript` completes and reports the actual source and engine.
7. `analyze_video` works with `video:analyze` and fails clearly without it.
8. Tokens with the wrong issuer, audience, expiry, allowlist claim, or scope are
   rejected.
9. Rate, body-size, and concurrency controls are exercised without blocking
   health or OAuth discovery.
10. Logs and responses are scanned for credentials and sensitive runtime data.
11. A public Cloudflare E2E `source=whisper` canary completes and reports
    `source=whisper`; public metadata, timeout, cancellation, and bounded
    concurrency behavior are also exercised. Groq behavior is covered with a
    fake-provider contract unless a separate provider-quota canary is approved.
12. The untouched OpenAI Tunnel wrapper passes local stdio `initialize` and
    `list_tools`; its unresolved upstream organization-context issue is recorded
    but is not a required live-healthy condition.
13. Any failed ChatGPT discovery, OAuth, or tool test immediately removes or
    restores ingress and proves public `/mcp` fails closed. If ChatGPT is
    unavailable, abandoned, or lacks explicit success within 15 minutes, the
    armed watchdog restores the exact zstd snapshot, reloads/verifies
    `cloudflared.service`, and the same proof is recorded.
14. DCR is considered only after CIMD discovery has failed and the first route
    rollback is verified closed; a new approval, provable strict ACL, negative
    registration tests before and after enable, and separately armed 15-minute
    window on the same endpoint are required. If its ACL cannot be proven, DCR
    stays disabled and the rollout stops.
15. The root-owned helper and transient/oneshot watchdog unit are installed by
    the later scoped task and pass a pre-public firing canary. Arm order is
    snapshot/manifest verification, watchdog-active proof, then ingress reload;
    only completed ChatGPT CIMD tool tests may explicitly disarm it.
16. Cloudflare rollback restore is drilled from the zstd backup against the
    exact route, with all existing hostname regressions rechecked.

Local unit and integration tests are necessary but do not constitute completion
without a real ChatGPT OAuth link and tool-call round trip.

## Risks and Mitigations

- **Auth0 incompatibility:** Prove tenant-only PKCE metadata and allowlist
  behavior before routing, then run the live CIMD/PKCE gate only through the
  controlled reachable production endpoint. DCR follows only a failed and
  rolled-back CIMD attempt, requires new approval, a provable strict ACL and
  negative registration tests, and its own 15-minute watchdog-guarded window on
  that same endpoint, with live token and allowlist evidence.
- **Public quota abuse:** Enforce allowlist, claim, scopes, rate limits, and
  separate concurrency gates.
- **Transport refactor regression:** Keep tool handlers transport-independent
  and run the same behavior tests through stdio and HTTP.
- **Base migration regression:** Start from the pinned upstream commit, port
  local capabilities in isolated stages, and use characterization tests to
  prove the final contract is a superset rather than an accidental replacement.
- **Long-running request interruption:** Configure compatible MCP session and
  proxy timeouts, and verify with a representative transcription.
- **Cloudflare routing regression:** Add one explicit hostname before the final
  404 rule, back up first, and verify every existing hostname after reload.
- **Fallback drift:** Preserve the OpenAI Tunnel wrapper untouched and retain
  only local stdio `initialize`/`list_tools` as its rollout regression probe;
  do not misrepresent its unresolved organization-context issue as healthy.

## Deployment Inputs

Implementation cannot enter production until these non-repository values are
available:

- Dedicated Auth0 tenant domain/issuer
- Auth0 API audience for `https://youtube.openvm067.space`
- Approved email allowlist
- Auth0 management credentials needed to configure the API, Action, and client
  registration method, stored through BWS rather than source files
- The selected loopback port, confirmed unused during preflight
