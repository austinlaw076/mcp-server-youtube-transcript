import { createReadStream } from 'node:fs';
import Groq from 'groq-sdk';
import {
  AudioTranscriptResult,
  GroqUnavailableError,
  type TimestampedSegment,
} from './types.js';

const DEFAULT_MODEL = process.env.GROQ_WHISPER_MODEL ?? 'whisper-large-v3-turbo';
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

export type GroqTranscribeDeps = {
  getApiKey?: () => Promise<string>;
  createClient?: (apiKey: string) => Groq;
  model?: string;
  timeoutMs?: number;
};

function parseSegments(value: unknown): TimestampedSegment[] {
  if (!Array.isArray(value)) return [];
  const segments = value.map((segment) => {
    if (typeof segment !== 'object' || segment === null) return undefined;
    const { start, end, text } = segment as Record<string, unknown>;
    if (
      typeof start !== 'number' || !Number.isFinite(start) ||
      typeof end !== 'number' || !Number.isFinite(end) || end <= start ||
      typeof text !== 'string' || !text.trim()
    ) return undefined;
    return { start, end, text };
  });
  return segments.every((segment) => segment !== undefined) ? segments : [];
}

function classifyGroqError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  const status =
    typeof error === 'object' && error && 'status' in error
      ? Number((error as { status?: number }).status)
      : undefined;
  const lower = message.toLowerCase();

  if (status === 429 || lower.includes('rate limit') || lower.includes('429')) {
    throw Object.assign(new Error(`Groq rate limited: ${message}`), {
      code: 'groq_rate_limited',
      status: 429,
    });
  }
  if (
    status === 401 ||
    status === 403 ||
    lower.includes('unauthorized') ||
    lower.includes('authentication') ||
    lower.includes('invalid api key')
  ) {
    throw Object.assign(new Error(`Groq authentication failed: ${message}`), {
      code: 'groq_auth',
      status: status ?? 401,
    });
  }
  if (lower.includes('timeout') || lower.includes('timed out') || (error as { name?: string })?.name === 'APIConnectionTimeoutError') {
    throw Object.assign(new Error(`Groq timeout: ${message}`), {
      code: 'groq_timeout',
    });
  }
  if (lower.includes('parse') || lower.includes('json') || lower.includes('empty transcript')) {
    throw Object.assign(new Error(`Groq parse/result error: ${message}`), {
      code: 'groq_parse',
    });
  }

  // Infrastructure / missing key / network class failures may be typed unavailable.
  if (
    lower.includes('not configured') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('network') ||
    lower.includes('unavailable')
  ) {
    throw new GroqUnavailableError(message);
  }

  // Default: treat unknown failures as non-fallback parse/backend errors.
  throw Object.assign(new Error(`Groq backend error: ${message}`), {
    code: 'groq_backend',
  });
}

export async function defaultGetGroqApiKey(): Promise<string> {
  if (process.env.GROQ_API_KEY) return process.env.GROQ_API_KEY;
  const secretId = process.env.GROQ_BWS_SECRET_ID;
  if (!secretId) {
    throw new GroqUnavailableError('Groq BWS secret is not configured');
  }
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const { stdout } = await execFileAsync(
    process.env.BWS_BIN ?? 'bws',
    ['secret', 'get', secretId, '--output', 'json'],
    { timeout: 15_000, maxBuffer: 64 * 1024 }
  );
  const secret = JSON.parse(stdout) as { value?: unknown };
  if (typeof secret.value !== 'string' || !secret.value) {
    throw new GroqUnavailableError('BWS did not return a Groq API key');
  }
  return secret.value;
}

export async function transcribeWithGroq(
  audioFile: string,
  language: string | undefined,
  deps: GroqTranscribeDeps = {}
): Promise<AudioTranscriptResult> {
  try {
    const apiKey = await (deps.getApiKey ?? defaultGetGroqApiKey)();
    const model = deps.model ?? DEFAULT_MODEL;
    const client =
      deps.createClient?.(apiKey) ??
      new Groq({ apiKey, timeout: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS });
    const transcription = await client.audio.transcriptions.create({
      file: createReadStream(audioFile),
      model,
      response_format: 'verbose_json',
      timestamp_granularities: ['segment'],
      ...(language ? { language } : {}),
    }) as { text?: unknown; segments?: unknown };
    if (typeof transcription.text !== 'string' || !transcription.text.trim()) {
      throw Object.assign(new Error('Groq returned an empty transcript'), {
        code: 'groq_parse',
      });
    }
    return {
      text: transcription.text,
      language: language ?? 'unknown',
      language_probability: null,
      model,
      engine: 'groq-whisper',
      source: 'groq_whisper',
      segments: parseSegments(transcription.segments),
    };
  } catch (error) {
    if (error instanceof GroqUnavailableError) throw error;
    if (typeof error === 'object' && error && 'code' in error) throw error;
    classifyGroqError(error);
  }
}
