import http from 'node:http';
import type { Express } from 'express';
import { createHttpMcpApp, type HttpAppDeps } from './app.js';
import type { HttpConfig } from './config.js';

export function createHttpMcpServer(deps: HttpAppDeps): { app: Express; config: HttpConfig } {
  const app = createHttpMcpApp(deps);
  return { app, config: deps.config };
}

export async function listenLoopback(
  app: Express,
  config: HttpConfig
): Promise<http.Server> {
  if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
    throw new Error('Refusing to bind Remote MCP to a non-loopback host');
  }
  const server = http.createServer(app);
  server.requestTimeout = 0; // long tool runs allowed; headers timeout kept finite below
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 75_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve());
  });
  return server;
}
