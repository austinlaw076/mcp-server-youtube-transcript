import { Tool } from '@modelcontextprotocol/sdk/types.js';

const ACTUAL_TRANSCRIPT_SOURCES = [
  'youtube_subtitles',
  'groq_whisper',
  'deepinfra_whisper',
  'whisper',
  'mixed_whisper',
];

const JOB_STATUS_VALUES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];

export const TOOLS: Tool[] = [
  {
    name: 'get_transcript',
    description:
      'Extract transcript from a YouTube video URL or ID. Supports YouTube subtitles plus optional Groq/local Whisper fallbacks. Automatically falls back across caption languages when requested language is unavailable.',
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
        source: {
          type: 'string',
          enum: ['auto', 'youtube_subtitles', 'whisper', 'groq_whisper'],
          description:
            'auto (default): prefer YouTube subtitles, then Groq Whisper, then local faster-whisper only after SubtitleUnavailableError / typed Groq-unavailable; youtube_subtitles: captions only; whisper: local faster-whisper only; groq_whisper: Groq then local only on typed Groq-unavailable.',
          default: 'auto',
        },
      },
      required: ['url'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        meta: { type: 'string', description: 'Title | Author | Subs | Views | Date | source metadata' },
        content: { type: 'string' },
        source: { type: 'string', enum: ['youtube_subtitles', 'groq_whisper', 'whisper'] },
        engine: { type: 'string' },
        model: { type: ['string', 'null'] },
        language: { type: 'string' },
        applied_options: {
          type: 'object',
          properties: {
            lang: { type: 'boolean' },
            include_timestamps: { type: 'boolean' },
            strip_ads: { type: 'boolean' },
          },
        },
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
    name: 'start_transcription',
    description:
      'Start a transcript request. Tries YouTube captions synchronously, then queues the durable audio transcription chain only when captions are unavailable.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'YouTube video URL or ID',
        },
        lang: {
          type: 'string',
          description: 'Preferred transcript language code',
          default: 'en',
        },
        strategy: {
          type: 'string',
          enum: ['auto'],
          description: 'Try YouTube captions first, then queue audio transcription if unavailable',
          default: 'auto',
        },
      },
      required: ['url'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: JOB_STATUS_VALUES },
        poll_interval_seconds: { type: 'number' },
        content: { type: 'string' },
        source: { type: 'string', enum: ACTUAL_TRANSCRIPT_SOURCES },
      },
      required: ['status'],
    },
    annotations: {
      title: 'Start Transcription',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'get_transcription_status',
    description: 'Get sanitized lifecycle state for a durable transcription job.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', format: 'uuid', description: 'UUIDv4 transcription job id' },
      },
      required: ['job_id'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: JOB_STATUS_VALUES },
        poll_interval_seconds: { type: 'number' },
        error: { type: 'string' },
      },
      required: ['job_id', 'status'],
    },
    annotations: {
      title: 'Get Transcription Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_transcription_result',
    description: 'Return completed transcript text, or sanitized lifecycle state while unavailable.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', format: 'uuid', description: 'UUIDv4 transcription job id' },
      },
      required: ['job_id'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: JOB_STATUS_VALUES },
        poll_interval_seconds: { type: 'number' },
        error: { type: 'string' },
        content: { type: 'string' },
        source: { type: 'string', enum: ACTUAL_TRANSCRIPT_SOURCES },
        provider_chunk_counts: {
          type: 'object',
          additionalProperties: { type: 'number' },
        },
      },
      required: ['job_id', 'status'],
    },
    annotations: {
      title: 'Get Transcription Result',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'cancel_transcription',
    description: 'Idempotently cancel a queued or running transcription job.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', format: 'uuid', description: 'UUIDv4 transcription job id' },
      },
      required: ['job_id'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', format: 'uuid' },
        status: { type: 'string', enum: JOB_STATUS_VALUES },
        cancelled: { type: 'boolean' },
      },
      required: ['job_id', 'status', 'cancelled'],
    },
    annotations: {
      title: 'Cancel Transcription',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_video_info',
    description:
      'Get video metadata including title, description, uploader, duration, counts, channel, tags, thumbnail, and canonical URL from a YouTube video URL.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'YouTube video URL to inspect',
        },
      },
      required: ['url'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        meta: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['content'],
    },
    annotations: {
      title: 'Get Video Info',
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'analyze_video',
    description:
      'Analyze a video with TwelveLabs Pegasus. Accepts a publicly reachable direct media URL (.mp4/.mov/.webm) or a YouTube URL (downloaded and uploaded under controlled limits). Requires TWELVELABS_API_KEY or TWELVELABS_BWS_SECRET_ID. Uploaded assets may be retained by TwelveLabs.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'Direct media URL (.mp4/.mov/.webm) or YouTube watch/Shorts URL. YouTube inputs are downloaded locally then uploaded.',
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
        meta: { type: 'string', description: 'Model | finish reason | retention note' },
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
