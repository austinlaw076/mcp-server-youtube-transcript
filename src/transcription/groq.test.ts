import { describe, expect, it, vi } from 'vitest';
import type Groq from 'groq-sdk';
import { transcribeWithGroq } from './groq.js';

describe('Groq transcription adapter', () => {
  it('requests provider segment timestamps and preserves them for chunk merging', async () => {
    const create = vi.fn(async () => ({
      text: 'first chunk transcript',
      segments: [{ start: 0, end: 1.2, text: 'first chunk transcript' }],
    }));
    const client = {
      audio: { transcriptions: { create } },
    } as unknown as Groq;

    const result = await transcribeWithGroq('/tmp/chunk.mp3', 'en', {
      getApiKey: async () => 'test-key',
      createClient: () => client,
    });

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      model: 'whisper-large-v3-turbo',
      language: 'en',
      response_format: 'verbose_json',
      timestamp_granularities: ['segment'],
    }));
    expect(result.segments).toEqual([
      { start: 0, end: 1.2, text: 'first chunk transcript' },
    ]);
  });

  it('does not retain a partial segment set when any provider timestamp is invalid', async () => {
    const client = {
      audio: { transcriptions: { create: vi.fn(async () => ({
        text: 'complete provider text',
        segments: [
          { start: 0, end: 1.2, text: 'valid part' },
          { start: 'unknown', end: 2, text: 'invalid timing' },
        ],
      })) } },
    } as unknown as Groq;

    const result = await transcribeWithGroq('/tmp/chunk.mp3', 'en', {
      getApiKey: async () => 'test-key',
      createClient: () => client,
    });

    expect(result.segments).toEqual([]);
  });
});
