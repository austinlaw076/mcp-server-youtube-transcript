import { describe, expect, it } from 'vitest';
import { TOOLS } from './tools/contracts.js';

describe('superset tool contract snapshot', () => {
  it('exposes the complete tool set with lifecycle schemas, sources, and annotations', () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      'get_transcript',
      'start_transcription',
      'get_transcription_status',
      'get_transcription_result',
      'cancel_transcription',
      'get_video_info',
      'analyze_video',
    ]);

    const transcript = TOOLS.find((t) => t.name === 'get_transcript')!;
    const source = (transcript.inputSchema as any).properties.source;
    expect(source.enum).toEqual(['auto', 'youtube_subtitles', 'whisper', 'groq_whisper']);
    expect(transcript.inputSchema.required).toEqual(['url']);
    expect(transcript.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });

    const start = TOOLS.find((t) => t.name === 'start_transcription')!;
    expect(start.inputSchema.required).toEqual(['url']);
    expect((start.inputSchema as any).properties.strategy.enum).toEqual(['auto']);
    expect(start.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true });

    for (const name of ['get_transcription_status', 'get_transcription_result']) {
      const tool = TOOLS.find((candidate) => candidate.name === name)!;
      expect(tool.inputSchema.required).toEqual(['job_id']);
      expect((tool.inputSchema as any).properties.job_id.format).toBe('uuid');
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    }

    const result = TOOLS.find((t) => t.name === 'get_transcription_result')!;
    expect((result.outputSchema as any).properties.source.enum).toContain('mixed_whisper');

    const cancel = TOOLS.find((t) => t.name === 'cancel_transcription')!;
    expect(cancel.inputSchema.required).toEqual(['job_id']);
    expect(cancel.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: false });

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
        resultSourceEnum: (t.outputSchema as any)?.properties?.source?.enum ?? null,
        annotations: t.annotations,
      })),
      actualSources: [
        'youtube_subtitles',
        'groq_whisper',
        'deepinfra_whisper',
        'whisper',
        'mixed_whisper',
      ],
      scopesPlanned: {
        get_transcript: 'transcript:read',
        start_transcription: 'transcript:read',
        get_transcription_status: 'transcript:read',
        get_transcription_result: 'transcript:read',
        cancel_transcription: 'transcript:read',
        get_video_info: 'transcript:read',
        analyze_video: 'video:analyze',
      },
    }).toMatchSnapshot();
  });
});
