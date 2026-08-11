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

  it('keeps a segment that crosses the overlap end rather than comparing its text', () => {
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
});
