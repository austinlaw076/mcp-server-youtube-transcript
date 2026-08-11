import {
  CallToolResult,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { AdChapter, CaptionTrack, getSubtitles } from '../youtube-fetcher.js';
import { analyzeVideo, AnalyzeOptions, AnalyzeResult, PegasusModel } from '../twelvelabs-analyzer.js';
import { getVideoInfo, VideoInfo } from '../video/metadata.js';
import { resolveAnalysisInput } from '../video/input.js';
import { normalizeYouTubeInput } from '../video/youtube.js';
import { transcribe } from '../transcription/pipeline.js';
import {
  SourceMode,
  SubtitleUnavailableError,
  TranscriptResult,
} from '../transcription/types.js';
import { authorizeTool, InsufficientScopeError } from '../auth/authorize-tool.js';
import type { Semaphore } from '../runtime/concurrency.js';

interface TranscriptLine {
  text: string;
  start: number;
  dur: number;
}

export type ToolCallContext = {
  auth?: {
    subject?: string;
    scopes?: string[];
  };
};

export type ToolDependencies = {
  getSubtitles?: typeof getSubtitles;
  analyzeVideo?: (options: AnalyzeOptions) => Promise<AnalyzeResult>;
  getVideoInfo?: (url: string) => Promise<VideoInfo>;
  resolveAnalysisInput?: typeof resolveAnalysisInput;
  transcribe?: typeof transcribe;
  getAuth?: () => AuthInfo | undefined;
  semaphores?: {
    transcript: Semaphore;
    analysis: Semaphore;
  };
};

export class YouTubeTranscriptExtractor {
  constructor(private readonly deps: ToolDependencies = {}) {}

  extractYoutubeId(input: string): string {
    return normalizeYouTubeInput(input).videoId;
  }

  formatTranscript(transcript: TranscriptLine[], includeTimestamps: boolean): string {
    if (includeTimestamps) {
      return transcript
        .map((line) => {
          const totalSeconds = Math.floor(line.start);
          const hours = Math.floor(totalSeconds / 3600);
          const mins = Math.floor((totalSeconds % 3600) / 60);
          const secs = totalSeconds % 60;
          const timestamp =
            hours > 0
              ? `[${hours}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}]`
              : `[${mins}:${secs.toString().padStart(2, '0')}]`;
          return `${timestamp} ${line.text.trim()}`;
        })
        .filter((text) => text.length > 0)
        .join('\n');
    }
    return transcript
      .map((line) => line.text.trim())
      .filter((text) => text.length > 0)
      .join(' ');
  }

  async fetchSubtitleTranscript(
    videoId: string,
    lang: string,
    includeTimestamps: boolean,
    stripAds: boolean
  ): Promise<{
    text: string;
    actualLang: string;
    availableLanguages: string[];
    adsStripped: number;
    adChaptersFound: number;
    metadata: {
      title: string;
      author: string;
      subscriberCount: string;
      viewCount: string;
      publishDate: string;
    };
  }> {
    try {
      const fetchSubtitles = this.deps.getSubtitles ?? getSubtitles;
      const result = await fetchSubtitles({
        videoID: videoId,
        lang,
        enableFallback: true,
      });

      let lines = result.lines;
      let adsStripped = 0;

      if (stripAds && result.adChapters.length > 0) {
        const originalCount = lines.length;
        lines = lines.filter((line) => {
          const lineStartMs = line.start * 1000;
          return !result.adChapters.some(
            (ad: AdChapter) => lineStartMs >= ad.startMs && lineStartMs < ad.endMs
          );
        });
        adsStripped = originalCount - lines.length;
        if (adsStripped > 0) {
          console.log(
            `[youtube-transcript] Filtered ${adsStripped} lines from ${result.adChapters.length} ad chapter(s): ${result.adChapters.map((a: AdChapter) => a.title).join(', ')}`
          );
        }
      }

      if (!lines.length) {
        throw new SubtitleUnavailableError('YouTube subtitle tracks produced no caption lines');
      }

      return {
        text: this.formatTranscript(lines, includeTimestamps),
        actualLang: result.actualLang,
        availableLanguages: result.availableLanguages.map((t: CaptionTrack) => t.languageCode),
        adsStripped,
        adChaptersFound: result.adChapters.length,
        metadata: result.metadata,
      };
    } catch (error) {
      if (error instanceof SubtitleUnavailableError) throw error;
      const message = (error as Error).message ?? String(error);
      const lower = message.toLowerCase();
      if (
        lower.includes('could not find') ||
        lower.includes('no caption') ||
        lower.includes('no transcript') ||
        lower.includes('subtitles are disabled') ||
        lower.includes('not available')
      ) {
        throw new SubtitleUnavailableError('No subtitles are available for this video');
      }
      console.error('[youtube-transcript] subtitle retrieval failed');
      throw new McpError(ErrorCode.InternalError, 'Transcript retrieval is temporarily unavailable');
    }
  }
}

export async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  context: ToolCallContext = {},
  deps: ToolDependencies = {}
): Promise<CallToolResult> {
  const authInfo = context.auth
    ? ({
        token: 'context',
        clientId: context.auth.subject ?? 'unknown',
        scopes: context.auth.scopes ?? [],
      } satisfies AuthInfo)
    : deps.getAuth?.();

  try {
    authorizeTool(name, authInfo);
  } catch (error) {
    if (error instanceof InsufficientScopeError) {
      throw new McpError(ErrorCode.InvalidRequest, error.message);
    }
    throw error;
  }

  const extractor = new YouTubeTranscriptExtractor(deps);
  const analyze = deps.analyzeVideo ?? analyzeVideo;
  const info = deps.getVideoInfo ?? getVideoInfo;
  const resolveInput = deps.resolveAnalysisInput ?? resolveAnalysisInput;
  const runTranscribe = deps.transcribe ?? transcribe;

  switch (name) {
    case 'get_transcript': {
      const release = deps.semaphores?.transcript.tryAcquire();
      if (deps.semaphores && !release) {
        throw new McpError(ErrorCode.InternalError, 'Transcript concurrency limit reached; retry later');
      }
      try {
        return await handleGetTranscript(args, extractor, runTranscribe);
      } finally {
        release?.();
      }
    }
    case 'get_video_info': {
      const release = deps.semaphores?.transcript.tryAcquire();
      if (deps.semaphores && !release) {
        throw new McpError(ErrorCode.InternalError, 'Transcript concurrency limit reached; retry later');
      }
      try {
        return await handleGetVideoInfo(args, extractor, info);
      } finally {
        release?.();
      }
    }
    case 'analyze_video': {
      const release = deps.semaphores?.analysis.tryAcquire();
      if (deps.semaphores && !release) {
        throw new McpError(ErrorCode.InternalError, 'Analysis concurrency limit reached; retry later');
      }
      try {
        return await handleAnalyzeVideo(args, analyze, resolveInput);
      } finally {
        release?.();
      }
    }
    default:
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  }
}

