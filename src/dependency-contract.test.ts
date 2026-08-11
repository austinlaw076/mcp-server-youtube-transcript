import { describe, expect, it } from 'vitest';

describe('remote mcp dependency contract', () => {
  it('resolves Streamable HTTP transport, bearer auth middleware, and jose jwt helpers', async () => {
    const streamable = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
    const bearer = await import('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
    const jose = await import('jose');

    expect(streamable.StreamableHTTPServerTransport).toBeTypeOf('function');
    expect(bearer.requireBearerAuth).toBeTypeOf('function');
    expect(jose.createRemoteJWKSet).toBeTypeOf('function');
    expect(jose.jwtVerify).toBeTypeOf('function');
    expect(jose.exportJWK).toBeTypeOf('function');
  });
});
