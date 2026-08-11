export type SourceMode = 'auto' | 'youtube_subtitles' | 'whisper' | 'groq_whisper';
export type ActualSource = 'youtube_subtitles' | 'groq_whisper' | 'whisper';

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
};

export type TranscribeOptions = {
  url: string;
  videoId: string;
  source?: SourceMode;
  lang?: string;
  includeTimestamps?: boolean;
  stripAds?: boolean;
};
