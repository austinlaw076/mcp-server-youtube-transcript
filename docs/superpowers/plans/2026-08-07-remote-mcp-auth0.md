# Remote MCP and Auth0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a loopback-only Streamable HTTP MCP endpoint protected by Auth0 OAuth 2.1 while preserving the stdio fallback.

**Architecture:** A side-effect-free MCP server factory is attached independently to stdio and Streamable HTTP transports. The HTTP surface validates Auth0 JWTs as an OAuth resource server, publishes RFC 9728 metadata, enforces per-tool scopes, and isolates long-running tool work from health and authorization endpoints.

**Tech Stack:** MCP TypeScript SDK v1.29.0, Express MCP adapter, `jose`, Zod, Vitest, Auth0 OAuth 2.1 Authorization Code + PKCE S256.

## Global Constraints

- Public resource identifier and audience: `https://youtube.openvm067.space`.
- MCP endpoint: `https://youtube.openvm067.space/mcp`.
- Protected-resource metadata: `https://youtube.openvm067.space/.well-known/oauth-protected-resource`.
- Required claims: exact issuer, exact audience, valid signature/time, scopes, and namespaced `mcp_allowed=true`.
- Scopes: `transcript:read` and `video:analyze`.
- Bind only to `127.0.0.1`; never expose the origin port publicly.
- Keep stdio and HTTP processes independent.
- Never log bearer tokens, Auth0 secrets, BWS values, or raw process environments.
- Preserve `source=auto|youtube_subtitles|whisper|groq_whisper`: `auto` may enter the Groq
  then local Whisper path only on explicit `SubtitleUnavailableError`, never on
  429, authentication, timeout, parse, or other backend failures. Actual source
  output is exactly `youtube_subtitles`, `groq_whisper`, or `whisper`; the
  `whisper` input never calls Groq. Legacy `groq_whisper` calls Groq directly
  and may call local Whisper only on a typed Groq-unavailable result, never on
  Groq 429, authentication, timeout, or parse failure.

---

### Task 1: Pin current MCP HTTP/auth dependencies

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Test: `src/dependency-contract.test.ts`

**Interfaces:**
- Produces: SDK v1.29.0 Streamable HTTP and OAuth verifier APIs, Express adapter, and `jose` JWT verification

- [ ] **Step 1: Write a dependency contract test**

Import `StreamableHTTPServerTransport` or the v1.29 Node transport equivalent, MCP bearer-auth types, and `createRemoteJWKSet`/`jwtVerify` from `jose`. The test succeeds only when every required symbol resolves.

- [ ] **Step 2: Run the test and verify dependency failure**

Run the focused test; expect missing package/export failures on the upstream dependency set.

- [ ] **Step 3: Install exact compatible versions**

Pin `@modelcontextprotocol/sdk` to `1.29.0`; add the matching official Express adapter package if required by the SDK export layout; add `jose` and `zod`. Avoid a second web framework.

- [ ] **Step 4: Run all existing tests, typecheck, and build**

Resolve only compatibility changes required by the pinned APIs.

- [ ] **Step 5: Commit**

Commit as `build: pin remote mcp and oauth dependencies`.

### Task 2: Add strict runtime configuration

**Files:**
- Create: `src/http/config.ts`
- Test: `src/http/config.test.ts`

**Interfaces:**
- Produces: `loadHttpConfig(env): HttpConfig`
- `HttpConfig`: host, port, publicOrigin, auth0Issuer, auth0Audience, allowedClaim, requestBytes, transcriptConcurrency, analysisConcurrency

- [ ] **Step 1: Write failing configuration tests**

Assert defaults `host=127.0.0.1`, bounded numeric values, HTTPS public origin, issuer trailing-slash normalization, exact audience, and startup failure when issuer is absent.

- [ ] **Step 2: Run focused tests**

Expect missing `loadHttpConfig`.

- [ ] **Step 3: Implement schema-validated configuration**

