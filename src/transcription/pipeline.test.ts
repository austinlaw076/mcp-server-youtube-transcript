import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  type ActualSource,
  type AudioTranscriptResult,
  GroqUnavailableError,
  ProviderTerminalError,
  ProviderUnavailableError,
  SubtitleUnavailableError,
} from './types.js';
import { __resetLocalWhisperLockForTests, transcribe, transcribeAudioChain } from './pipeline.js';

type Assert<T extends true> = T;
type RequiredProviderSources = 'deepinfra_whisper' | 'mixed_whisper';
type ActualSourceIncludesProviderSources = Assert<
  Exclude<RequiredProviderSources, ActualSource> extends never ? true : false
>;

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((currentResolve) => {
    resolve = currentResolve;
  });
  return { promise, resolve };
}

describe('transcript source fallback matrix', () => {
  beforeEach(() => {
    __resetLocalWhisperLockForTests();
  });

  const base = {
    url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    videoId: 'jNQXAC9IVRw',
    lang: 'en',
  };

  it('stops after subtitle success and never downloads audio', async () => {
    const downloadAudio = vi.fn();
    const result = await transcribe(
      { ...base, source: 'auto' },
      {
        fetchSubtitles: async () => ({
          text: 'hello from captions',
          language: 'en',
          applied_options: { lang: true, include_timestamps: true, strip_ads: true },
        }),
        downloadAudio,
      }
    );
    expect(result.source).toBe('youtube_subtitles');
    expect(result.text).toContain('hello');
    expect(downloadAudio).not.toHaveBeenCalled();
  });

  it('auto enters groq then local only after SubtitleUnavailableError', async () => {
    const groq = vi.fn(async () => {
      throw new GroqUnavailableError('down');
    });
    const localWhisper = vi.fn(async () => ({
      text: 'local text',
      engine: 'faster-whisper',
      model: 'base',
      language: 'en',
      language_probability: 0.9,
      source: 'whisper' as const,
    }));
    const result = await transcribe(
      { ...base, source: 'auto' },
      {
        fetchSubtitles: async () => {
          throw new SubtitleUnavailableError();
        },
        downloadAudio: async () => ({
          audioPath: '/tmp/a.mp3',
          cleanup: async () => undefined,
        }),
        groq,
        localWhisper,
      }
    );
    expect(groq).toHaveBeenCalledOnce();
    expect(localWhisper).toHaveBeenCalledOnce();
    expect(result.source).toBe('whisper');
  });

  it('does not fall back on subtitle 429/auth/timeout/parse failures', async () => {
    for (const err of [
      Object.assign(new Error('429'), { code: 'subtitle_rate_limited', status: 429 }),
      Object.assign(new Error('auth'), { code: 'subtitle_auth' }),
      Object.assign(new Error('timeout'), { code: 'subtitle_timeout' }),
      Object.assign(new Error('parse'), { code: 'subtitle_parse' }),
    ]) {
      await expect(
        transcribe(
          { ...base, source: 'auto' },
          {
            fetchSubtitles: async () => {
              throw err;
            },
            downloadAudio: async () => {
              throw new Error('should not download');
            },
          }
        )
      ).rejects.toBe(err);
    }
  });

  it('source=whisper never calls groq', async () => {
    const groq = vi.fn();
    const result = await transcribe(
      { ...base, source: 'whisper' },
      {
        downloadAudio: async () => ({
          audioPath: '/tmp/a.mp3',
          cleanup: async () => undefined,
        }),
        groq,
        localWhisper: async () => ({
          text: 'only local',
          engine: 'faster-whisper',
          model: 'base',
          language: 'en',
          language_probability: 1,
          source: 'whisper',
        }),
      }
    );
    expect(groq).not.toHaveBeenCalled();
    expect(result.source).toBe('whisper');
  });

  it('source=groq_whisper calls groq then local only on typed unavailable', async () => {
    const localWhisper = vi.fn(async () => ({
      text: 'local after groq down',
      engine: 'faster-whisper',
      model: 'base',
      language: 'en',
      language_probability: 1,
      source: 'whisper' as const,
    }));
    const ok = await transcribe(
      { ...base, source: 'groq_whisper' },
      {
        downloadAudio: async () => ({
          audioPath: '/tmp/a.mp3',
          cleanup: async () => undefined,
        }),
        groq: async () => ({
          text: 'from groq',
          engine: 'groq-whisper',
          model: 'whisper-large-v3-turbo',
          language: 'en',
          language_probability: null,
          source: 'groq_whisper',
        }),
        localWhisper,
      }
    );
    expect(ok.source).toBe('groq_whisper');
    expect(localWhisper).not.toHaveBeenCalled();

    await expect(
      transcribe(
        { ...base, source: 'groq_whisper' },
        {
          downloadAudio: async () => ({
            audioPath: '/tmp/a.mp3',
            cleanup: async () => undefined,
          }),
          groq: async () => {
            throw Object.assign(new Error('429'), { code: 'groq_rate_limited', status: 429 });
          },
          localWhisper,
        }
      )
    ).rejects.toMatchObject({ code: 'groq_rate_limited' });

    const fallback = await transcribe(
      { ...base, source: 'groq_whisper' },
      {
        downloadAudio: async () => ({
          audioPath: '/tmp/a.mp3',
          cleanup: async () => undefined,
        }),
        groq: async () => {
          throw new GroqUnavailableError('missing key');
        },
        localWhisper,
      }
    );
    expect(fallback.source).toBe('whisper');
  });

  it('youtube_subtitles never downloads audio', async () => {
    const downloadAudio = vi.fn();
    await expect(
      transcribe(
        { ...base, source: 'youtube_subtitles' },
        {
          fetchSubtitles: async () => {
            throw new SubtitleUnavailableError();
          },
          downloadAudio,
        }
      )
    ).rejects.toBeInstanceOf(SubtitleUnavailableError);
    expect(downloadAudio).not.toHaveBeenCalled();
  });

  it('models results produced by DeepInfra and multiple Whisper providers', () => {
    const results: AudioTranscriptResult[] = [
      {
        text: 'from DeepInfra',
        engine: 'deepinfra-whisper',
        model: 'whisper-large-v3',
        language: 'en',
        language_probability: null,
        source: 'deepinfra_whisper',
      },
      {
        text: 'from multiple providers',
        engine: 'whisper',
        model: null,
        language: 'en',
        language_probability: null,
        source: 'mixed_whisper',
      },
    ];
    const sources: ActualSource[] = results.flatMap((result) =>
      result.source === undefined ? [] : [result.source]
    );

    expect(sources).toEqual(['deepinfra_whisper', 'mixed_whisper']);
  });

  it('exposes retryable provider-unavailability details', () => {
    const unavailable = new ProviderUnavailableError('deepinfra', 'temporarily unavailable', true);

    expect(unavailable).toMatchObject({
      code: 'provider_unavailable',
      provider: 'deepinfra',
      reason: 'temporarily unavailable',
      retryable: true,
    });
    expect(unavailable.message).toBe(
      'deepinfra transcription provider is unavailable: temporarily unavailable'
    );
  });
});

