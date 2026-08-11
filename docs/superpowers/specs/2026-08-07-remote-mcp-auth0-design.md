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
  `source=auto|youtube_subtitles|whisper` selection.
- `source=auto` attempts YouTube subtitles first, then Groq Whisper, then local
  CPU faster-whisper. The language, timestamp, and ad-filtering options apply
  when the selected source can support them; the result explicitly reports
  which options were applied.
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
- Origin: the Remote MCP service on a dedicated `127.0.0.1` port
- Default unmatched traffic continues to return HTTP 404

The origin will not listen on a public interface and no VPS inbound port will
be opened. Cloudflare provides public TLS; the MCP service remains reachable
locally for probes and controlled end-to-end tests.

## OAuth 2.1 Design

Auth0 will run in a dedicated MCP tenant. ChatGPT will use Authorization Code
with PKCE S256. Client identification will prefer Client ID Metadata Documents
(CIMD); Dynamic Client Registration (DCR) is the fallback if the final Auth0
tenant capability or ChatGPT connector flow requires it.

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

An Auth0 Post-Login Action will enforce the approved email allowlist. A user
outside the allowlist is denied before token issuance. For an approved user,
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

- `source=auto` prefers YouTube subtitles, then Groq Whisper, then local CPU
  faster-whisper fallback.
- `source=youtube_subtitles` uses only YouTube subtitles.
- `source=whisper` uses only local CPU Whisper and never Gemini or Groq.
- Transcript results report the actual source, engine, model, and detected
  language.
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

Before changing Cloudflare ingress, the active configuration will be backed up
with zstd. Rollback consists of removing the single hostname route, reloading
Cloudflare Tunnel, and stopping the Remote MCP user service. The stdio/OpenAI
Tunnel service remains available throughout.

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
2. An Auth0 account outside the email allowlist cannot complete authorization.
3. An allowlisted account can link from ChatGPT and discover all three tools.
4. ChatGPT completes a public round trip through `get_video_info`.
5. `get_transcript` completes and reports the actual source and engine.
6. `analyze_video` works with `video:analyze` and fails clearly without it.
7. Tokens with the wrong issuer, audience, expiry, allowlist claim, or scope are
   rejected.
8. Rate, body-size, and concurrency controls are exercised without blocking
   health or OAuth discovery.
9. Logs and responses are scanned for credentials and sensitive runtime data.
10. Stopping the Remote MCP service leaves the OpenAI Tunnel and stdio MCP
    healthy.
11. Cloudflare rollback is tested or dry-run validated against the exact route.

Local unit and integration tests are necessary but do not constitute completion
without a real ChatGPT OAuth link and tool-call round trip.

## Risks and Mitigations

- **Auth0 incompatibility:** Validate CIMD against the dedicated tenant early;
  retain DCR as the bounded fallback.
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
- **Fallback drift:** Include a post-deployment stdio/OpenAI Tunnel regression
  probe.

## Deployment Inputs

Implementation cannot enter production until these non-repository values are
available:

- Dedicated Auth0 tenant domain/issuer
- Auth0 API audience for `https://youtube.openvm067.space`
- Approved email allowlist
- Auth0 management credentials needed to configure the API, Action, and client
  registration method, stored through BWS rather than source files
- The selected loopback port, confirmed unused during preflight
