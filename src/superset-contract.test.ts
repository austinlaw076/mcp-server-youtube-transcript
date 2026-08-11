import { describe, expect, it } from 'vitest';
import { TOOLS } from './tools/contracts.js';

describe('superset tool contract snapshot', () => {
  it('exposes exactly three tools with source enum and annotations', () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      'get_transcript',
      'get_video_info',
      'analyze_video',
    ]);

    const transcript = TOOLS.find((t) => t.name === 'get_transcript')!;
    const source = (transcript.inputSchema as any).properties.source;
    expect(source.enum).toEqual(['auto', 'youtube_subtitles', 'whisper', 'groq_whisper']);
    expect(transcript.inputSchema.required).toEqual(['url']);
    expect(transcript.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });

    const info = TOOLS.find((t) => t.name === 'get_video_info')!;
    expect(info.inputSchema.required).toEqual(['url']);
    expect(info.annotations?.readOnlyHint).toBe(true);

    const analyze = TOOLS.find((t) => t.name === 'analyze_video')!;
    expect(analyze.inputSchema.required).toEqual(['url']);
    expect(analyze.annotations?.openWorldHint).toBe(true);

    expect({
      tools: TOOLS.map((t) => ({
        name: t.name,
        required: t.inputSchema.required,
        sourceEnum: (t.inputSchema as any).properties?.source?.enum ?? null,
        annotations: t.annotations,
      })),
      actualSources: ['youtube_subtitles', 'groq_whisper', 'whisper'],
      scopesPlanned: {
        get_transcript: 'transcript:read',
        get_video_info: 'transcript:read',
        analyze_video: 'video:analyze',
      },
    }).toMatchSnapshot();
  });
});
