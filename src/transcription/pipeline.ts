import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Groq from 'groq-sdk';
import {
  ActualSource,
  type AudioTranscriptResult,
  GroqUnavailableError,
  ProviderTerminalError,
  ProviderUnavailableError,
  SourceMode,
  SubtitleUnavailableError,
  type TimestampedSegment,
  TranscriptResult,
  TranscribeOptions,
} from './types.js';
import { mergeChunkSegments, splitAudio, type SplitAudioResult } from './chunks.js';
import { transcribeWithDeepInfra } from './deepinfra.js';
import { transcribeWithGroq } from './groq.js';
import { transcribeWithLocalWhisper } from './local-whisper.js';

const execFileAsync = promisify(execFile);
const MAX_VIDEO_DURATION_SECONDS = 120 * 60;
const MINIMUM_FREE_TEMP_BYTES = 2 * 1024 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 15 * 60 * 1000;

export type SubtitleAdapterResult = {
  text: string;
  language: string;
  applied_options: TranscriptResult['applied_options'];
};

export type PipelineDeps = {
  fetchSubtitles?: (options: TranscribeOptions) => Promise<SubtitleAdapterResult>;
  downloadAudio?: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<{ audioPath: string; cleanup: () => Promise<void> }>;
  groq?: ChainTranscriber;
  deepinfra?: ChainTranscriber;
  localWhisper?: ChainTranscriber;
  splitAudio?: typeof splitAudio;
  onProgress?: (progress: AudioChainProgress) => void;
  now?: () => number;
};

export type AudioChainOptions = TranscribeOptions & {
  durationSeconds: number;
};

export type ProviderChunkCounts = {
  groq_whisper: number;
  deepinfra_whisper: number;
  whisper: number;
};

export type AudioChainResult = TranscriptResult & {
  segments: TimestampedSegment[];
  provider_chunk_counts: ProviderChunkCounts;
};

export type AudioChainProgress = {
  phase: 'downloading' | 'transcribing' | 'merging';
  completedChunks?: number;
  totalChunks?: number;
  provider?: keyof ProviderChunkCounts;
};

type ChainTranscriber = (
  audioFile: string,
  language: string | undefined,
  signal: AbortSignal,
) => Promise<AudioTranscriptResult>;

let localWhisperInProgress = false;