Use Zod to reject wildcard bind addresses, malformed URLs, non-positive limits, and public origins other than `https://youtube.openvm067.space` in production mode.

- [ ] **Step 4: Run tests and commit**

Commit as `feat: validate remote mcp runtime configuration`.

### Task 3: Implement the Auth0 JWT verifier

**Files:**
- Create: `src/auth/auth0-verifier.ts`
- Create: `src/auth/claims.ts`
- Test: `src/auth/auth0-verifier.test.ts`

**Interfaces:**
- Produces: `createAuth0Verifier(config): OAuthTokenVerifier`
- Returns MCP `AuthInfo` with token, clientId/sub, scopes, and `expiresAt`

- [ ] **Step 1: Write cryptographic verifier tests**

Generate an ephemeral RSA keypair in tests. Assert valid RS256 token success and rejection for wrong key, issuer, audience, expiry, missing `mcp_allowed`, and malformed scopes.

- [ ] **Step 2: Run focused tests and verify failure**

Expect missing verifier.

- [ ] **Step 3: Implement remote-JWKS verification**

Use `createRemoteJWKSet(new URL(issuer + '.well-known/jwks.json'))` and `jwtVerify` with `issuer`, `audience`, and `algorithms:['RS256']`. Require namespaced claim `https://youtube.openvm067.space/mcp_allowed === true` and populate `expiresAt`.

- [ ] **Step 4: Run tests and commit**

Commit as `feat: verify auth0 access tokens for mcp`.

### Task 4: Publish OAuth metadata and standards-compliant challenges

**Files:**
- Create: `src/auth/protected-resource.ts`
- Create: `src/http/app.ts`
- Test: `src/auth/protected-resource.test.ts`
- Test: `src/http/auth-challenge.test.ts`

**Interfaces:**
- Produces: anonymous GET metadata route and authenticated `/mcp` gate
- Consumes: Auth0 issuer, audience, verifier, required scopes

- [ ] **Step 1: Write metadata and challenge tests**

Assert metadata resource equals `https://youtube.openvm067.space`, authorization server equals the configured Auth0 issuer, scopes list is exact, and unauthenticated `/mcp` returns 401 with `resource_metadata` in `WWW-Authenticate`.

- [ ] **Step 2: Run tests and confirm missing routes**

- [ ] **Step 3: Implement metadata and bearer gate**

Use the SDK bearer-auth middleware/verifier contract. Keep metadata, `/healthz`, and `/readyz` outside the bearer gate; protect every `/mcp` method.

- [ ] **Step 4: Add host and origin validation**

Allow the configured public host and loopback probe host only. Reject mismatched Host/Origin before MCP dispatch.

- [ ] **Step 5: Preserve source-selection error semantics through HTTP**

Add HTTP contract tests using injected subtitle/Groq/local fakes. Assert only
`SubtitleUnavailableError` begins the audio fallback chain, 429/authentication/
timeout/parse errors never fall back, `source=whisper` never invokes Groq, and
`source=groq_whisper` calls direct Groq then local only on typed
Groq-unavailable. Contract-test all four input modes (`auto`,
`youtube_subtitles`, `whisper`, `groq_whisper`) and assert returned metadata
reports `youtube_subtitles`, `groq_whisper`, or `whisper`.

- [ ] **Step 6: Run tests and commit**

Commit as `feat: expose oauth protected resource metadata`.

### Task 5: Add Streamable HTTP transport and independent lifecycle

**Files:**
- Create: `src/http.ts`
- Create: `src/http/transport.ts`
- Modify: `package.json`
- Test: `src/http/transport.test.ts`

**Interfaces:**
- Produces: `createHttpMcpApp(config, deps)` and executable `npm run start:http`
- Consumes: `createTranscriptServer`, verified `AuthInfo`

- [ ] **Step 1: Write initialization and isolation tests**

Assert MCP initialize/list-tools works over HTTP with a valid token, no state leaks across identities, invalid methods fail, and importing the module does not start a listener.

