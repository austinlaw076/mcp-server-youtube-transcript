import { describe, expect, it } from 'vitest';

describe('remote mcp dependency contract', () => {
  it('resolves Streamable HTTP transport without JWT verifier dependencies', async () => {
    const streamable = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');

    expect(streamable.StreamableHTTPServerTransport).toBeTypeOf('function');
  });
});
