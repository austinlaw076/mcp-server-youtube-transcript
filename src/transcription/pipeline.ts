import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ActualSource,
  GroqUnavailableError,
  SourceMode,
  SubtitleUnavailableError,
  TranscriptResult,
  TranscribeOptions,
} from './types.js';
import { transcribeWithGroq } from './groq.js';
import { transcribeWithLocalWhisper } from './local-whisper.js';

const execFileAsync = promisify(execFile);
const MAX_VIDEO_DURATION_SECONDS = 30 * 60;
const MINIMUM_FREE_TEMP_BYTES = 2 * 1024 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 15 * 60 * 1000;

export type SubtitleAdapterResult = {
  text: string;
  language: string;
  applied_options: TranscriptResult['applied_options'];
};

export type PipelineDeps = {
  fetchSubtitles?: (options: TranscribeOptions) => Promise<SubtitleAdapterResult>;
  downloadAudio?: (url: string) => Promise<{ audioPath: string; cleanup: () => Promise<void> }>;
  groq?: typeof transcribeWithGroq;
  localWhisper?: typeof transcribeWithLocalWhisper;
  now?: () => number;
};

let localWhisperInProgress = false;

async function defaultDownloadAudio(url: string): Promise<{ audioPath: string; cleanup: () => Promise<void> }> {
  const workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-transcript-mcp-'));
  const cleanup = async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  };
  try {
    const temporaryStorage = await fs.statfs(workdir);
    if (Number(temporaryStorage.bavail) * Number(temporaryStorage.bsize) < MINIMUM_FREE_TEMP_BYTES) {
      throw new Error('Insufficient temporary disk space for a Whisper transcription');
    }
    const { stdout: metadata } = await execFileAsync(
      'yt-dlp',
      ['--ignore-config', '--no-playlist', '--dump-single-json', url],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }
    );
    const duration = JSON.parse(metadata).duration;
    if (typeof duration !== 'number' || duration > MAX_VIDEO_DURATION_SECONDS) {
      throw new Error(`Video duration must not exceed ${MAX_VIDEO_DURATION_SECONDS / 60} minutes`);
    }
    await execFileAsync(
      'yt-dlp',
      [
        '--ignore-config',
        '--no-playlist',
        '--no-progress',
        '--extract-audio',
        '--audio-format',
        'mp3',
        '--max-filesize',
        '256M',
        '--output',
        path.join(workdir, 'audio.%(ext)s'),
        url,
      ],
      { timeout: TRANSCRIBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }
    );
    const downloaded = await fs.readdir(workdir);
    const audioFile = downloaded.find((file) => file.startsWith('audio.'));
    if (!audioFile) throw new Error('yt-dlp did not produce an audio file');
    return { audioPath: path.join(workdir, audioFile), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function withLocalWhisperLock<T>(fn: () => Promise<T>): Promise<T> {
  if (localWhisperInProgress) {
    throw new Error('A Whisper transcription is already running; retry after it completes');
  }
  localWhisperInProgress = true;
  try {
    return await fn();
  } finally {
    localWhisperInProgress = false;
  }
}

function audioAppliedOptions(lang?: string): TranscriptResult['applied_options'] {
  return {
    lang: Boolean(lang),
    include_timestamps: false,
    strip_ads: false,
  };
}

async function runAudioChain(
  options: TranscribeOptions,
  preferGroq: boolean,
  deps: PipelineDeps
): Promise<TranscriptResult> {
  const download = deps.downloadAudio ?? defaultDownloadAudio;
  const groq = deps.groq ?? transcribeWithGroq;
  const local = deps.localWhisper ?? transcribeWithLocalWhisper;
  const { audioPath, cleanup } = await download(options.url);
  try {
    if (preferGroq) {
      try {
        const result = await groq(audioPath, options.lang);
        return {
          text: result.text,
          source: 'groq_whisper',
          engine: result.engine,
          model: result.model,
          language: result.language,
          language_probability: result.language_probability,
          applied_options: audioAppliedOptions(options.lang),
        };
      } catch (error) {
        if (error instanceof GroqUnavailableError) {
          // only typed unavailable may fall back
        } else {
          throw error;
        }
      }
    }

    return await withLocalWhisperLock(async () => {
      const result = await local(audioPath, options.lang);
      return {
        text: result.text,
        source: 'whisper' satisfies ActualSource,
        engine: result.engine,
        model: result.model,
        language: result.language,
        language_probability: result.language_probability,
        applied_options: audioAppliedOptions(options.lang),
      };
    });
  } finally {
    await cleanup();
  }
}

export async function transcribe(
  options: TranscribeOptions,
  deps: PipelineDeps = {}
): Promise<TranscriptResult> {
  const source: SourceMode = options.source ?? 'auto';
  if (!['auto', 'youtube_subtitles', 'whisper', 'groq_whisper'].includes(source)) {
    throw new Error('source must be auto, youtube_subtitles, groq_whisper, or whisper');
  }

  if (source === 'whisper') {
    return runAudioChain(options, false, deps);
  }
  if (source === 'groq_whisper') {
    return runAudioChain(options, true, deps);
  }

  // auto | youtube_subtitles
  if (!deps.fetchSubtitles) {
    throw new Error('fetchSubtitles dependency is required for subtitle modes');
  }

  try {
    const subtitle = await deps.fetchSubtitles(options);
    return {
      text: subtitle.text,
      source: 'youtube_subtitles',
      engine: 'youtube-subtitles',
      model: null,
      language: subtitle.language,
      language_probability: 1,
      applied_options: subtitle.applied_options,
    };
  } catch (error) {
    if (error instanceof SubtitleUnavailableError) {
      if (source === 'youtube_subtitles') throw error;
      // auto only: enter groq then local on typed unavailable
      return runAudioChain(options, true, deps);
    }
    throw error;
  }
}

export function __resetLocalWhisperLockForTests(): void {
  localWhisperInProgress = false;
}
