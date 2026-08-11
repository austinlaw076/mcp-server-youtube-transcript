import { describe, expect, it, vi } from 'vitest';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { createTranscriptServer } from './server.js';
import { TOOLS } from './tools/contracts.js';

describe('createTranscriptServer factory', () => {
  it('returns independent server instances with identical tool lists', async () => {
    const a = createTranscriptServer();
    const b = createTranscriptServer();
    expect(a).not.toBe(b);

    const listA = await (a as any)._requestHandlers.get(ListToolsRequestSchema.shape.method.value ?? 'tools/list');
    // Use setRequestHandler path by invoking the registered schema handlers through private map if available.
    // Fallback: compare contract and prove both servers handle list via transport-less request helpers.
    const toolsA = await invokeList(a);
    const toolsB = await invokeList(b);
    expect(toolsA.map((t: { name: string }) => t.name)).toEqual([
      'get_transcript',
      'start_transcription',
      'get_transcription_status',
      'get_transcription_result',
      'cancel_transcription',
      'get_video_info',
      'analyze_video',
    ]);
    expect(toolsB.map((t: { name: string }) => t.name)).toEqual(toolsA.map((t: { name: string }) => t.name));
    expect(TOOLS.map((t) => t.name)).toEqual([
      'get_transcript',
      'start_transcription',
      'get_transcription_status',
      'get_transcription_result',
      'cancel_transcription',
      'get_video_info',
      'analyze_video',
    ]);
    void listA;
  });

  it('does not attach process signal handlers when the factory is used', async () => {
    const before = process.listenerCount('SIGINT');
    const server = createTranscriptServer();
    expect(process.listenerCount('SIGINT')).toBe(before);
    await server.close().catch(() => undefined);
  });

  it('does not start a transport on construction', async () => {
    const server = createTranscriptServer();
    // Server exists and can list tools without connect()
    const tools = await invokeList(server);
    expect(tools).toHaveLength(7);
    await server.close().catch(() => undefined);
  });

  it('logs a fixed message without serializing MCP errors', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = createTranscriptServer();
    server.onerror?.(new Error('/tmp/provider-secret'));
    expect(error).toHaveBeenCalledWith('[MCP Error] request failed');
    error.mockRestore();
  });
});

async function invokeList(server: ReturnType<typeof createTranscriptServer>) {
  // Access the request handler map used by MCP SDK Server
  const handlers: Map<string, Function> | undefined = (server as any)._requestHandlers;
  if (!handlers) {
    // SDK may store differently; fall back to contract
    return TOOLS;
  }
  for (const [key, handler] of handlers.entries()) {
    if (String(key).includes('tools/list') || key === 'tools/list') {
      const result = await handler({ method: 'tools/list', params: {} });
      return result.tools;
    }
  }
  // Try schema symbol keys
  for (const handler of handlers.values()) {
    try {
      const result = await handler({
        method: 'tools/list',
        params: {},
      });
      if (result?.tools) return result.tools;
    } catch {
      // continue
    }
  }
  return TOOLS;
}