async function handleGetTranscript(
  args: Record<string, unknown>,
  extractor: YouTubeTranscriptExtractor,
  runTranscribe: typeof transcribe
): Promise<CallToolResult> {
  const {
    url: input,
    lang = 'en',
    include_timestamps = false,
    strip_ads = true,
    source = 'auto',
  } = args as {
    url?: unknown;
    lang?: unknown;
    include_timestamps?: unknown;
    strip_ads?: unknown;
    source?: unknown;
  };

  if (!input || typeof input !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'URL parameter is required and must be a string');
  }
  if (lang && typeof lang !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'Language code must be a string');
  }
  if (
    source !== 'auto' &&
    source !== 'youtube_subtitles' &&
    source !== 'whisper' &&
    source !== 'groq_whisper'
  ) {
    throw new McpError(
      ErrorCode.InvalidParams,
      'source must be auto, youtube_subtitles, groq_whisper, or whisper'
    );
  }

  try {
    const { videoId, watchUrl } = normalizeYouTubeInput(input);
    console.log(
      `Processing transcript for video: ${videoId}, lang: ${lang}, timestamps: ${include_timestamps}, strip_ads: ${strip_ads}, source: ${source}`
    );

    const result: TranscriptResult = await runTranscribe(
      {
        url: watchUrl,
        videoId,
        source: source as SourceMode,
        lang: lang as string,
        includeTimestamps: Boolean(include_timestamps),
        stripAds: strip_ads !== false,
      },
      {
        fetchSubtitles: async (options) => {
          const subtitle = await extractor.fetchSubtitleTranscript(
            options.videoId,
            options.lang ?? 'en',
            Boolean(options.includeTimestamps),
            options.stripAds !== false
          );
          let text = subtitle.text;
          if (subtitle.actualLang !== (options.lang ?? 'en')) {
            text = `[Note: Requested language '${options.lang ?? 'en'}' not available. Using '${subtitle.actualLang}'. Available: ${subtitle.availableLanguages.join(', ')}]\n\n${text}`;
          }
          if (subtitle.adsStripped > 0) {
            text = `[Note: ${subtitle.adsStripped} sponsored segment lines filtered out based on chapter markers]\n\n${text}`;
          } else if (options.stripAds !== false && subtitle.adChaptersFound === 0) {
            text +=
              '\n\n[Note: No chapter markers found. If summarizing, please exclude any sponsored segments or ads from the summary.]';
          }
          return {
            text,
            language: subtitle.actualLang,
            applied_options: {
              lang: true,
              include_timestamps: Boolean(options.includeTimestamps),
              strip_ads: options.stripAds !== false,
            },
          };
        },
      }
    );

    const metaBits = [
      `source=${result.source}`,
      `engine=${result.engine}`,
      result.model ? `model=${result.model}` : null,
      `lang=${result.language}`,
    ].filter(Boolean);

    return {
      content: [
        { type: 'text' as const, text: result.text },
        {
          type: 'text' as const,
          text: JSON.stringify({
            source: result.source,
            engine: result.engine,
            model: result.model,
            language: result.language,
            language_probability: result.language_probability,
            applied_options: result.applied_options,
          }),
        },
      ],
      structuredContent: {
        meta: metaBits.join(' | '),
        content: result.text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' '),
        source: result.source,
        engine: result.engine,
        model: result.model,
        language: result.language,
        applied_options: result.applied_options,
      },
    };
  } catch (error) {
    console.error('[youtube-transcript] processing failed');
    if (error instanceof McpError) throw error;
    if (error instanceof SubtitleUnavailableError) {
      throw new McpError(ErrorCode.InvalidParams, 'No subtitles are available for this video');
    }
    throw new McpError(ErrorCode.InternalError, 'Transcript processing is temporarily unavailable');
  }
}

