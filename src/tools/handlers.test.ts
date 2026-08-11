import { describe, expect, it, vi } from 'vitest';
import type { Job } from '../jobs/store.js';
import { createRuntimeSemaphores } from '../runtime/concurrency.js';
import { SubtitleUnavailableError, type TranscribeOptions } from '../transcription/types.js';
import { handleToolCall } from './handlers.js';

const VIDEO_ID = 'jNQXAC9IVRw';
const WATCH_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const JOB_ID = '4f9f2c0e-6524-4c9e-9b9a-8ba6a94f2419';

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: JOB_ID,
    videoId: VIDEO_ID,
    language: 'en',
    source: 'auto',
    status: 'queued',
    createdAt: new Date('2026-08-11T00:00:00Z'),
    updatedAt: new Date('2026-08-11T00:00:00Z'),
    ...overrides,
  };
}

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

  it('keeps every legacy transcript source mode synchronous and out of the job queue', async () => {
    const actualSource = {
      auto: 'youtube_subtitles',
      youtube_subtitles: 'youtube_subtitles',
      whisper: 'whisper',
      groq_whisper: 'groq_whisper',
    } as const;
    const transcribe = vi.fn(async (options: TranscribeOptions) => ({
      text: `${options.source} transcript`,
      source: actualSource[options.source ?? 'auto'],
      engine: options.source === 'whisper' ? 'faster-whisper' : 'test-engine',
      model: options.source === 'whisper' ? 'base' : null,
      language: 'en',
      language_probability: 1,
      applied_options: { lang: true, include_timestamps: false, strip_ads: true },
    }));
    const jobStore = { create: vi.fn(), get: vi.fn() };
    const transcriptionWorker = { enqueue: vi.fn(), cancel: vi.fn() };

    for (const source of ['auto', 'youtube_subtitles', 'whisper', 'groq_whisper'] as const) {
      const result = await handleToolCall('get_transcript', { url: VIDEO_ID, source }, {}, {
        transcribe,
        jobStore,
        transcriptionWorker,
      });
      expect(result.structuredContent?.source).toBe(actualSource[source]);
    }
    expect(transcribe.mock.calls.map(([options]) => options.source)).toEqual([
      'auto',
      'youtube_subtitles',
      'whisper',
      'groq_whisper',
    ]);
    expect(jobStore.create).not.toHaveBeenCalled();
    expect(transcriptionWorker.enqueue).not.toHaveBeenCalled();
  });

  it('returns captions synchronously from start_transcription without creating a job', async () => {
    const transcribe = vi.fn(async () => ({
      text: 'caption transcript',
      source: 'youtube_subtitles' as const,
      engine: 'youtube-subtitles',
      model: null,
      language: 'en',
      language_probability: 1,
      applied_options: { lang: true, include_timestamps: false, strip_ads: true },
    }));
    const jobStore = { create: vi.fn(), get: vi.fn() };
    const transcriptionWorker = { enqueue: vi.fn(), cancel: vi.fn() };

    const result = await handleToolCall('start_transcription', {
      url: `https://youtu.be/${VIDEO_ID}`,
      lang: 'en',
      strategy: 'auto',
    }, {}, { transcribe, jobStore, transcriptionWorker });

    expect(transcribe).toHaveBeenCalledWith(expect.objectContaining({
      url: WATCH_URL,
      videoId: VIDEO_ID,
      source: 'youtube_subtitles',
    }), expect.anything());
    expect(jobStore.create).not.toHaveBeenCalled();
    expect(transcriptionWorker.enqueue).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      status: 'succeeded',
      content: 'caption transcript',
      source: 'youtube_subtitles',
    });
  });

  it('queues start_transcription only when captions are unavailable and returns a five-second poll interval', async () => {
    const transcribe = vi.fn(async () => {
      throw new SubtitleUnavailableError('provider private caption detail');
    });
    const jobStore = {
      create: vi.fn(async () => job()),
      get: vi.fn(),
    };
    const transcriptionWorker = { enqueue: vi.fn(), cancel: vi.fn() };

    const result = await handleToolCall('start_transcription', {
      url: VIDEO_ID,
      strategy: 'auto',
    }, {}, { transcribe, jobStore, transcriptionWorker });

    expect(jobStore.create).toHaveBeenCalledWith({
      videoId: VIDEO_ID,
      language: 'en',
      source: 'auto',
    });
    expect(transcriptionWorker.enqueue).toHaveBeenCalledWith(JOB_ID);
    expect(result.structuredContent).toEqual({
      job_id: JOB_ID,
      status: 'queued',
      poll_interval_seconds: 5,
    });
    expect(JSON.stringify(result)).not.toContain('provider private');
  });

  it('does not queue when synchronous caption retrieval fails for a reason other than unavailability', async () => {
    const jobStore = { create: vi.fn(), get: vi.fn() };
    const transcriptionWorker = { enqueue: vi.fn(), cancel: vi.fn() };

    await expect(handleToolCall('start_transcription', { url: VIDEO_ID }, {}, {
      transcribe: async () => {
        throw new Error('Authorization: Bearer secret /tmp/private provider failure');
      },
      jobStore,
      transcriptionWorker,
    })).rejects.toThrow('Transcript processing is temporarily unavailable');
    expect(jobStore.create).not.toHaveBeenCalled();
    expect(transcriptionWorker.enqueue).not.toHaveBeenCalled();
  });

  it('maps tenant capacity rejection without exposing store or provider details', async () => {
    const transcribe = vi.fn(async () => {
      throw new SubtitleUnavailableError();
    });
    const jobStore = {
      create: vi.fn(async () => {
        throw new Error('Job capacity reached: Authorization: Bearer secret /tmp/private');
      }),
      get: vi.fn(),
    };

    await expect(handleToolCall('start_transcription', { url: VIDEO_ID }, {}, {
      transcribe,
      jobStore,
      transcriptionWorker: { enqueue: vi.fn(), cancel: vi.fn() },
    })).rejects.toThrow('Transcription tenant capacity reached; retry later');
  });

  it('validates UUIDv4 job ids before lifecycle dependency calls', async () => {
    const jobStore = { create: vi.fn(), get: vi.fn() };
    const transcriptionWorker = { enqueue: vi.fn(), cancel: vi.fn() };

    for (const name of ['get_transcription_status', 'get_transcription_result', 'cancel_transcription']) {
      for (const job_id of ['', 'not-a-uuid', '4f9f2c0e-6524-1c9e-9b9a-8ba6a94f2419', 123]) {
        await expect(handleToolCall(name, { job_id }, {}, { jobStore, transcriptionWorker }))
          .rejects.toThrow('job_id must be a valid UUIDv4');
      }
    }
    expect(jobStore.get).not.toHaveBeenCalled();
    expect(transcriptionWorker.cancel).not.toHaveBeenCalled();
  });

  it('keeps lifecycle tools behind the existing transcript scope', async () => {
    const jobStore = { create: vi.fn(), get: vi.fn() };
    const transcriptionWorker = { enqueue: vi.fn(), cancel: vi.fn() };

    await expect(handleToolCall('get_transcription_status', { job_id: JOB_ID }, {
      auth: { subject: 'tenant', scopes: [] },
    }, { jobStore, transcriptionWorker })).rejects.toThrow('Missing required scope: transcript:read');
    expect(jobStore.get).not.toHaveBeenCalled();
  });

  it('rejects non-auto start strategies before caption or queue work', async () => {
    const transcribe = vi.fn();
    const jobStore = { create: vi.fn(), get: vi.fn() };

    await expect(handleToolCall('start_transcription', {
      url: VIDEO_ID,
      strategy: 'whisper',
    }, {}, {
      transcribe,
      jobStore,
      transcriptionWorker: { enqueue: vi.fn(), cancel: vi.fn() },
    })).rejects.toThrow('strategy must be auto');
    expect(transcribe).not.toHaveBeenCalled();
    expect(jobStore.create).not.toHaveBeenCalled();
  });

  it('returns sanitized status and pending result shapes with no transcript text', async () => {
    const jobStore = {
      create: vi.fn(),
      get: vi.fn(async () => job({
        result: { text: 'partial text must stay hidden' },
        error: 'Authorization: Bearer secret /tmp/private',
      })),
    };
    const deps = {
      jobStore,
      transcriptionWorker: { enqueue: vi.fn(), cancel: vi.fn() },
    };

    const status = await handleToolCall('get_transcription_status', { job_id: JOB_ID }, {}, deps);
    const result = await handleToolCall('get_transcription_result', { job_id: JOB_ID }, {}, deps);

    expect(status.structuredContent).toEqual({
      job_id: JOB_ID,
      status: 'queued',
      poll_interval_seconds: 5,
    });
    expect(result.structuredContent).toEqual({
      job_id: JOB_ID,
      status: 'queued',
      poll_interval_seconds: 5,
    });
    expect(JSON.stringify({ status, result })).not.toMatch(/partial text|Bearer|\/tmp\/private/);
  });

  it('returns only completed transcript fields from get_transcription_result', async () => {
    const jobStore = {
      create: vi.fn(),
      get: vi.fn(async () => job({
        status: 'succeeded',
        result: {
          text: 'completed transcript',
          source: 'mixed_whisper',
          provider_chunk_counts: { groq_whisper: 1, whisper: 1 },
          private_path: '/tmp/private',
          provider_error: 'Authorization: Bearer secret',
        },
      })),
    };

    const result = await handleToolCall('get_transcription_result', { job_id: JOB_ID }, {}, {
      jobStore,
      transcriptionWorker: { enqueue: vi.fn(), cancel: vi.fn() },
    });

    expect(result.structuredContent).toEqual({
      job_id: JOB_ID,
      status: 'succeeded',
      content: 'completed transcript',
      source: 'mixed_whisper',
      provider_chunk_counts: { groq_whisper: 1, whisper: 1 },
    });
    expect(JSON.stringify(result)).not.toMatch(/private_path|provider_error|Bearer|\/tmp\/private/);
  });

  it('cancels through the worker idempotently and sanitizes failed or missing lifecycle reads', async () => {
    const jobStore = {
      create: vi.fn(),
      get: vi.fn()
        .mockResolvedValueOnce(job({ status: 'failed', error: 'Authorization: Bearer secret /tmp/private' }))
        .mockResolvedValueOnce(undefined),
    };
    const transcriptionWorker = {
      enqueue: vi.fn(),
      cancel: vi.fn(async () => job({ status: 'cancelled', error: '/tmp/provider-private' })),
    };
    const deps = { jobStore, transcriptionWorker };

    const cancelled = await handleToolCall('cancel_transcription', { job_id: JOB_ID }, {}, deps);
    expect(cancelled.structuredContent).toEqual({
      job_id: JOB_ID,
      status: 'cancelled',
      cancelled: true,
    });
    const failed = await handleToolCall('get_transcription_status', { job_id: JOB_ID }, {}, deps);
    expect(failed.structuredContent).toEqual({
      job_id: JOB_ID,
      status: 'failed',
      error: 'Transcription failed',
    });
    await expect(handleToolCall('get_transcription_result', { job_id: JOB_ID }, {}, deps))
      .rejects.toThrow('Transcription job not found');
    expect(JSON.stringify({ cancelled, failed })).not.toMatch(/Bearer|\/tmp\/provider|\/tmp\/private/);
  });

  it('does not leak private dependency errors from lifecycle tools', async () => {
    const privateError = new Error('Authorization: Bearer secret /tmp/private provider response');
    const jobStore = {
      create: vi.fn(async () => { throw privateError; }),
      get: vi.fn(async () => { throw privateError; }),
    };
    const transcriptionWorker = {
      enqueue: vi.fn(),
      cancel: vi.fn(async () => { throw privateError; }),
    };
    const transcribe = vi.fn(async () => { throw new SubtitleUnavailableError(); });

    await expect(handleToolCall('start_transcription', { url: VIDEO_ID }, {}, {
      transcribe, jobStore, transcriptionWorker,
    })).rejects.toThrow('Transcription job could not be started');
    await expect(handleToolCall('get_transcription_status', { job_id: JOB_ID }, {}, {
      jobStore, transcriptionWorker,
    })).rejects.toThrow('Transcription status is temporarily unavailable');
    await expect(handleToolCall('cancel_transcription', { job_id: JOB_ID }, {}, {
      jobStore, transcriptionWorker,
    })).rejects.toThrow('Transcription cancellation is temporarily unavailable');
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
