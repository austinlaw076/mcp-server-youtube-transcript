import { Tool } from '@modelcontextprotocol/sdk/types.js';

// Define tool configurations
export const TOOLS: Tool[] = [
  {
    name: 'get_transcript',
    description:
      "Extract transcript from a YouTube video URL or ID. Automatically falls back to available languages if requested language is not available.",
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'YouTube video URL or ID',
        },
        lang: {
          type: 'string',
          description:
            "Language code for transcript (e.g., 'ko', 'en'). Will fall back to available language if not found.",
          default: 'en',
        },
        include_timestamps: {
          type: 'boolean',
          description:
            "Include timestamps in output (e.g., '[0:05] text'). Useful for referencing specific moments. Default: false",
          default: false,
        },
        strip_ads: {
          type: 'boolean',
          description:
            "Filter out sponsored segments from transcript based on chapter markers (e.g., chapters marked as 'Werbung', 'Ad', 'Sponsor'). Default: true",
          default: true,
        },
      },
      required: ['url'],
    },
    // OutputSchema describes structuredContent format for Claude Code
    outputSchema: {
      type: 'object',
      properties: {
        meta: { type: 'string', description: 'Title | Author | Subs | Views | Date' },
        content: { type: 'string' },
      },
      required: ['content'],
    },
    annotations: {
      title: 'Get Transcript',
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'analyze_video',
    description:
      'Analyze a video with TwelveLabs Pegasus (video-understanding model) to generate a summary or answer a question. Unlike get_transcript, this reasons over what is shown on screen, so it works for videos with little or no speech. Requires a TWELVELABS_API_KEY and a publicly reachable direct video URL (e.g. .mp4/.mov/.webm); a YouTube watch page URL is NOT a direct media file and will not work.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'Publicly reachable direct video URL (e.g. an .mp4/.mov/.webm link or pre-signed URL). Not a YouTube watch page.',
        },
        prompt: {
          type: 'string',
          description:
            "Instruction or question for the model (e.g. 'Summarize this video in 3 sentences' or 'What products are shown?'). Default: a general summary.",
          default: 'Summarize this video, highlighting the main topic, key events, and conclusion.',
        },
        model: {
          type: 'string',
          enum: ['pegasus1.2', 'pegasus1.5'],
          description: 'Pegasus model to use. Default: pegasus1.2',
          default: 'pegasus1.2',
        },
        max_tokens: {
          type: 'number',
          description: 'Maximum response length in tokens (2-4096 for pegasus1.2). Default: 2048',
          default: 2048,
        },
      },
      required: ['url'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        meta: { type: 'string', description: 'Model | finish reason' },
        content: { type: 'string', description: 'Generated analysis text' },
      },
      required: ['content'],
    },
    annotations: {
      title: 'Analyze Video (TwelveLabs Pegasus)',
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
];
