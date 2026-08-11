import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { generateKeyPair, SignJWT } from 'jose';
import { createHttpMcpApp } from './app.js';
import { loadHttpConfig } from './config.js';
import { createAuth0Verifier } from '../auth/auth0-verifier.js';
import { MCP_ALLOWED_CLAIM } from '../auth/claims.js';

async function token(privateKey: CryptoKey, scopes: string, extra: Record<string, unknown> = {}) {
  return new SignJWT({
    [MCP_ALLOWED_CLAIM]: true,
    scope: scopes,
    ...extra,
  })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer('https://example.auth0.com/')
    .setAudience('https://youtube.openvm067.space')
    .setSubject('user-1')
    .setExpirationTime('2h')
    .sign(privateKey);
}

describe('http mcp auth surface', () => {
  it('publishes metadata and challenges unauthenticated /mcp', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    void privateKey;
    const config = loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/',
      NODE_ENV: 'test',
      REMOTE_MCP_ALLOW_NONPROD: '1',
      REMOTE_MCP_PORT: '18741',
    });
    const app = createHttpMcpApp({
      config,
      verifier: createAuth0Verifier({ config, localKey: publicKey }),
    });

    const meta = await request(app).get('/.well-known/oauth-protected-resource');
    expect(meta.status).toBe(200);
    expect(meta.body.resource).toBe('https://youtube.openvm067.space');
    expect(meta.body.scopes_supported).toEqual(['transcript:read', 'video:analyze']);

    const unauth = await request(app).post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(unauth.status).toBe(401);
    expect(String(unauth.headers['www-authenticate'] || '')).toContain('resource_metadata');
  });

  it('initializes over HTTP with a valid token', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const config = loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/',
      NODE_ENV: 'test',
      REMOTE_MCP_ALLOW_NONPROD: '1',
      REMOTE_MCP_PORT: '18742',
    });
    const app = createHttpMcpApp({
      config,
      verifier: createAuth0Verifier({ config, localKey: publicKey }),
    });
    const bearer = await token(privateKey, 'transcript:read video:analyze');
    const res = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${bearer}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.1' },
        },
      });
    expect([200, 202]).toContain(res.status);
  });
});
