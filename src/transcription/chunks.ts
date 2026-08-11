import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { TimestampedSegment } from './types.js';

const execFileAsync = promisify(execFile);

export const AUDIO_CHUNK_SECONDS = 1_200;
export const AUDIO_CHUNK_OVERLAP_SECONDS = 3;

export type AudioChunkRange = {
  startSeconds: number;
  endSeconds: number;
};

export type AudioChunk = AudioChunkRange & {
  audioPath: string;
};

export type SplitAudioResult = {
  chunks: AudioChunk[];
  cleanup: () => Promise<void>;
};

export type CreateAudioChunk = (
  inputPath: string,
  outputPath: string,
  startSeconds: number,
  durationSeconds: number,
  signal: AbortSignal
) => Promise<void>;

export type SplitAudioDeps = {
  createTempDir?: () => Promise<string>;
  cleanupDir?: (directory: string) => Promise<void>;
  createChunk?: CreateAudioChunk;
};

export type ChunkSegments = AudioChunkRange & {
  segments: TimestampedSegment[];
};

function attachCleanupError(error: Error, cleanupError: unknown): void {
  try {
    Object.defineProperty(error, 'cleanupError', { value: cleanupError });
  } catch {
    // Error metadata is best-effort; cancellation remains the primary failure.
  }
}

export function planAudioChunks(durationSeconds: number): AudioChunkRange[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('Audio duration must be a positive finite number');
  }

  const ranges: AudioChunkRange[] = [];
  const stepSeconds = AUDIO_CHUNK_SECONDS - AUDIO_CHUNK_OVERLAP_SECONDS;
  for (let startSeconds = 0; startSeconds < durationSeconds; startSeconds += stepSeconds) {
    if (startSeconds !== 0 && startSeconds + AUDIO_CHUNK_OVERLAP_SECONDS >= durationSeconds) break;
    ranges.push({
      startSeconds,
      endSeconds: Math.min(startSeconds + AUDIO_CHUNK_SECONDS, durationSeconds),
    });
  }
  return ranges;
}

async function defaultCreateChunk(
  inputPath: string,
  outputPath: string,
  startSeconds: number,
  durationSeconds: number,
  signal: AbortSignal
): Promise<void> {
  await execFileAsync(
    'ffmpeg',
    ['-y', '-ss', String(startSeconds), '-i', inputPath, '-t', String(durationSeconds), '-c', 'copy', outputPath],
    { signal, timeout: 15 * 60 * 1000, maxBuffer: 1024 * 1024 }
  );
}

export async function splitAudio(
  audioPath: string,
  durationSeconds: number,
  signal: AbortSignal,
  deps: SplitAudioDeps = {}
): Promise<SplitAudioResult> {
  signal.throwIfAborted();
  const ranges = planAudioChunks(durationSeconds);
  const directory = await (deps.createTempDir ?? (() => fs.mkdtemp(path.join(os.tmpdir(), 'yt-transcript-mcp-chunks-'))))();
  const cleanupDir = deps.cleanupDir ?? ((target) => fs.rm(target, { recursive: true, force: true }));
  const createChunk = deps.createChunk ?? defaultCreateChunk;
  let cleaned = false;
  let cleanupInFlight: Promise<void> | undefined;
  const cleanup = async () => {
    if (cleaned) return;
    if (!cleanupInFlight) {
      cleanupInFlight = cleanupDir(directory).then(() => {
        cleaned = true;
      });
    }
    try {
      await cleanupInFlight;
    } finally {
      cleanupInFlight = undefined;
    }
  };

  try {
    const chunks: AudioChunk[] = [];
    for (const [index, range] of ranges.entries()) {
      signal.throwIfAborted();
      const chunkPath = path.join(directory, `chunk-${index}.mp3`);
      await createChunk(
        audioPath,
        chunkPath,
        range.startSeconds,
        range.endSeconds - range.startSeconds,
        signal
      );
      signal.throwIfAborted();
      chunks.push({ ...range, audioPath: chunkPath });
    }
    return { chunks, cleanup };
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      if (error instanceof Error && error.name === 'AbortError') {
        attachCleanupError(error, cleanupError);
        throw error;
      }
      if (signal.aborted) {
        const abortError = new DOMException('The operation was aborted', 'AbortError');
        attachCleanupError(abortError, cleanupError);
        throw abortError;
      }
      throw new AggregateError(
        [error, cleanupError],
        'Audio chunk splitting failed and cleanup did not complete'
      );
    }
    throw error;
  }
}

export function mergeChunkSegments(chunks: ChunkSegments[]): TimestampedSegment[] {
  const merged: TimestampedSegment[] = [];
  const emittedIntervals: Array<Pick<TimestampedSegment, 'start' | 'end'>> = [];

  for (const chunk of chunks) {
    for (const segment of chunk.segments) {
      const absolute = {
        start: chunk.startSeconds + segment.start,
        end: chunk.startSeconds + segment.end,
        text: segment.text,
      };
      const overlapsEmittedInterval = emittedIntervals.some(
        (interval) => absolute.start < interval.end && interval.start < absolute.end
      );
      if (!overlapsEmittedInterval) {
        merged.push(absolute);
        emittedIntervals.push(absolute);
      }
    }
  }
  return merged;
}
