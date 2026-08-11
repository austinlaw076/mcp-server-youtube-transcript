#!/usr/bin/env node
import { loadHttpConfig } from './http/config.js';
import { createAuth0Verifier } from './auth/auth0-verifier.js';
import { createHttpMcpApp } from './http/app.js';
import { checkRuntimePrerequisites } from './http/readiness.js';
import { listenLoopback } from './http/transport.js';

async function main(): Promise<void> {
  const config = loadHttpConfig();
  const verifier = createAuth0Verifier({ config });
  const app = createHttpMcpApp({
    config,
    verifier,
    ready: () => checkRuntimePrerequisites(config),
  });
  const server = await listenLoopback(app, config);
  console.error(
    `YouTube Remote MCP listening on http://${config.host}:${config.port}/mcp (public ${config.publicOrigin}/mcp)`
  );

  const shutdown = async (signal: string) => {
    console.error(`Received ${signal}, shutting down Remote MCP`);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// Only start when executed directly
const isDirect = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isDirect || process.env.REMOTE_MCP_FORCE_START === '1') {
  main().catch((error) => {
    console.error('Remote MCP failed to start:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

export { main as startRemoteMcp };
