import { z } from 'zod';

const DEFAULT_PUBLIC_ORIGIN = 'https://youtube.openvm067.space';
const DEFAULT_ALLOWED_CLAIM = 'https://youtube.openvm067.space/mcp_allowed';

const positiveInt = z.coerce.number().int().positive();

const schema = z.object({
  host: z.string().default('127.0.0.1'),
  port: positiveInt.default(8741),
  publicOrigin: z.string().url().default(DEFAULT_PUBLIC_ORIGIN),
  auth0Issuer: z.string().url(),
  auth0Audience: z.string().min(1).default(DEFAULT_PUBLIC_ORIGIN),
  allowedClaim: z.string().min(1).default(DEFAULT_ALLOWED_CLAIM),
  requestBytes: positiveInt.default(1_048_576),
  transcriptConcurrency: positiveInt.default(1),
  analysisConcurrency: positiveInt.default(1),
  rateLimitPerMinute: positiveInt.default(30),
  production: z.boolean().default(true),
});

export type HttpConfig = z.infer<typeof schema>;

function normalizeIssuer(issuer: string): string {
  return issuer.endsWith('/') ? issuer : `${issuer}/`;
}

export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  const production =
    (env.NODE_ENV ?? 'production') !== 'test' && env.REMOTE_MCP_ALLOW_NONPROD !== '1'
      ? true
      : env.NODE_ENV === 'production';

  const parsed = schema.safeParse({
    host: env.REMOTE_MCP_HOST ?? '127.0.0.1',
    port: env.REMOTE_MCP_PORT ?? 8741,
    publicOrigin: env.REMOTE_MCP_PUBLIC_ORIGIN ?? DEFAULT_PUBLIC_ORIGIN,
    auth0Issuer: env.AUTH0_ISSUER,
    auth0Audience: env.AUTH0_AUDIENCE ?? DEFAULT_PUBLIC_ORIGIN,
    allowedClaim: env.AUTH0_ALLOWED_CLAIM ?? DEFAULT_ALLOWED_CLAIM,
    requestBytes: env.REMOTE_MCP_REQUEST_BYTES ?? 1_048_576,
    transcriptConcurrency: env.REMOTE_MCP_TRANSCRIPT_CONCURRENCY ?? 1,
    analysisConcurrency: env.REMOTE_MCP_ANALYSIS_CONCURRENCY ?? 1,
    rateLimitPerMinute: env.REMOTE_MCP_RATE_LIMIT_PER_MINUTE ?? 30,
    production: env.NODE_ENV === 'production' || env.REMOTE_MCP_PRODUCTION === '1',
  });

  if (!parsed.success) {
    throw new Error(`Invalid Remote MCP configuration: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }

  const config = {
    ...parsed.data,
    auth0Issuer: normalizeIssuer(parsed.data.auth0Issuer),
  };

  if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
    throw new Error('Remote MCP must bind only to loopback (127.0.0.1)');
  }

  if (config.production && config.publicOrigin !== DEFAULT_PUBLIC_ORIGIN) {
    throw new Error(`publicOrigin must be ${DEFAULT_PUBLIC_ORIGIN} in production`);
  }

  if (!config.publicOrigin.startsWith('https://')) {
    throw new Error('publicOrigin must be an https URL');
  }

  void production;
  return config;
}