async function defaultDownloadAudio(
  url: string,
  signal?: AbortSignal,
): Promise<{ audioPath: string; cleanup: () => Promise<void> }> {
  signal?.throwIfAborted();
  const workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-transcript-mcp-'));
  const cleanup = async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  };
  try {
    const temporaryStorage = await fs.statfs(workdir);
    if (Number(temporaryStorage.bavail) * Number(temporaryStorage.bsize) < MINIMUM_FREE_TEMP_BYTES) {
      throw new Error('Insufficient temporary disk space for a Whisper transcription');
    }
    const { stdout: metadata } = await execFileAsync(
      'yt-dlp',
      ['--ignore-config', '--no-playlist', '--dump-single-json', url],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024, signal }
    );
    const duration = JSON.parse(metadata).duration;
    if (typeof duration !== 'number' || duration > MAX_VIDEO_DURATION_SECONDS) {
      throw new Error(`Video duration must not exceed ${MAX_VIDEO_DURATION_SECONDS / 60} minutes`);
    }
    await execFileAsync(
      'yt-dlp',
      [
        '--ignore-config',
        '--no-playlist',
        '--no-progress',
        '--extract-audio',
        '--audio-format',
        'mp3',
        '--max-filesize',
        '256M',
        '--output',
        path.join(workdir, 'audio.%(ext)s'),
        url,
      ],
      { timeout: TRANSCRIBE_TIMEOUT_MS, maxBuffer: 1024 * 1024, signal }
    );
    const downloaded = await fs.readdir(workdir);
    const audioFile = downloaded.find((file) => file.startsWith('audio.'));
    if (!audioFile) throw new Error('yt-dlp did not produce an audio file');
    return { audioPath: path.join(workdir, audioFile), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function withLocalWhisperLock<T>(fn: () => Promise<T>): Promise<T> {
  if (localWhisperInProgress) {
    throw new Error('A Whisper transcription is already running; retry after it completes');
  }
  localWhisperInProgress = true;
  try {
    return await fn();
  } finally {
    localWhisperInProgress = false;
  }
}

function audioAppliedOptions(lang?: string): TranscriptResult['applied_options'] {
  return {
    lang: Boolean(lang),
    include_timestamps: false,
    strip_ads: false,
  };
}

async function runAudioChain(
  options: TranscribeOptions,
  preferGroq: boolean,
  deps: PipelineDeps
): Promise<TranscriptResult> {
  const download = deps.downloadAudio ?? defaultDownloadAudio;
  const groq = deps.groq ?? transcribeWithGroq;
  const local = deps.localWhisper ?? transcribeWithLocalWhisper;
  const { audioPath, cleanup } = await download(options.url);
  try {
    if (preferGroq) {
      try {
        const result = await groq(audioPath, options.lang, new AbortController().signal);
        return {
          text: result.text,
          source: 'groq_whisper',
          engine: result.engine,
          model: result.model,
          language: result.language,
          language_probability: result.language_probability,
          applied_options: audioAppliedOptions(options.lang),
        };
      } catch (error) {
        if (error instanceof GroqUnavailableError) {
          // only typed unavailable may fall back
        } else {
          throw error;
        }
      }
    }

    return await withLocalWhisperLock(async () => {
      const result = await local(audioPath, options.lang, new AbortController().signal);
      return {
        text: result.text,
        source: 'whisper' satisfies ActualSource,
        engine: result.engine,
        model: result.model,
        language: result.language,
        language_probability: result.language_probability,
        applied_options: audioAppliedOptions(options.lang),
      };
    });
  } finally {
    await cleanup();
  }
}

function isCallerCancellation(signal: AbortSignal): boolean {
  return signal.aborted;
}

function isRetryableProviderFailure(error: unknown): boolean {
  if (error instanceof ProviderUnavailableError) return error.retryable;
  if (error instanceof GroqUnavailableError) return true;
  if (error instanceof ProviderTerminalError) return false;
  if (!(error instanceof Error)) return false;

  const details = error as Error & { code?: unknown; status?: unknown };
  const status = Number(details.status);
  const code = typeof details.code === 'string' ? details.code.toLowerCase() : '';
  const message = error.message.toLowerCase();
  const networkTypeError = error instanceof TypeError &&
    /fetch failed|network|socket|connection/.test(message);
  return status === 429 || (status >= 500 && status <= 599) || networkTypeError ||
    error.name === 'AbortError' ||
    code.includes('rate_limit') || code.includes('timeout') ||
    ['econnreset', 'econnrefused', 'enotfound', 'etimedout'].includes(code);
}

function validatedProviderResult(
  provider: keyof ProviderChunkCounts,
  result: AudioTranscriptResult,
): AudioTranscriptResult {
  if (typeof result.text !== 'string' || !result.text.trim()) {
    throw new ProviderTerminalError(provider.replace('_whisper', ''), 'empty transcription response');
  }
  return { ...result, source: provider };
}

async function transcribeChunk(
  audioPath: string,
  language: string | undefined,
  deps: PipelineDeps,
  signal: AbortSignal,
): Promise<{ provider: keyof ProviderChunkCounts; result: AudioTranscriptResult }> {
  const providers: Array<{
    name: keyof ProviderChunkCounts;
    transcribe: ChainTranscriber;
  }> = [
    {
      name: 'groq_whisper',
      transcribe: deps.groq ?? (async (file, lang, currentSignal) => {
        currentSignal.throwIfAborted();
        const result = await transcribeWithGroq(file, lang, {
          createClient: (apiKey) => {
            const client = new Groq({ apiKey, timeout: TRANSCRIBE_TIMEOUT_MS });
            const create = client.audio.transcriptions.create.bind(client.audio.transcriptions);
            client.audio.transcriptions.create = ((body, requestOptions) => create(body, {
              ...requestOptions,
              signal: requestOptions?.signal
                ? AbortSignal.any([currentSignal, requestOptions.signal])
                : currentSignal,
            })) as typeof client.audio.transcriptions.create;
            return client;
          },
        });
        currentSignal.throwIfAborted();
        return result;
      }),
    },
    {
      name: 'deepinfra_whisper',
      transcribe: deps.deepinfra ?? ((file, lang, currentSignal) =>
        transcribeWithDeepInfra(file, lang, currentSignal)),
    },
    {
      name: 'whisper',
      transcribe: deps.localWhisper ?? (async (file, lang, currentSignal) => {
        currentSignal.throwIfAborted();
        const runWithSignal = ((command, args, options) => execFileAsync(
          command,
          args,
          { ...options, signal: currentSignal },
        )) as typeof execFileAsync;
        const result = await transcribeWithLocalWhisper(file, lang, { execFile: runWithSignal });
        currentSignal.throwIfAborted();
        return result;
      }),
    },
  ];

  for (const [index, provider] of providers.entries()) {
    signal.throwIfAborted();
    try {
      const result = provider.name === 'whisper'
        ? await withLocalWhisperLock(() => provider.transcribe(audioPath, language, signal))
        : await provider.transcribe(audioPath, language, signal);
      return { provider: provider.name, result: validatedProviderResult(provider.name, result) };
    } catch (error) {
      if (isCallerCancellation(signal)) throw signal.reason ?? error;
      if (index === providers.length - 1 || !isRetryableProviderFailure(error)) throw error;
    }
  }
  throw new Error('No transcription provider completed the chunk');
}

function attachCleanupErrors(error: unknown, cleanupErrors: unknown[]): void {
  if (!(error instanceof Error) || cleanupErrors.length === 0) return;
  try {
    Object.defineProperty(error, 'cleanupErrors', { value: cleanupErrors });
  } catch {
    // Cleanup metadata is best-effort; preserve the primary failure.
  }
}

export async function transcribeAudioChain(
  options: AudioChainOptions,
  deps: PipelineDeps = {},
  signal: AbortSignal = new AbortController().signal,
): Promise<AudioChainResult> {
  signal.throwIfAborted();
  if (!Number.isFinite(options.durationSeconds) || options.durationSeconds <= 0) {
    throw new Error('Video duration must be a positive finite number');
  }
  if (options.durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
    throw new Error('Video duration must not exceed 120 minutes');
  }

  const download = deps.downloadAudio ?? defaultDownloadAudio;
  const splitter = deps.splitAudio ?? splitAudio;
  let downloaded: Awaited<ReturnType<typeof download>> | undefined;
  let split: SplitAudioResult | undefined;
  let primaryError: unknown;
  let result: AudioChainResult | undefined;

  try {
    deps.onProgress?.({ phase: 'downloading' });
    downloaded = await download(options.url, signal);
    signal.throwIfAborted();
    split = await splitter(downloaded.audioPath, options.durationSeconds, signal);

    const completed: Array<{
      provider: keyof ProviderChunkCounts;
      result: AudioTranscriptResult;
      startSeconds: number;
      endSeconds: number;
    }> = [];
    for (const [index, chunk] of split.chunks.entries()) {
      signal.throwIfAborted();
      const completion = await transcribeChunk(chunk.audioPath, options.lang, deps, signal);
      completed.push({ ...completion, startSeconds: chunk.startSeconds, endSeconds: chunk.endSeconds });
      deps.onProgress?.({
        phase: 'transcribing',
        completedChunks: index + 1,
        totalChunks: split.chunks.length,
        provider: completion.provider,
      });
    }

    deps.onProgress?.({ phase: 'merging', completedChunks: completed.length, totalChunks: completed.length });
    const counts: ProviderChunkCounts = {
      groq_whisper: 0,
      deepinfra_whisper: 0,
      whisper: 0,
    };
    for (const completion of completed) counts[completion.provider] += 1;
    const sources = (Object.keys(counts) as Array<keyof ProviderChunkCounts>)
      .filter((source) => counts[source] > 0);
    const source: ActualSource = sources.length === 1 ? sources[0] : 'mixed_whisper';
    const allChunksHaveSegments = completed.every(
      (completion) => completion.result.segments && completion.result.segments.length > 0,
    );
    if (completed.length > 1 && !allChunksHaveSegments) {
      throw new ProviderTerminalError(
        'pipeline',
        'provider response missing timestamps for chunked transcription',
      );
    }
    const segments = allChunksHaveSegments
      ? mergeChunkSegments(completed.map((completion) => ({
          startSeconds: completion.startSeconds,
          endSeconds: completion.endSeconds,
          segments: completion.result.segments!,
        })))
      : [];
    const text = (allChunksHaveSegments
      ? segments.map((segment) => segment.text)
      : completed.map((completion) => completion.result.text))
      .join(' ')
      .trim();
    const first = completed[0]?.result;
    if (!first || !text) throw new ProviderTerminalError('pipeline', 'empty transcription response');
    result = {
      text,
      source,
      engine: source === 'mixed_whisper' ? 'multi-provider-whisper' : first.engine,
      model: source === 'mixed_whisper' ? null : first.model,
      language: first.language || options.lang || 'unknown',
      language_probability: completed.length === 1 ? first.language_probability : null,
      applied_options: audioAppliedOptions(options.lang),
      segments,
      provider_chunk_counts: counts,
    };
  } catch (error) {
    primaryError = error;
  }

  const cleanupErrors: unknown[] = [];
  for (const cleanup of [split?.cleanup, downloaded?.cleanup]) {
    if (!cleanup) continue;
    try {
      await cleanup();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (primaryError !== undefined) {
    attachCleanupErrors(primaryError, cleanupErrors);
    throw primaryError;
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, 'Audio transcription cleanup did not complete');
  }
  return result!;
}

export async function transcribe(
  options: TranscribeOptions,
  deps: PipelineDeps = {}
): Promise<TranscriptResult> {
  const source: SourceMode = options.source ?? 'auto';
  if (!['auto', 'youtube_subtitles', 'whisper', 'groq_whisper'].includes(source)) {
    throw new Error('source must be auto, youtube_subtitles, groq_whisper, or whisper');
  }

  if (source === 'whisper') {
    return runAudioChain(options, false, deps);
  }
  if (source === 'groq_whisper') {
    return runAudioChain(options, true, deps);
  }

  // auto | youtube_subtitles
  if (!deps.fetchSubtitles) {
    throw new Error('fetchSubtitles dependency is required for subtitle modes');
  }

  try {
    const subtitle = await deps.fetchSubtitles(options);
    return {
      text: subtitle.text,
      source: 'youtube_subtitles',
      engine: 'youtube-subtitles',
      model: null,
      language: subtitle.language,
      language_probability: 1,
      applied_options: subtitle.applied_options,
    };
  } catch (error) {
    if (error instanceof SubtitleUnavailableError) {
      if (source === 'youtube_subtitles') throw error;
      // auto only: enter groq then local on typed unavailable
      return runAudioChain(options, true, deps);
    }
    throw error;
  }
}

export function __resetLocalWhisperLockForTests(): void {
  localWhisperInProgress = false;
}
