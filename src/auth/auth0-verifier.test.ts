import { describe, expect, it } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createAuth0Verifier } from './auth0-verifier.js';
import { loadHttpConfig } from '../http/config.js';
import { MCP_ALLOWED_CLAIM } from './claims.js';

async function sign(payload: Record<string, unknown>, privateKey: CryptoKey, overrides: Record<string, unknown> = {}) {
  return new SignJWT({ ...payload, ...overrides })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setIssuer('https://example.auth0.com/')
    .setAudience('https://youtube.openvm067.space')
    .setSubject('user-1')
    .setExpirationTime('2h')
    .sign(privateKey);
}

describe('createAuth0Verifier', () => {
  it('accepts valid RS256 tokens and rejects bad claims', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const config = loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/',
      NODE_ENV: 'test',
      REMOTE_MCP_ALLOW_NONPROD: '1',
    });
    const verifier = createAuth0Verifier({ config, localKey: publicKey });

    const good = await new SignJWT({
      [MCP_ALLOWED_CLAIM]: true,
      scope: 'transcript:read video:analyze',
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer('https://example.auth0.com/')
      .setAudience('https://youtube.openvm067.space')
      .setSubject('user-1')
      .setExpirationTime('2h')
      .sign(privateKey);

    const auth = await verifier.verifyAccessToken(good);
    expect(auth.clientId).toBe('user-1');
    expect(auth.scopes).toEqual(expect.arrayContaining(['transcript:read', 'video:analyze']));

    const other = await generateKeyPair('RS256');
    const wrongKey = await new SignJWT({ [MCP_ALLOWED_CLAIM]: true, scope: 'transcript:read' })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer('https://example.auth0.com/')
      .setAudience('https://youtube.openvm067.space')
      .setSubject('user-1')
      .setExpirationTime('2h')
      .sign(other.privateKey);
    await expect(verifier.verifyAccessToken(wrongKey)).rejects.toThrow();

    const noAllow = await new SignJWT({ scope: 'transcript:read' })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer('https://example.auth0.com/')
      .setAudience('https://youtube.openvm067.space')
      .setSubject('user-1')
      .setExpirationTime('2h')
      .sign(privateKey);
    await expect(verifier.verifyAccessToken(noAllow)).rejects.toThrow(/mcp_allowed/);

    void exportJWK;
    void sign;
  });
});