async function handleGetVideoInfo(
  args: Record<string, unknown>,
  extractor: YouTubeTranscriptExtractor,
  info: (url: string) => Promise<VideoInfo>
): Promise<CallToolResult> {
  const { url: input } = args as { url?: unknown };
  if (!input || typeof input !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'URL parameter is required and must be a string');
  }
  try {
    const { watchUrl } = normalizeYouTubeInput(input);
    const videoInfo = await info(watchUrl);
    const text = JSON.stringify(videoInfo, null, 2);
    return {
      content: [{ type: 'text' as const, text }],
      structuredContent: {
        meta: `${videoInfo.title} | ${videoInfo.uploader}`,
        content: text,
        ...videoInfo,
      },
    };
  } catch (error) {
    if (error instanceof McpError) throw error;
    console.error('[youtube-transcript] video metadata retrieval failed');
    throw new McpError(ErrorCode.InternalError, 'Video information is temporarily unavailable');
  }
}

async function handleAnalyzeVideo(
  args: Record<string, unknown>,
  analyze: (options: AnalyzeOptions) => Promise<AnalyzeResult>,
  resolveInput: typeof resolveAnalysisInput
): Promise<CallToolResult> {
  const {
    url: input,
    prompt = 'Summarize this video, highlighting the main topic, key events, and conclusion.',
    model = 'pegasus1.2',
    max_tokens = 2048,
  } = args as {
    url?: unknown;
    prompt?: unknown;
    model?: unknown;
    max_tokens?: unknown;
  };

  if (!input || typeof input !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'URL parameter is required and must be a string');
  }
  if (typeof prompt !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'Prompt must be a string');
  }
  if (model !== 'pegasus1.2' && model !== 'pegasus1.5') {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid model '${model}'. Must be 'pegasus1.2' or 'pegasus1.5'.`
    );
  }
  if (
    typeof max_tokens !== 'number' ||
    !Number.isFinite(max_tokens) ||
    !Number.isInteger(max_tokens) ||
    max_tokens < 2 ||
    max_tokens > 4096
  ) {
    throw new McpError(ErrorCode.InvalidParams, 'max_tokens must be a finite integer from 2 to 4096');
  }

  let resolved: Awaited<ReturnType<typeof resolveAnalysisInput>>;
  try {
    resolved = await resolveInput(input);
  } catch (error) {
    console.error('[youtube-transcript] video input resolution failed');
    if (error instanceof McpError) throw error;
    throw new McpError(ErrorCode.InternalError, 'Video analysis is temporarily unavailable');
  }

  try {
    console.log(`[youtube-transcript] video analysis started (${resolved.kind})`);
    const analyzeUrl =
      resolved.kind === 'direct' ? resolved.value : `file://${resolved.value}`;
    const result = await analyze({
      url: analyzeUrl,
      prompt,
      model: model as PegasusModel,
      maxTokens: max_tokens,
      localFilePath: resolved.kind === 'upload' ? resolved.value : undefined,
    });
    console.log('[youtube-transcript] video analysis complete');
    const retention =
      'TwelveLabs may retain uploaded assets according to your TwelveLabs account policy.';
    return {
      content: [
        { type: 'text' as const, text: result.text },
        {
          type: 'text' as const,
          text: JSON.stringify({
            provider: 'twelvelabs',
            model: result.model,
            finish_reason: result.finishReason,
            input_kind: resolved.kind,
            asset_retention: retention,
            asset_id: result.assetId,
            task_id: result.taskId,
          }),
        },
      ],
      structuredContent: {
        meta: `${result.model}${result.finishReason ? ` | ${result.finishReason}` : ''} | ${retention}`,
        content: result.text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' '),
      },
    };
  } catch (error) {
    console.error('[youtube-transcript] video analysis failed');
    throw new McpError(ErrorCode.InternalError, 'Video analysis is temporarily unavailable');
  } finally {
    try {
      await resolved.cleanup();
    } catch {
      console.error('[youtube-transcript] video analysis cleanup failed');
    }
  }
}
