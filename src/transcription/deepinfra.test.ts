import { describe, expect, it, vi } from 'vitest';
import {
  ProviderTerminalError,
  ProviderUnavailableError,
} from './types.js';
import { transcribeWithDeepInfra } from './deepinfra.js';

const successResponse = () =>
  new Response(
    JSON.stringify({
      text: 'hello from DeepInfra',
      language: 'en',
      segments: [{ start: 0, end: 1.2, text: 'hello from DeepInfra' }],
    }),
    { headers: { 'content-type': 'application/json' } }
  );

describe('DeepInfra transcription adapter', () => {
  it('sends native multipart with a timestamped response request and parses segments', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(successResponse());
    const controller = new AbortController();

    const result = await transcribeWithDeepInfra(
      '/private/jobs/123/audio.mp3',
      'en',
      controller.signal,
      {
        env: { DEEPINFRA_API_KEY: 'test-api-key' },
        fetch,
        openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      }
    );

    expect(result).toEqual({
      text: 'hello from DeepInfra',
      language: 'en',
      language_probability: null,
      model: 'openai/whisper-large-v3',
      engine: 'deepinfra-whisper',
      source: 'deepinfra_whisper',
      segments: [{ start: 0, end: 1.2, text: 'hello from DeepInfra' }],
    });
    expect(fetch).toHaveBeenCalledOnce();

    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.deepinfra.com/v1/audio/transcriptions');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-api-key');
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    const body = init?.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('model')).toBe('openai/whisper-large-v3');
    expect(body.get('language')).toBe('en');
    expect(body.get('response_format')).toBe('verbose_json');
    expect(body.get('timestamp_granularities[]')).toBe('segment');
    expect(body.get('file')).toMatchObject({ name: 'audio.mp3', type: 'audio/mpeg' });
  });

  it('uses an API key directly without invoking BWS', async () => {
    const runBws = vi.fn();

    await transcribeWithDeepInfra('/tmp/audio.mp3', undefined, undefined, {
      env: { DEEPINFRA_API_KEY: 'test-api-key', DEEPINFRA_BWS_SECRET_ID: 'unused-id' },
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(successResponse()),
      openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      runBws,
    });

    expect(runBws).not.toHaveBeenCalled();
  });

  it('reads a BWS secret only through the trusted absolute command', async () => {
    const runBws = vi.fn(async () => ({ stdout: JSON.stringify({ value: 'test-only-bws-key' }) }));
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(successResponse());

    await transcribeWithDeepInfra('/tmp/audio.mp3', undefined, undefined, {
      env: { DEEPINFRA_BWS_SECRET_ID: 'deepinfra-secret-id' },
      fetch,
      openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      runBws,
    });

    expect(runBws).toHaveBeenCalledExactlyOnceWith(
      '/home/austin/.hermes/bin/bws',
      ['secret', 'get', 'deepinfra-secret-id', '--output', 'json'],
      { timeout: 15_000, maxBuffer: 64 * 1024 }
    );
    expect(new Headers(fetch.mock.calls[0]![1]?.headers).get('authorization')).toBe(
      'Bearer test-only-bws-key'
    );
  });

  it('classifies rate limits as sanitized retryable provider failures', async () => {
    const secret = 'never-return-this';

    await expect(
      transcribeWithDeepInfra('/private/jobs/123/audio.mp3', undefined, undefined, {
        env: { DEEPINFRA_API_KEY: secret },
        fetch: vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValue(new Response(`Authorization: Bearer ${secret} /private/jobs/123`, { status: 429 })),
        openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      })
    ).rejects.toMatchObject({
      name: 'ProviderUnavailableError',
      code: 'provider_unavailable',
      provider: 'deepinfra',
      reason: 'rate limited',
      retryable: true,
      message: 'deepinfra transcription provider is unavailable: rate limited',
    } satisfies Partial<ProviderUnavailableError>);
  });

  it('classifies authentication failures as sanitized terminal provider failures', async () => {
    const secret = 'never-return-this';

    await expect(
      transcribeWithDeepInfra('/private/jobs/123/audio.mp3', undefined, undefined, {
        env: { DEEPINFRA_API_KEY: secret },
        fetch: vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValue(new Response(`Authorization: Bearer ${secret} /private/jobs/123`, { status: 401 })),
        openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      })
    ).rejects.toMatchObject({
      name: 'ProviderTerminalError',
      code: 'provider_terminal',
      provider: 'deepinfra',
      reason: 'authentication failed',
      retryable: false,
      message: 'deepinfra transcription provider failed: authentication failed',
    } satisfies Partial<ProviderTerminalError>);
  });

  it('classifies a SyntaxError while reading successful JSON as a sanitized terminal provider failure', async () => {
    const response = {
      ok: true,
      json: async () => {
        throw new SyntaxError('invalid JSON');
      },
    } as unknown as Response;

    await expect(
      transcribeWithDeepInfra('/private/jobs/123/audio.mp3', undefined, undefined, {
        env: { DEEPINFRA_API_KEY: 'test-api-key' },
        fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
        openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      })
    ).rejects.toMatchObject({
      name: 'ProviderTerminalError',
      code: 'provider_terminal',
      provider: 'deepinfra',
      reason: 'invalid transcription response',
      retryable: false,
    } satisfies Partial<ProviderTerminalError>);
  });

  it('classifies a response-body network failure as a sanitized retryable provider failure', async () => {
    const response = {
      ok: true,
      json: async () => {
        throw new TypeError('socket reset');
      },
    } as unknown as Response;

    await expect(
      transcribeWithDeepInfra('/private/jobs/123/audio.mp3', undefined, undefined, {
        env: { DEEPINFRA_API_KEY: 'test-api-key' },
        fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
        openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      })
    ).rejects.toMatchObject({
      name: 'ProviderUnavailableError',
      code: 'provider_unavailable',
      provider: 'deepinfra',
      reason: 'network unavailable',
      retryable: true,
    } satisfies Partial<ProviderUnavailableError>);
  });

  it('propagates an AbortError while reading the response body', async () => {
    const controller = new AbortController();
    const json = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => reject(new DOMException('The operation was aborted', 'AbortError')),
            { once: true }
          );
        })
    );
    const response = { ok: true, json } as unknown as Response;
    const transcription = transcribeWithDeepInfra('/tmp/audio.mp3', undefined, controller.signal, {
      env: { DEEPINFRA_API_KEY: 'test-api-key' },
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
      openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
    });

    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
    controller.abort();

    await expect(transcription).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('classifies a successful null JSON payload as a sanitized terminal provider failure', async () => {
    const response = { ok: true, json: async () => null } as Response;

    await expect(
      transcribeWithDeepInfra('/private/jobs/123/audio.mp3', undefined, undefined, {
        env: { DEEPINFRA_API_KEY: 'test-api-key' },
        fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
        openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      })
    ).rejects.toMatchObject({
      name: 'ProviderTerminalError',
      code: 'provider_terminal',
      provider: 'deepinfra',
      reason: 'invalid transcription response',
      retryable: false,
    } satisfies Partial<ProviderTerminalError>);
  });

  it.each([
    { start: -1, end: 1, text: 'negative start' },
    { start: 2, end: 1, text: 'backwards range' },
    { start: Number.POSITIVE_INFINITY, end: 1, text: 'infinite start' },
  ])('rejects invalid segment timestamps: %o', async (segment) => {
    const response = {
      ok: true,
      json: async () => ({ text: 'transcript', segments: [segment] }),
    } as Response;

    await expect(
      transcribeWithDeepInfra('/private/jobs/123/audio.mp3', undefined, undefined, {
        env: { DEEPINFRA_API_KEY: 'test-api-key' },
        fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
        openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
      })
    ).rejects.toMatchObject({
      name: 'ProviderTerminalError',
      code: 'provider_terminal',
      provider: 'deepinfra',
      reason: 'invalid transcription response',
      retryable: false,
    } satisfies Partial<ProviderTerminalError>);
  });

  it('propagates caller cancellation to the native fetch request', async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      })
    );
    const transcription = transcribeWithDeepInfra('/tmp/audio.mp3', undefined, controller.signal, {
      env: { DEEPINFRA_API_KEY: 'test-api-key' },
      fetch,
      openAudioFile: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
    });

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    controller.abort();

    await expect(transcription).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledOnce();
  });
});
