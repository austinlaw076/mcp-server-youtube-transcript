import { describe, expect, it, vi } from 'vitest';
import { createRuntimeSemaphores } from '../runtime/concurrency.js';
import { handleToolCall } from './handlers.js';

const VIDEO_ID = 'jNQXAC9IVRw';
const WATCH_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('tool runtime boundaries', () => {
  it('canonicalizes accepted input before transcript pipeline execution', async () => {
    const transcribe = vi.fn(async (options) => {
      expect(options.url).toBe(WATCH_URL);
      return {
        text: 'caption', source: 'youtube_subtitles' as const, engine: 'youtube-subtitles', model: null,
        language: 'en', language_probability: 1,
        applied_options: { lang: true, include_timestamps: false, strip_ads: true },
      };
    });
    await handleToolCall('get_transcript', { url: `https://youtu.be/${VIDEO_ID}?x=1` }, {}, { transcribe });
    expect(transcribe).toHaveBeenCalledOnce();
  });

  it('shares transcript capacity with metadata and releases it after success and failure', async () => {
    const semaphores = createRuntimeSemaphores(1, 1);
    const first = deferred<{ title: string; description: string; uploader: string; upload_date: string; duration: number; view_count: number; like_count: number; channel: string; tags: string[]; thumbnail: string; webpage_url: string }>();
    const getVideoInfo = vi.fn(() => first.promise);
    const pending = handleToolCall('get_video_info', { url: VIDEO_ID }, {}, { semaphores, getVideoInfo });
    await Promise.resolve();
    await expect(handleToolCall('get_transcript', { url: VIDEO_ID }, {}, { semaphores })).rejects.toThrow(
      'Transcript concurrency limit reached; retry later'
    );
    first.resolve({ title: 't', description: '', uploader: 'u', upload_date: '', duration: 0, view_count: 0, like_count: 0, channel: '', tags: [], thumbnail: '', webpage_url: WATCH_URL });
    await pending;
    await expect(handleToolCall('get_video_info', { url: VIDEO_ID }, {}, { semaphores, getVideoInfo: async () => { throw new Error('/tmp/provider-secret'); } })).rejects.toThrow(
      'Video information is temporarily unavailable'
    );
    expect(semaphores.transcript.activeCount).toBe(0);
  });

  it('rejects invalid analysis token limits before provider or input work', async () => {
    const resolveAnalysisInput = vi.fn();
    for (const max_tokens of [NaN, Infinity, 1, 4097, 2.5, '20']) {
      await expect(handleToolCall('analyze_video', { url: 'https://cdn.example.com/a.mp4', max_tokens }, {}, { resolveAnalysisInput })).rejects.toThrow(
        'max_tokens must be a finite integer from 2 to 4096'
      );
    }
    expect(resolveAnalysisInput).not.toHaveBeenCalled();
  });

  it('does not expose provider errors or temporary paths to clients', async () => {
    await expect(handleToolCall('get_video_info', { url: VIDEO_ID }, {}, {
      getVideoInfo: async () => { throw new Error('yt-dlp: /tmp/private-file: provider secret'); },
    })).rejects.toThrow('Video information is temporarily unavailable');
    await expect(handleToolCall('analyze_video', { url: 'https://cdn.example.com/a.mp4' }, {}, {
      resolveAnalysisInput: async () => { throw new Error('/tmp/private-file provider stack'); },
    })).rejects.toThrow('Video analysis is temporarily unavailable');
  });
});
