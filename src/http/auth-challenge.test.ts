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

  it('enforces rate limits, request size, readiness, and tool scopes over HTTP', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const config = loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/', NODE_ENV: 'test', REMOTE_MCP_ALLOW_NONPROD: '1',
      REMOTE_MCP_PORT: '18743', REMOTE_MCP_RATE_LIMIT_PER_MINUTE: '1', REMOTE_MCP_REQUEST_BYTES: '512',
    });
    const app = createHttpMcpApp({
      config,
      verifier: createAuth0Verifier({ config, localKey: publicKey }),
      ready: async () => false,
    });
    const bearer = await token(privateKey, 'transcript:read');
    const initialize = {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0.0.1' } },
    };

    expect((await request(app).get('/readyz')).status).toBe(503);
    const first = await request(app).post('/mcp').set('Authorization', `Bearer ${bearer}`).set('Accept', 'application/json, text/event-stream').send(initialize);
    expect([200, 202]).toContain(first.status);
    const limited = await request(app).post('/mcp').set('Authorization', `Bearer ${bearer}`).set('Accept', 'application/json, text/event-stream').send(initialize);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('rate_limited');
    expect(limited.headers['retry-after']).toBeDefined();

    const oversized = await request(app).post('/mcp').set('Content-Type', 'application/json').send({ payload: 'x'.repeat(2048) });
    expect(oversized.status).toBe(413);
    expect(oversized.body).toEqual({ error: 'request_too_large' });

    const scopeApp = createHttpMcpApp({
      config: { ...config, rateLimitPerMinute: 30 },
      verifier: createAuth0Verifier({ config, localKey: publicKey }),
    });
    const denied = await request(scopeApp)
      .post('/mcp')
      .set('Authorization', `Bearer ${bearer}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'analyze_video', arguments: { url: 'https://cdn.example.com/a.mp4' } } });
    expect(denied.status).toBe(200);
    expect(denied.text).toContain('Missing required scope: video:analyze');
  });

  it('passes async MCP handler failures to the redacting Express middleware', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const config = loadHttpConfig({
      AUTH0_ISSUER: 'https://example.auth0.com/', NODE_ENV: 'test', REMOTE_MCP_ALLOW_NONPROD: '1',
      REMOTE_MCP_PORT: '18744',
    });
    const app = createHttpMcpApp({
      config,
      verifier: createAuth0Verifier({ config, localKey: publicKey }),
      serverFactory: (() => ({
        connect: async () => { throw new Error('/tmp/provider-internal'); },
        close: async () => undefined,
      })) as unknown as typeof import('../server.js').createTranscriptServer,
    });
    const bearer = await token(privateKey, 'transcript:read');
    const response = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${bearer}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0.0.1' } },
      });
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'unauthorized' });
    expect(response.text).not.toContain('/tmp/provider-internal');
  });
});
