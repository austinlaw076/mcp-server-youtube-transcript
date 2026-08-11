import {
  CallToolResult,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { AdChapter, CaptionTrack, getSubtitles } from '../youtube-fetcher.js';
import { analyzeVideo, AnalyzeOptions, AnalyzeResult, PegasusModel } from '../twelvelabs-analyzer.js';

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
};

export class YouTubeTranscriptExtractor {
  constructor(private readonly deps: ToolDependencies = {}) {}

  /**
   * Extracts YouTube video ID from various URL formats or direct ID input
   */
  extractYoutubeId(input: string): string {
    if (!input) {
      throw new McpError(ErrorCode.InvalidParams, 'YouTube URL or ID is required');
    }

    // Handle URL formats
    try {
      const url = new URL(input);
      if (url.hostname === 'youtu.be') {
        return url.pathname.slice(1);
      } else if (url.hostname.includes('youtube.com')) {
        // Handle Shorts URLs: /shorts/{id}
        if (url.pathname.startsWith('/shorts/')) {
          const id = url.pathname.slice(8); // Remove '/shorts/'
          if (!id) {
            throw new McpError(
              ErrorCode.InvalidParams,
              `Invalid YouTube Shorts URL: missing video ID`
            );
          }
          return id;
        }
        // Handle regular watch URLs: /watch?v={id}
        const videoId = url.searchParams.get('v');
        if (!videoId) {
          throw new McpError(ErrorCode.InvalidParams, `Invalid YouTube URL: ${input}`);
        }
        return videoId;
      }
    } catch (error) {
      // Not a URL, check if it's a direct video ID (10-11 URL-safe Base64 chars, may start with -)
      if (!/^-?[a-zA-Z0-9_-]{10,11}$/.test(input)) {
        throw new McpError(ErrorCode.InvalidParams, `Invalid YouTube video ID: ${input}`);
      }
      return input;
    }

    throw new McpError(ErrorCode.InvalidParams, `Could not extract video ID from: ${input}`);
  }

  /**
   * Retrieves transcript for a given video ID and language
   */
  async getTranscript(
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
        lang: lang,
        enableFallback: true,
      });

      let lines = result.lines;
      let adsStripped = 0;

      // Filter out lines that fall within ad chapters
      if (stripAds && result.adChapters.length > 0) {
        const originalCount = lines.length;
        lines = lines.filter((line) => {
          const lineStartMs = line.start * 1000;
          // Check if this line falls within any ad chapter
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

      return {
        text: this.formatTranscript(lines, includeTimestamps),
        actualLang: result.actualLang,
        availableLanguages: result.availableLanguages.map((t: CaptionTrack) => t.languageCode),
        adsStripped,
        adChaptersFound: result.adChapters.length,
        metadata: result.metadata,
      };
    } catch (error) {
      console.error('Failed to fetch transcript:', error);
      throw new McpError(
        ErrorCode.InternalError,
        `Failed to retrieve transcript: ${(error as Error).message}`
      );
    }
  }

  /**
   * Formats transcript lines into readable text
   */
  formatTranscript(transcript: TranscriptLine[], includeTimestamps: boolean): string {
    if (includeTimestamps) {
      return transcript
        .map((line) => {
          const totalSeconds = Math.floor(line.start);
          const hours = Math.floor(totalSeconds / 3600);
          const mins = Math.floor((totalSeconds % 3600) / 60);
          const secs = totalSeconds % 60;
          // Use h:mm:ss for videos > 1 hour, mm:ss otherwise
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
}

export async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  context: ToolCallContext = {},
  deps: ToolDependencies = {}
): Promise<CallToolResult> {
  void context;
  const extractor = new YouTubeTranscriptExtractor(deps);
  const analyze = deps.analyzeVideo ?? analyzeVideo;

  switch (name) {
    case 'get_transcript': {
      const {
        url: input,
        lang = 'en',
        include_timestamps = false,
        strip_ads = true,
      } = args as {
        url?: unknown;
        lang?: unknown;
        include_timestamps?: unknown;
        strip_ads?: unknown;
      };

      if (!input || typeof input !== 'string') {
        throw new McpError(
          ErrorCode.InvalidParams,
          'URL parameter is required and must be a string'
        );
      }

      if (lang && typeof lang !== 'string') {
        throw new McpError(ErrorCode.InvalidParams, 'Language code must be a string');
      }

      try {
        const videoId = extractor.extractYoutubeId(input);
        console.log(
          `Processing transcript for video: ${videoId}, lang: ${lang}, timestamps: ${include_timestamps}, strip_ads: ${strip_ads}`
        );

        const result = await extractor.getTranscript(
          videoId,
          lang as string,
          Boolean(include_timestamps),
          strip_ads !== false
        );
        console.log(
          `Successfully extracted transcript (${result.text.length} chars, lang: ${result.actualLang}, ads stripped: ${result.adsStripped})`
        );

        // Build transcript with notes
        let transcript = result.text;

        // Add language fallback notice if different from requested
        if (result.actualLang !== lang) {
          transcript = `[Note: Requested language '${lang}' not available. Using '${result.actualLang}'. Available: ${result.availableLanguages.join(', ')}]\n\n${transcript}`;
        }

        // Add ad filtering notice based on what happened
        if (result.adsStripped > 0) {
          // Ads were filtered by chapter markers
          transcript = `[Note: ${result.adsStripped} sponsored segment lines filtered out based on chapter markers]\n\n${transcript}`;
        } else if (strip_ads !== false && result.adChaptersFound === 0) {
          // No chapter markers found - add prompt hint as fallback
          transcript +=
            '\n\n[Note: No chapter markers found. If summarizing, please exclude any sponsored segments or ads from the summary.]';
        }

        // Claude Code v2.0.21+ needs structuredContent for proper display
        return {
          content: [
            {
              type: 'text' as const,
              text: transcript,
            },
          ],
          structuredContent: {
            meta: `${result.metadata.title} | ${result.metadata.author} | ${result.metadata.subscriberCount} subs | ${result.metadata.viewCount} views | ${result.metadata.publishDate}`,
            content: transcript.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' '),
          },
        };
      } catch (error) {
        console.error('Transcript extraction failed:', error);

        if (error instanceof McpError) {
          throw error;
        }

        throw new McpError(
          ErrorCode.InternalError,
          `Failed to process transcript: ${(error as Error).message}`
        );
      }
    }

    case 'analyze_video': {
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
        throw new McpError(
          ErrorCode.InvalidParams,
          'URL parameter is required and must be a string'
        );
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

      try {
        console.log(`Analyzing video with TwelveLabs ${model}: ${input}`);
        const result = await analyze({
          url: input,
          prompt,
          model: model as PegasusModel,
          maxTokens: typeof max_tokens === 'number' ? max_tokens : undefined,
        });
        console.log(
          `Analysis complete (${result.text.length} chars, finish: ${result.finishReason ?? 'n/a'})`
        );

        return {
          content: [
            {
              type: 'text' as const,
              text: result.text,
            },
          ],
          structuredContent: {
            meta: `${result.model}${result.finishReason ? ` | ${result.finishReason}` : ''}`,
            content: result.text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' '),
          },
        };
      } catch (error) {
        console.error('Video analysis failed:', error);

        if (error instanceof McpError) {
          throw error;
        }

        throw new McpError(
          ErrorCode.InternalError,
          `Failed to analyze video: ${(error as Error).message}`
        );
      }
    }

    default:
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  }
}
