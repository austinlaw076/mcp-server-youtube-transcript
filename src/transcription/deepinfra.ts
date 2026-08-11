import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import {
  type AudioTranscriptResult,
  ProviderTerminalError,
  ProviderUnavailableError,
  type TimestampedSegment,
} from './types.js';

const DEEPINFRA_TRANSCRIPT_ENDPOINT = 'https://api.deepinfra.com/v1/audio/transcriptions';
const DEEPINFRA_WHISPER_MODEL = 'openai/whisper-large-v3';
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const TRUSTED_BWS_COMMAND = '/home/austin/.hermes/bin/bws';
const BWS_OPTIONS = { timeout: 15_000, maxBuffer: 64 * 1024 };

type RunBws = (
  command: string,
  args: string[],
  options: typeof BWS_OPTIONS
) => Promise<{ stdout: string }>;

export type DeepInfraTranscribeDeps = {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof globalThis.fetch;
  openAudioFile?: (audioFile: string) => Promise<Blob>;
  runBws?: RunBws;
  timeoutMs?: number;
};

async function defaultRunBws(
  command: string,
  args: string[],
  options: typeof BWS_OPTIONS
): Promise<{ stdout: string }> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  return execFileAsync(command, args, options);
}

async function defaultReadBwsSecret(secretId: string, runBws: RunBws): Promise<string> {
  const { stdout } = await runBws(
    TRUSTED_BWS_COMMAND,
    ['secret', 'get', secretId, '--output', 'json'],
    BWS_OPTIONS
  );
  const secret = JSON.parse(stdout) as { value?: unknown };
  if (typeof secret.value !== 'string' || !secret.value) {
    throw new Error('BWS returned no API key');
  }
  return secret.value;
}

export async function defaultGetDeepInfraApiKey(
  deps: Pick<DeepInfraTranscribeDeps, 'env' | 'runBws'> = {}
): Promise<string> {
  const env = deps.env ?? process.env;
  if (env.DEEPINFRA_API_KEY) return env.DEEPINFRA_API_KEY;

  const secretId = env.DEEPINFRA_BWS_SECRET_ID;
  if (!secretId) {
    throw new ProviderUnavailableError('deepinfra', 'credentials are not configured');
  }

  try {
    const apiKey = await defaultReadBwsSecret(secretId, deps.runBws ?? defaultRunBws);
    if (!apiKey) throw new Error('BWS returned no API key');
    return apiKey;
  } catch {
    throw new ProviderUnavailableError('deepinfra', 'credentials are unavailable');
  }
}

function classifyHttpFailure(status: number): never {
  if (status === 429) {
    throw new ProviderUnavailableError('deepinfra', 'rate limited');
  }
  if (status >= 500) {
    throw new ProviderUnavailableError('deepinfra', 'service unavailable');
  }
  if (status === 401 || status === 403) {
    throw new ProviderTerminalError('deepinfra', 'authentication failed');
  }
  throw new ProviderTerminalError('deepinfra', 'request was rejected');
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

function abortedRequest(): DOMException {
  return new DOMException('The operation was aborted', 'AbortError');
}

function parseSegments(value: unknown): TimestampedSegment[] {
  if (!Array.isArray(value)) {
    throw new ProviderTerminalError('deepinfra', 'invalid transcription response');
  }

  return value.map((segment) => {
    if (
      !segment ||
      typeof segment !== 'object' ||
      typeof (segment as { start?: unknown }).start !== 'number' ||
      typeof (segment as { end?: unknown }).end !== 'number' ||
      typeof (segment as { text?: unknown }).text !== 'string' ||
      !Number.isFinite((segment as { start: number }).start) ||
      !Number.isFinite((segment as { end: number }).end) ||
      (segment as { start: number }).start < 0 ||
      (segment as { end: number }).end < (segment as { start: number }).start
    ) {
      throw new ProviderTerminalError('deepinfra', 'invalid transcription response');
    }
    return {
      start: (segment as { start: number }).start,
      end: (segment as { end: number }).end,
      text: (segment as { text: string }).text,
    };
  });
}

export async function transcribeWithDeepInfra(
  audioFile: string,
  language: string | undefined,
  signal?: AbortSignal,
  deps: DeepInfraTranscribeDeps = {}
): Promise<AudioTranscriptResult> {
  const apiKey = await defaultGetDeepInfraApiKey(deps);
  let audio: Blob;
  try {
    audio = await (deps.openAudioFile ?? ((file) => openAsBlob(file, { type: 'audio/mpeg' })))(audioFile);
  } catch {
    throw new ProviderTerminalError('deepinfra', 'audio input could not be read');
  }

  const timeoutSignal = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const form = new FormData();
  form.append('file', audio, basename(audioFile));
  form.append('model', DEEPINFRA_WHISPER_MODEL);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  if (language) form.append('language', language);

  try {
    const response = await (deps.fetch ?? globalThis.fetch)(DEEPINFRA_TRANSCRIPT_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: requestSignal,
    });
    if (!response.ok) classifyHttpFailure(response.status);

    let rawPayload: unknown;
    try {
      rawPayload = await response.json();
    } catch (error) {
      if (signal?.aborted) throw abortedRequest();
      if (requestSignal.aborted) {
        throw new ProviderUnavailableError('deepinfra', 'request timed out');
      }
      if (isAbortError(error)) throw abortedRequest();
      if (error instanceof SyntaxError) {
        throw new ProviderTerminalError('deepinfra', 'invalid transcription response');
      }
      throw new ProviderUnavailableError('deepinfra', 'network unavailable');
    }
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      throw new ProviderTerminalError('deepinfra', 'invalid transcription response');
    }
    const payload = rawPayload as { text?: unknown; language?: unknown; segments?: unknown };
    if (typeof payload.text !== 'string' || !payload.text.trim()) {
      throw new ProviderTerminalError('deepinfra', 'invalid transcription response');
    }

    return {
      text: payload.text,
      language: typeof payload.language === 'string' && payload.language ? payload.language : language ?? 'unknown',
      language_probability: null,
      model: DEEPINFRA_WHISPER_MODEL,
      engine: 'deepinfra-whisper',
      source: 'deepinfra_whisper',
      segments: parseSegments(payload.segments),
    };
  } catch (error) {
    if (error instanceof ProviderUnavailableError || error instanceof ProviderTerminalError) throw error;
    if (isAbortError(error)) throw abortedRequest();
    if (signal?.aborted) {
      throw abortedRequest();
    }
    if (requestSignal.aborted) {
      throw new ProviderUnavailableError('deepinfra', 'request timed out');
    }
    throw new ProviderUnavailableError('deepinfra', 'network unavailable');
  }
}
