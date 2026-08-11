import { describe, expect, it } from 'vitest';
import { generateKeyPair, SignJWT } from 'jose';
import { createAuth0Verifier } from './auth0-verifier.js';
import { loadHttpConfig } from '../http/config.js';
import { MCP_ALLOWED_CLAIM } from './claims.js';

async function sign(
  payload: Record<string, unknown>,
  privateKey: CryptoKey,
  overrides: { issuer?: string; audience?: string; expiration?: string } = {}
) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setIssuer(overrides.issuer ?? 'https://example.auth0.com/')
    .setAudience(overrides.audience ?? 'https://youtube.openvm067.space')
    .setSubject('user-1')
    .setExpirationTime(overrides.expiration ?? '2h')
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

    const good = await sign({ [MCP_ALLOWED_CLAIM]: true, scope: 'transcript:read video:analyze' }, privateKey);

    const auth = await verifier.verifyAccessToken(good);
    expect(auth.clientId).toBe('user-1');
    expect(auth.scopes).toEqual(expect.arrayContaining(['transcript:read', 'video:analyze']));

    const other = await generateKeyPair('RS256');
    const wrongKey = await sign({ [MCP_ALLOWED_CLAIM]: true, scope: 'transcript:read' }, other.privateKey);
    await expect(verifier.verifyAccessToken(wrongKey)).rejects.toThrow();

    const noAllow = await sign({ scope: 'transcript:read' }, privateKey);
    await expect(verifier.verifyAccessToken(noAllow)).rejects.toThrow(/mcp_allowed/);
  });

  it('rejects wrong issuer, audience, expiry, and malformed scope claims', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const config = loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/', NODE_ENV: 'test', REMOTE_MCP_ALLOW_NONPROD: '1',
    });
    const verifier = createAuth0Verifier({ config, localKey: publicKey });
    const payload = { [MCP_ALLOWED_CLAIM]: true, scope: 'transcript:read' };

    await expect(verifier.verifyAccessToken(await sign(payload, privateKey, { issuer: 'https://other.auth0.com/' }))).rejects.toThrow();
    await expect(verifier.verifyAccessToken(await sign(payload, privateKey, { audience: 'https://wrong.example' }))).rejects.toThrow();
    await expect(verifier.verifyAccessToken(await sign(payload, privateKey, { expiration: '0s' }))).rejects.toThrow();
    const malformedScope = await sign({ [MCP_ALLOWED_CLAIM]: true, scope: { unexpected: true } }, privateKey);
    await expect(verifier.verifyAccessToken(malformedScope)).rejects.toThrow(/scope/);
  });
});
