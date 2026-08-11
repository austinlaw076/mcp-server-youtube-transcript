export type SourceMode = 'auto' | 'youtube_subtitles' | 'whisper' | 'groq_whisper';
export type ActualSource =
  | 'youtube_subtitles'
  | 'groq_whisper'
  | 'deepinfra_whisper'
  | 'mixed_whisper'
  | 'whisper';

export class SubtitleUnavailableError extends Error {
  readonly code = 'subtitle_unavailable' as const;
  constructor(message = 'No YouTube subtitles are available') {
    super(message);
    this.name = 'SubtitleUnavailableError';
  }
}

/** Typed signal that Groq itself is unavailable (not 429/auth/timeout/parse). */
export class GroqUnavailableError extends Error {
  readonly code = 'groq_unavailable' as const;
  constructor(message = 'Groq Whisper is unavailable') {
    super(message);
    this.name = 'GroqUnavailableError';
  }
}

/** Typed signal that an audio transcription provider is temporarily unavailable. */
export class ProviderUnavailableError extends Error {
  readonly code = 'provider_unavailable' as const;

  constructor(
    readonly provider: string,
    readonly reason: string,
    readonly retryable = true
  ) {
    super(`${provider} transcription provider is unavailable: ${reason}`);
    this.name = 'ProviderUnavailableError';
  }
}

/** Typed signal that an audio transcription provider rejected a terminal request. */
export class ProviderTerminalError extends Error {
  readonly code = 'provider_terminal' as const;
  readonly retryable = false as const;

  constructor(
    readonly provider: string,
    readonly reason: string
  ) {
    super(`${provider} transcription provider failed: ${reason}`);
    this.name = 'ProviderTerminalError';
  }
}

export type TimestampedSegment = {
  start: number;
  end: number;
  text: string;
};

export type TranscriptResult = {
  text: string;
  source: ActualSource;
  engine: string;
  model: string | null;
  language: string;
  language_probability: number | null;
  applied_options: {
    lang: boolean;
    include_timestamps: boolean;
    strip_ads: boolean;
  };
};

export type AudioTranscriptResult = Omit<TranscriptResult, 'source' | 'applied_options'> & {
  source?: ActualSource;
  segments?: TimestampedSegment[];
};

export type AudioTranscriber = (
  audioFile: string,
  language: string | undefined,
  signal: AbortSignal
) => Promise<AudioTranscriptResult>;

export type TranscribeOptions = {
  url: string;
  videoId: string;
  source?: SourceMode;
  lang?: string;
  includeTimestamps?: boolean;
  stripAds?: boolean;
};
