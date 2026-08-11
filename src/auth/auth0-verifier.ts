import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
   
} from 'jose';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { HttpConfig } from '../http/config.js';
import { MCP_ALLOWED_CLAIM, parseScopeClaim } from './claims.js';

export type Auth0VerifierOptions = {
  config: HttpConfig;
  /** Test-only local key set bypassing remote JWKS. */
  localKey?: Parameters<typeof jwtVerify>[1];
  jwksUrl?: string;
};

function toAuthInfo(token: string, payload: JWTPayload, allowedClaim: string): AuthInfo {
  if (payload[allowedClaim] !== true && payload[MCP_ALLOWED_CLAIM] !== true) {
    throw new Error('missing mcp_allowed claim');
  }
  const scopes = parseScopeClaim(payload.scope ?? payload.permissions);
  const clientId = typeof payload.sub === 'string' ? payload.sub : String(payload.sub ?? '');
  if (!clientId) throw new Error('missing sub');
  return {
    token,
    clientId,
    scopes,
    expiresAt: typeof payload.exp === 'number' ? payload.exp : undefined,
    extra: {
      sub: payload.sub,
      azp: payload.azp,
    },
  };
}

export function createAuth0Verifier(options: Auth0VerifierOptions): OAuthTokenVerifier {
  const { config } = options;
  const jwks =
    options.localKey
      ? null
      : createRemoteJWKSet(
          new URL(options.jwksUrl ?? `${config.auth0Issuer}.well-known/jwks.json`)
        );

  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const result = await jwtVerify(
        token,
        options.localKey ?? jwks!,
        {
          issuer: [config.auth0Issuer, config.auth0Issuer.replace(/\/$/, '')],
          audience: config.auth0Audience,
          algorithms: ['RS256'],
        }
      );
      // jose accepts issuer with or without trailing slash depending on token; normalize compare
      const tokenIss = String(result.payload.iss ?? '').replace(/\/$/, '');
      const expectedIss = config.auth0Issuer.replace(/\/$/, '');
      if (tokenIss !== expectedIss) {
        throw new Error('issuer mismatch');
      }
      return toAuthInfo(token, result.payload, config.allowedClaim);
    },
  };
}
