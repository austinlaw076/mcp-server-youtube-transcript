import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHttpMcpApp } from './app.js';
import { loadHttpConfig } from './config.js';

const config = loadHttpConfig({
  MCP_PROXY_BEARER_TOKEN: 'test-proxy-token',
  NODE_ENV: 'test',
  REMOTE_MCP_ALLOW_NONPROD: '1',
  REMOTE_MCP_PORT: '18741',
});

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '0.0.1' },
  },
};

describe('HTTP MCP proxy bearer authentication', () => {
  it('rejects absent and invalid bearer tokens without exposing the configured token', async () => {
    const app = createHttpMcpApp({ config });

    for (const authorization of [undefined, 'Bearer wrong-token']) {
      let response = request(app).post('/mcp').send(initialize);
      if (authorization) response = response.set('Authorization', authorization);
      const result = await response;
      expect(result.status).toBe(401);
      expect(result.body).toEqual({ error: 'unauthorized' });
      expect(result.text).not.toContain(config.proxyBearerToken);
    }
  });

  it('accepts the dedicated proxy bearer and exposes no OAuth metadata endpoint', async () => {
    const app = createHttpMcpApp({ config });
    const result = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${config.proxyBearerToken}`)
      .set('Accept', 'application/json, text/event-stream')
      .send(initialize);

    expect([200, 202]).toContain(result.status);
    expect((await request(app).get('/.well-known/oauth-protected-resource')).status).toBe(404);
  });
});
