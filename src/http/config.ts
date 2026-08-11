import { z } from 'zod';

const DEFAULT_PUBLIC_ORIGIN = 'https://youtube.openvm067.space';
const DEFAULT_STATE_DIR = '/home/austin/.local/state/yt-transcript-mcp';

const positiveInt = z.coerce.number().int().positive();

const schema = z.object({
  host: z.string().default('127.0.0.1'),
  port: positiveInt.default(8741),
  publicOrigin: z.string().url().default(DEFAULT_PUBLIC_ORIGIN),
  proxyBearerToken: z.string().min(1),
  requestBytes: positiveInt.default(1_048_576),
  transcriptConcurrency: positiveInt.default(1),
  analysisConcurrency: positiveInt.default(1),
  rateLimitPerMinute: positiveInt.default(30),
  whisperPython: z.string().min(1).default('python3'),
  stateDir: z.string().min(1).default(DEFAULT_STATE_DIR),
  groqBwsSecretId: z.string().min(1).optional(),
  deepinfraBwsSecretId: z.string().min(1).optional(),
  production: z.boolean().default(true),
});

export type HttpConfig = z.infer<typeof schema>;

export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  const allowTestNonprod = env.NODE_ENV === 'test' && env.REMOTE_MCP_ALLOW_NONPROD === '1';

  const parsed = schema.safeParse({
    host: env.REMOTE_MCP_HOST ?? '127.0.0.1',
    port: env.REMOTE_MCP_PORT ?? 8741,
    publicOrigin: env.REMOTE_MCP_PUBLIC_ORIGIN ?? DEFAULT_PUBLIC_ORIGIN,
    proxyBearerToken: env.MCP_PROXY_BEARER_TOKEN,
    requestBytes: env.REMOTE_MCP_REQUEST_BYTES ?? 1_048_576,
    transcriptConcurrency: env.REMOTE_MCP_TRANSCRIPT_CONCURRENCY ?? 1,
    analysisConcurrency: env.REMOTE_MCP_ANALYSIS_CONCURRENCY ?? 1,
    rateLimitPerMinute: env.REMOTE_MCP_RATE_LIMIT_PER_MINUTE ?? 30,
    whisperPython: env.WHISPER_PYTHON ?? 'python3',
    stateDir: env.REMOTE_MCP_STATE_DIR ?? DEFAULT_STATE_DIR,
    groqBwsSecretId: env.GROQ_BWS_SECRET_ID,
    deepinfraBwsSecretId: env.DEEPINFRA_BWS_SECRET_ID,
    production: !allowTestNonprod,
  });

  if (!parsed.success) {
    throw new Error(`Invalid Remote MCP configuration: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }

  const config = parsed.data;

  if (config.host !== '127.0.0.1') {
    throw new Error('Remote MCP must bind only to loopback (127.0.0.1)');
  }

  if (!allowTestNonprod && config.publicOrigin !== DEFAULT_PUBLIC_ORIGIN) {
    throw new Error(`publicOrigin must be ${DEFAULT_PUBLIC_ORIGIN} in production`);
  }

  if (!config.publicOrigin.startsWith('https://')) {
    throw new Error('publicOrigin must be an https URL');
  }

  return config;
}
