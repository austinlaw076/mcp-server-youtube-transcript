import { describe, expect, it, vi } from 'vitest';
import { type CreateAudioChunk, mergeChunkSegments, planAudioChunks, splitAudio } from './chunks.js';

describe('audio chunk splitting', () => {
  it('uses 1,200-second chunks with a three-second overlap and preserves final boundary', async () => {
    const createChunk = vi.fn<CreateAudioChunk>(async () => undefined);
    const result = await splitAudio('/tmp/audio.mp3', 2_401, new AbortController().signal, {
      createTempDir: async () => '/tmp/chunks-2401',
      createChunk,
      cleanupDir: async () => undefined,
    });

    expect(result.chunks).toEqual([
      expect.objectContaining({ startSeconds: 0, endSeconds: 1_200 }),
      expect.objectContaining({ startSeconds: 1_197, endSeconds: 2_397 }),
      expect.objectContaining({ startSeconds: 2_394, endSeconds: 2_401 }),
    ]);
    expect(createChunk.mock.calls.map(([, , start, duration]) => [start, duration])).toEqual([
      [0, 1_200],
      [1_197, 1_200],
      [2_394, 7],
    ]);
    expect(createChunk.mock.calls.map(([input]) => input)).toEqual([
      '/tmp/audio.mp3',
      '/tmp/audio.mp3',
      '/tmp/audio.mp3',
    ]);
    await result.cleanup();
  });

  it('plans the exact 2,401-second range sequence without enforcing video duration policy', () => {
    expect(planAudioChunks(2_401)).toEqual([
      { startSeconds: 0, endSeconds: 1_200 },
      { startSeconds: 1_197, endSeconds: 2_397 },
      { startSeconds: 2_394, endSeconds: 2_401 },
    ]);
  });

  it('covers an exact 7,200-second input through the final second', () => {
    const chunks = planAudioChunks(7_200);

    expect(chunks.at(-1)).toEqual({ startSeconds: 7_182, endSeconds: 7_200 });
    expect(chunks[0]?.startSeconds).toBe(0);
    expect(chunks.every((chunk, index) => (
      index === 0 || chunk.startSeconds <= chunks[index - 1]!.endSeconds
    ))).toBe(true);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects an invalid duration of %s seconds',
    (durationSeconds) => {
      expect(() => planAudioChunks(durationSeconds)).toThrow('Audio duration must be a positive finite number');
    }
  );

  it('keeps an exact 1,200-second duration in one chunk', () => {
    expect(planAudioChunks(1_200)).toEqual([{ startSeconds: 0, endSeconds: 1_200 }]);
  });

  it('starts the second chunk at the first three-second overlap boundary', () => {
    expect(planAudioChunks(1_201)).toEqual([
      { startSeconds: 0, endSeconds: 1_200 },
      { startSeconds: 1_197, endSeconds: 1_201 },
    ]);
  });

  it('removes already-created chunks when splitting is aborted', async () => {
    const controller = new AbortController();
    const cleanupDir = vi.fn(async () => undefined);
    const createChunk = vi.fn(async (_input: string, _output: string, start: number) => {
      if (start === 1_197) controller.abort();
    });

    await expect(
      splitAudio('/tmp/audio.mp3', 2_401, controller.signal, {
        createTempDir: async () => '/tmp/chunks-abort',
        createChunk,
        cleanupDir,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(cleanupDir).toHaveBeenCalledWith('/tmp/chunks-abort');
  });

  it('passes the AbortSignal to the injected ffmpeg splitter', async () => {
    const controller = new AbortController();
    const createChunk = vi.fn<CreateAudioChunk>(async () => undefined);

    await splitAudio('/tmp/audio.mp3', 1, controller.signal, {
      createTempDir: async () => '/tmp/chunks-signal',
      createChunk,
      cleanupDir: async () => undefined,
    });

    expect(createChunk.mock.calls[0]?.[4]).toBe(controller.signal);
  });

  it('cleans the chunk directory exactly once after a successful split', async () => {
    const cleanupDir = vi.fn(async () => undefined);
    const result = await splitAudio('/tmp/audio.mp3', 1, new AbortController().signal, {
      createTempDir: async () => '/tmp/chunks-success',
      createChunk: async () => undefined,
      cleanupDir,
    });

    await result.cleanup();
    await result.cleanup();

    expect(cleanupDir).toHaveBeenCalledOnce();
    expect(cleanupDir).toHaveBeenCalledWith('/tmp/chunks-success');
  });

  it('allows cleanup to be retried after cleanupDir fails', async () => {
    const cleanupError = new Error('temporary cleanup failure');
    const cleanupDir = vi.fn().mockRejectedValueOnce(cleanupError).mockResolvedValueOnce(undefined);
    const result = await splitAudio('/tmp/audio.mp3', 1, new AbortController().signal, {
      createTempDir: async () => '/tmp/chunks-retry',
      createChunk: async () => undefined,
      cleanupDir,
    });

    await expect(result.cleanup()).rejects.toBe(cleanupError);
    await expect(result.cleanup()).resolves.toBeUndefined();

    expect(cleanupDir).toHaveBeenCalledTimes(2);
  });

  it('surfaces cleanup failure when a split failure leaves chunks behind', async () => {
    const splitError = new Error('ffmpeg failed');
    const cleanupError = new Error('cleanup failed');

    await expect(
      splitAudio('/tmp/audio.mp3', 1, new AbortController().signal, {
        createTempDir: async () => '/tmp/chunks-cleanup-failure',
        createChunk: async () => {
          throw splitError;
        },
        cleanupDir: async () => {
          throw cleanupError;
        },
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof AggregateError && error.errors.includes(splitError) && error.errors.includes(cleanupError)
    );
  });

  it('keeps AbortError primary when cancellation and cleanup both fail', async () => {
    const controller = new AbortController();
    const cleanupError = new Error('cleanup failed');

    await expect(
      splitAudio('/tmp/audio.mp3', 1, controller.signal, {
        createTempDir: async () => '/tmp/chunks-abort-cleanup-failure',
        createChunk: async () => {
          controller.abort();
        },
        cleanupDir: async () => {
          throw cleanupError;
        },
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof Error &&
        error.name === 'AbortError' &&
        (error as Error & { cleanupError?: unknown }).cleanupError === cleanupError
    );
  });
});

describe('chunk timeline merging', () => {
  it('removes overlap duplicates by absolute timeline only, never by matching text', () => {
    expect(
      mergeChunkSegments([
        {
          startSeconds: 0,
          endSeconds: 1_200,
          segments: [{ start: 1_196, end: 1_199, text: 'repeated words' }],
        },
        {
          startSeconds: 1_197,
          endSeconds: 2_397,
          segments: [
            { start: 0, end: 2, text: 'different text, same timeline' },
            { start: 3, end: 4, text: 'repeated words' },
          ],
        },
      ])
    ).toEqual([
      { start: 1_196, end: 1_199, text: 'repeated words' },
      { start: 1_200, end: 1_201, text: 'repeated words' },
    ]);
  });

  it('keeps a segment unchanged when no emitted segment covers its overlap time', () => {
    expect(
      mergeChunkSegments([
        {
          startSeconds: 0,
          endSeconds: 1_200,
          segments: [],
        },
        {
          startSeconds: 1_197,
          endSeconds: 2_397,
          segments: [{ start: 2, end: 4, text: 'crosses boundary' }],
        },
      ])
    ).toEqual([{ start: 1_199, end: 1_201, text: 'crosses boundary' }]);
  });

  it('discards a later segment that crosses emitted timeline coverage', () => {
    expect(
      mergeChunkSegments([
        {
          startSeconds: 0,
          endSeconds: 1_200,
          segments: [{ start: 1_198, end: 1_200, text: 'earlier words' }],
        },
        {
          startSeconds: 1_197,
          endSeconds: 2_397,
          segments: [{ start: 2, end: 4, text: 'later words' }],
        },
      ])
    ).toEqual([{ start: 1_198, end: 1_200, text: 'earlier words' }]);
  });

  it('uses emitted timestamp intervals instead of filling fragmented gaps to the chunk end', () => {
    expect(
      mergeChunkSegments([
        {
          startSeconds: 0,
          endSeconds: 1_200,
          segments: [
            { start: 1_197, end: 1_198, text: 'first fragment' },
            { start: 1_199, end: 1_200, text: 'second fragment' },
          ],
        },
        {
          startSeconds: 1_197,
          endSeconds: 2_397,
          segments: [
            { start: 1, end: 2, text: 'gap speech' },
            { start: 0.5, end: 1.5, text: 'stale overlap' },
          ],
        },
      ])
    ).toEqual([
      { start: 1_197, end: 1_198, text: 'first fragment' },
      { start: 1_199, end: 1_200, text: 'second fragment' },
      { start: 1_198, end: 1_199, text: 'gap speech' },
    ]);
  });
});