- [ ] **Step 2: Run tests and confirm missing transport**

- [ ] **Step 3: Implement stateless Streamable HTTP first**

Create a fresh MCP server/transport per authenticated request or use the SDK's documented stateless mode (`sessionIdGenerator: undefined`) where compatible. Pass verified auth info into request context.

- [ ] **Step 4: Add process lifecycle and loopback listener**

Start only from `src/http.ts`; handle SIGTERM/SIGINT; fail startup if bind host is not loopback.

- [ ] **Step 5: Run HTTP tests, stdio regression, typecheck, and build**

- [ ] **Step 6: Commit**

Commit as `feat: add loopback streamable http mcp transport`.

### Task 6: Enforce per-tool authorization scopes

**Files:**
- Modify: `src/tools/contracts.ts`
- Modify: `src/tools/handlers.ts`
- Create: `src/auth/authorize-tool.ts`
- Test: `src/auth/authorize-tool.test.ts`

**Interfaces:**
- Produces: `authorizeTool(toolName, authInfo): void`
- Scope map: transcript/info to `transcript:read`; analysis to `video:analyze`

- [ ] **Step 1: Write the complete scope matrix test**

Assert each tool succeeds with its exact scope, fails without it, and combined scopes work. Unknown tools remain MCP method errors rather than authorization probes.

- [ ] **Step 2: Implement authorization before handler execution**

Add per-tool OAuth security metadata and enforce the same map server-side. Return insufficient-scope metadata without exposing claims.

- [ ] **Step 3: Run full tests and commit**

Commit as `feat: enforce oauth scopes per youtube tool`.

### Task 7: Add quota and responsiveness controls

**Files:**
- Create: `src/http/rate-limit.ts`
- Create: `src/runtime/concurrency.ts`
- Modify: `src/http/app.ts`
- Modify: `src/tools/handlers.ts`
- Test: `src/http/rate-limit.test.ts`
- Test: `src/runtime/concurrency.test.ts`

**Interfaces:**
- Produces: bounded per-subject rate limiter and separate transcript/analysis semaphores

- [ ] **Step 1: Write deterministic limiter and semaphore tests**

Use a fake clock. Assert limits are keyed by verified `sub`, discovery/health are exempt, analysis saturation does not block transcript discovery, and rejected work includes a bounded retry hint.

- [ ] **Step 2: Implement in-memory bounded controls**

Evict stale identity buckets, cap map size, and never queue unlimited jobs. Default analysis concurrency to one and local Whisper concurrency to one.

- [ ] **Step 3: Add body-size and HTTP timeout tests**

Reject oversized JSON before parsing and ensure idle/headers timeouts are finite while valid long tool execution is not killed by a short request timeout.

- [ ] **Step 4: Run full verification and commit**

Commit as `feat: protect remote mcp quota and responsiveness`.

### Task 8: Security regression and local OAuth E2E

**Files:**
- Create: `src/http/e2e.test.ts`
- Create: `docs/remote-mcp.md`
- Modify: `README.md`

**Interfaces:**
- Produces: deployable loopback HTTP service ready for Auth0/Cloudflare plan

- [ ] **Step 1: Add an end-to-end local test server**

Use an ephemeral issuer/JWKS server and signed tokens to exercise discovery,
initialize, list-tools, scope denial, one metadata call, log redaction, timeout,
cancellation, and bounded transcript/analysis concurrency without starving
metadata or authorization routes.

- [ ] **Step 2: Run tests, typecheck, build, and npm audit**

Record actionable audit findings; do not apply unrelated major upgrades.

- [ ] **Step 3: Run a stdio MCP regression probe**

Prove list-tools and one fixture-backed tool call still work over stdio after HTTP additions.

- [ ] **Step 4: Document exact environment variables and probes**

Document issuer/audience/claim names, loopback-only bind, endpoints, and sanitized troubleshooting commands.

- [ ] **Step 5: Commit**

Commit as `test: prove authenticated remote mcp flow locally`.
