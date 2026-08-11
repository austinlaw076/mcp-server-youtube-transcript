import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  type ActualSource,
  type AudioTranscriptResult,
  GroqUnavailableError,
  ProviderUnavailableError,
  SubtitleUnavailableError,
} from './types.js';
import { __resetLocalWhisperLockForTests, transcribe } from './pipeline.js';

type Assert<T extends true> = T;
type RequiredProviderSources = 'deepinfra_whisper' | 'mixed_whisper';
type ActualSourceIncludesProviderSources = Assert<
  Exclude<RequiredProviderSources, ActualSource> extends never ? true : false
>;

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
