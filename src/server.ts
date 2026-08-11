import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { TOOLS } from './tools/contracts.js';
import {
  handleToolCall,
  ToolCallContext,
  ToolDependencies,
} from './tools/handlers.js';

/**
 * Side-effect-free MCP server factory.
 * Does not attach process signal handlers or start any transport.
 */
export function createTranscriptServer(deps: ToolDependencies = {}): Server {
  const server = new Server(
    {
      name: 'mcp-servers-youtube-transcript',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.onerror = () => {
    console.error('[MCP Error] request failed');
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const context: ToolCallContext = {};
    return handleToolCall(
      request.params.name,
      (request.params.arguments ?? {}) as Record<string, unknown>,
      context,
      deps
    );
  });

  return server;
}

export { handleToolCall, TOOLS };
export type { ToolCallContext, ToolDependencies };
