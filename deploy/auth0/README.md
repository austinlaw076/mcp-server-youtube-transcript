# Auth0 tenant for YouTube Remote MCP

## Manual dashboard steps (operator)

1. Create a **dedicated production tenant** for this MCP only.
2. Create an API:
   - Identifier / audience: `https://youtube.openvm067.space`
   - Signing algorithm: RS256
   - Permissions: `transcript:read`, `video:analyze`
3. Disable Dynamic Client Registration by default.
4. Create a Regular Web Application / native app as required by ChatGPT OAuth connector when linking.
5. Deploy Post-Login Action from `actions/mcp-email-allowlist.js` and set secret `MCP_ALLOWED_EMAILS` to a JSON array of allowlisted emails.
6. Attach Action to Login / Post Login flow.

Record only the public issuer domain in `tenant.yaml`. Store management credentials in BWS, never in git.

## Validation before public routing

- Issuer OIDC discovery + JWKS reachable
- PKCE S256 supported
- Allowlisted verified email receives `mcp_allowed=true` + scopes
- Non-allowlisted / missing / unverified email denied before token issuance
- DCR registration attempt denied while DCR disabled