describe('production chunked audio provider chain', () => {
  const base = {
    url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    videoId: 'jNQXAC9IVRw',
    lang: 'en',
    durationSeconds: 1_201,
  };

  const transcript = (
    source: 'groq_whisper' | 'deepinfra_whisper' | 'whisper',
    text: string = source,
  ): AudioTranscriptResult => ({
    text,
    source,
    engine: source,
    model: source === 'whisper' ? 'base' : 'whisper-large-v3',
    language: 'en',
    language_probability: null,
    segments: [{ start: 0, end: 1, text }],
  });

  const chainDeps = (overrides: Record<string, unknown> = {}) => {
    const cleanupDownload = vi.fn(async () => undefined);
    const cleanupChunks = vi.fn(async () => undefined);
    const downloadAudio = vi.fn(async (_url: string, _signal?: AbortSignal) => ({
      audioPath: '/tmp/job/audio.mp3',
      cleanup: cleanupDownload,
    }));
    const splitAudio = vi.fn(async (
      _audioPath: string,
      _durationSeconds: number,
      _signal: AbortSignal,
    ) => ({
      chunks: [
        { audioPath: '/tmp/job/chunk-0.mp3', startSeconds: 0, endSeconds: 1_200 },
        { audioPath: '/tmp/job/chunk-1.mp3', startSeconds: 1_197, endSeconds: 1_201 },
      ],
      cleanup: cleanupChunks,
    }));
    return {
      cleanupDownload,
      cleanupChunks,
      downloadAudio,
      splitAudio,
      groq: vi.fn(async () => transcript('groq_whisper')),
      deepinfra: vi.fn(async () => transcript('deepinfra_whisper')),
      localWhisper: vi.fn(async () => transcript('whisper')),
      ...overrides,
    };
  };

  beforeEach(() => {
    __resetLocalWhisperLockForTests();
  });

  it('accepts 7,200 seconds and rejects 7,201 before downloading', async () => {
    const accepted = chainDeps();
    await expect(
      transcribeAudioChain({ ...base, durationSeconds: 7_200 }, accepted, new AbortController().signal)
    ).resolves.toMatchObject({ source: 'groq_whisper' });
    expect(accepted.downloadAudio).toHaveBeenCalledOnce();

    const rejected = chainDeps();
    await expect(
      transcribeAudioChain({ ...base, durationSeconds: 7_201 }, rejected, new AbortController().signal)
    ).rejects.toThrow('Video duration must not exceed 120 minutes');
    expect(rejected.downloadAudio).not.toHaveBeenCalled();
  });

  it('uses Groq for every chunk without calling later providers', async () => {
    const deps = chainDeps();
    const result = await transcribeAudioChain(base, deps, new AbortController().signal);

    expect(deps.groq).toHaveBeenCalledTimes(2);
    expect(deps.deepinfra).not.toHaveBeenCalled();
    expect(deps.localWhisper).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      source: 'groq_whisper',
      provider_chunk_counts: { groq_whisper: 2, deepinfra_whisper: 0, whisper: 0 },
    });
  });

  it('rejects multi-chunk Groq text without provider timestamps instead of retaining overlap', async () => {
    const deps = chainDeps({
      groq: vi.fn(async () => ({
        text: 'Groq production response without segments',
        source: 'groq_whisper' as const,
        engine: 'groq-whisper',
        model: 'whisper-large-v3-turbo',
        language: 'en',
        language_probability: null,
      })),
    });

    await expect(
      transcribeAudioChain(base, deps, new AbortController().signal),
    ).rejects.toMatchObject({ name: 'ProviderTerminalError', provider: 'pipeline' });
  });

  it.each([
    Object.assign(new Error('rate limited'), { status: 429 }),
    Object.assign(new Error('upstream failed'), { status: 503 }),
    Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' }),
    Object.assign(new Error('timed out'), { code: 'groq_timeout' }),
    new DOMException('provider request timed out', 'AbortError'),
    new ProviderUnavailableError('groq', 'temporarily unavailable'),
  ])('falls back from retryable Groq failure %# to DeepInfra', async (failure) => {
    const deps = chainDeps({
      splitAudio: vi.fn(async () => ({
        chunks: [{ audioPath: '/tmp/job/chunk.mp3', startSeconds: 0, endSeconds: 10 }],
        cleanup: async () => undefined,
      })),
      groq: vi.fn(async () => { throw failure; }),
    });

    const result = await transcribeAudioChain(
      { ...base, durationSeconds: 10 },
      deps,
      new AbortController().signal,
    );
    expect(deps.deepinfra).toHaveBeenCalledOnce();
    expect(deps.localWhisper).not.toHaveBeenCalled();
    expect(result.source).toBe('deepinfra_whisper');
  });

  it.each([
    new ProviderTerminalError('groq', 'authentication failed'),
    Object.assign(new Error('unauthorized'), { status: 401, code: 'groq_auth' }),
  ])('does not fall back after terminal Groq failure %#', async (failure) => {
    const deps = chainDeps({ groq: vi.fn(async () => { throw failure; }) });
    await expect(
      transcribeAudioChain(base, deps, new AbortController().signal)
    ).rejects.toBe(failure);
    expect(deps.deepinfra).not.toHaveBeenCalled();
    expect(deps.localWhisper).not.toHaveBeenCalled();
  });

  it.each([
    Object.assign(new Error('invalid non-HTTP status'), { status: 600 }),
    new TypeError('invalid response shape'),
  ])('does not fall back for a non-network, non-5xx failure %#', async (failure) => {
    const deps = chainDeps({ groq: vi.fn(async () => { throw failure; }) });
    await expect(
      transcribeAudioChain(base, deps, new AbortController().signal)
    ).rejects.toBe(failure);
    expect(deps.deepinfra).not.toHaveBeenCalled();
    expect(deps.localWhisper).not.toHaveBeenCalled();
  });

  it('treats an empty provider result as terminal and does not fall back', async () => {
    const deps = chainDeps({
      groq: vi.fn(async () => ({ ...transcript('groq_whisper'), text: '' })),
    });
    await expect(
      transcribeAudioChain(base, deps, new AbortController().signal)
    ).rejects.toMatchObject({ name: 'ProviderTerminalError', provider: 'groq' });
    expect(deps.deepinfra).not.toHaveBeenCalled();
  });

  it('falls back to local once when both cloud providers are retryably unavailable', async () => {
    const deps = chainDeps({
      splitAudio: vi.fn(async () => ({
        chunks: [{ audioPath: '/tmp/job/chunk.mp3', startSeconds: 0, endSeconds: 10 }],
        cleanup: async () => undefined,
      })),
      groq: vi.fn(async () => { throw new ProviderUnavailableError('groq', 'down'); }),
      deepinfra: vi.fn(async () => { throw new ProviderUnavailableError('deepinfra', 'down'); }),
    });
    const result = await transcribeAudioChain(
      { ...base, durationSeconds: 10 },
      deps,
      new AbortController().signal,
    );
    expect(deps.localWhisper).toHaveBeenCalledOnce();
    expect(result.source).toBe('whisper');
  });

  it('reports mixed provenance and provider chunk counts without text dedupe', async () => {
    const groq = vi.fn()
      .mockResolvedValueOnce(transcript('groq_whisper', 'repeat me'))
      .mockRejectedValueOnce(new ProviderUnavailableError('groq', 'down'));
    const deps = chainDeps({
      groq,
      deepinfra: vi.fn(async () => { throw new ProviderUnavailableError('deepinfra', 'down'); }),
      localWhisper: vi.fn(async () => transcript('whisper', 'repeat me')),
    });
    const result = await transcribeAudioChain(base, deps, new AbortController().signal);

    expect(result.source).toBe('mixed_whisper');
    expect(result.provider_chunk_counts).toEqual({
      groq_whisper: 1,
      deepinfra_whisper: 0,
      whisper: 1,
    });
    expect(result.text).toBe('repeat me repeat me');
  });

  it('propagates one AbortSignal and cleans chunks and download in finally', async () => {
    const controller = new AbortController();
    const seenSignals: AbortSignal[] = [];
    const started = deferred();
    const deps = chainDeps({
      groq: vi.fn(async (_path: string, _lang: string | undefined, signal: AbortSignal) => {
        seenSignals.push(signal);
        started.resolve(undefined);
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        return transcript('groq_whisper');
      }),
    });

    const running = transcribeAudioChain(base, deps, controller.signal);
    await started.promise;
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(deps.downloadAudio.mock.calls[0]?.[1]).toBe(controller.signal);
    expect(deps.splitAudio.mock.calls[0]?.[2]).toBe(controller.signal);
    expect(seenSignals).toEqual([controller.signal]);
    expect(deps.cleanupChunks).toHaveBeenCalledOnce();
    expect(deps.cleanupDownload).toHaveBeenCalledOnce();
  });
});
