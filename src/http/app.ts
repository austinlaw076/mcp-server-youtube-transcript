import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createTranscriptServer } from '../server.js';
import type { ToolDependencies } from '../tools/handlers.js';
import type { HttpConfig } from './config.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';
import { createRuntimeSemaphores } from '../runtime/concurrency.js';

export type HttpAppDeps = {
  config: HttpConfig;
  toolDeps?: ToolDependencies;
  transcriptionRuntime?: {
    toolDeps: Pick<ToolDependencies, 'jobStore' | 'transcriptionWorker'>;
  };
  ready?: () => boolean | Promise<boolean>;
  serverFactory?: typeof createTranscriptServer;
};

function validateHostOrigin(req: Request, config: HttpConfig): string | null {
  const host = String(req.headers.host ?? '');
  const allowedHosts = new Set([
    '127.0.0.1',
    `127.0.0.1:${config.port}`,
    new URL(config.publicOrigin).host,
  ]);
  if (host && !allowedHosts.has(host) && !/^127\.0\.0\.1(?::\d{1,5})?$/.test(host)) {
    return 'invalid host';
  }
  const origin = req.headers.origin;
  if (
    origin &&
    origin !== config.publicOrigin
  ) {
    return 'invalid origin';
  }
  return null;
}

function hasValidProxyBearer(req: Request, expectedToken: string): boolean {
  const authorization = req.header('authorization');
  const match = authorization?.match(/^Bearer (.+)$/i);
  if (!match) return false;

  const expected = Buffer.from(expectedToken);
  const provided = Buffer.from(match[1]);
  const sameLength = provided.length === expected.length;
  return timingSafeEqual(expected, sameLength ? provided : expected) && sameLength;
}

export function createHttpMcpApp(deps: HttpAppDeps): Express {
  const { config } = deps;
  const app = express();
  const limiter = new SlidingWindowRateLimiter(config.rateLimitPerMinute, 60_000);
  const semaphores = createRuntimeSemaphores(config.transcriptConcurrency, config.analysisConcurrency);
  const isReady = deps.ready ?? (() => true);
  const serverFactory = deps.serverFactory ?? createTranscriptServer;
  const sharedToolDeps = {
    ...deps.toolDeps,
    ...deps.transcriptionRuntime?.toolDeps,
    semaphores,
  };

  app.disable('x-powered-by');
  app.use(express.json({ limit: config.requestBytes }));

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ ok: true });
  });
  app.get('/readyz', async (_req, res) => {
    if (!(await isReady())) {
      res.status(503).json({ ok: false });
      return;
    }
    res.status(200).json({ ok: true });
  });

  app.use('/mcp', (req, res, next) => {
    const invalid = validateHostOrigin(req, config);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }
    next();
  });

  app.use('/mcp', (req, res, next) => {
    if (!hasValidProxyBearer(req, config.proxyBearerToken)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  });

  app.use('/mcp', (req, res, next) => {
    const limited = limiter.check('proxy');
    if (!limited.ok) {
      res.setHeader('Retry-After', String(limited.retryAfterSeconds));
      res.status(429).json({ error: 'rate_limited', retry_after: limited.retryAfterSeconds });
      return;
    }
    next();
  });

  const handleMcp = async (req: Request, res: Response) => {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = serverFactory({
      ...sharedToolDeps,
    });
    await server.connect(transport);
    try {
      await transport.handleRequest(req, res, req.body);
    } finally {
      await transport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  };

  const handleMcpRoute = (req: Request, res: Response, next: NextFunction) => {
    void handleMcp(req, res).catch(next);
  };
  app.post('/mcp', handleMcpRoute);
  app.get('/mcp', handleMcpRoute);
  app.delete('/mcp', handleMcpRoute);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = typeof err === 'object' && err !== null && 'status' in err ? (err as { status?: unknown }).status : undefined;
    if (status === 413) {
      res.status(413).json({ error: 'request_too_large' });
      return;
    }
    console.error('[remote-mcp] request rejected');
    if (!res.headersSent) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'unauthorized' });
    }
  });

  return app;
}
