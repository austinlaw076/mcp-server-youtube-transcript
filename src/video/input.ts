import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

const execFileAsync = promisify(execFile);
const MAX_ANALYSIS_DURATION_SECONDS = 2 * 60 * 60;
const MAX_ANALYSIS_FILE_BYTES = 200 * 1024 * 1024;
const ANALYSIS_TIMEOUT_MS = 15 * 60 * 1000;

const DIRECT_MEDIA = /\.(mp4|mov|webm)(\?.*)?$/i;

export type AnalysisInput =
  | { kind: 'direct'; value: string; cleanup: () => Promise<void> }
  | { kind: 'upload'; value: string; cleanup: () => Promise<void> };

export async function resolveAnalysisInput(url: string): Promise<AnalysisInput> {
  if (!url || typeof url !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'URL parameter is required and must be a string');
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid analysis URL');
  }

  if (DIRECT_MEDIA.test(parsed.pathname) || DIRECT_MEDIA.test(url)) {
    return {
      kind: 'direct',
      value: url,
      cleanup: async () => undefined,
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const isYouTube =
    host === 'youtu.be' || host === 'youtube.com' || host === 'm.youtube.com' || host.endsWith('.youtube.com');
  if (!isYouTube) {
    throw new McpError(
      ErrorCode.InvalidParams,
      'analyze_video accepts direct media URLs (.mp4/.mov/.webm) or YouTube URLs only'
    );
  }

  const workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'yt-video-analysis-mcp-'));
  const cleanup = async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  };
  try {
    const { stdout: metadata } = await execFileAsync(
      'yt-dlp',
      ['--ignore-config', '--no-playlist', '--dump-single-json', url],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }
    );
    const duration = JSON.parse(metadata).duration;
    if (typeof duration !== 'number' || duration > MAX_ANALYSIS_DURATION_SECONDS) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Video duration must not exceed ${MAX_ANALYSIS_DURATION_SECONDS / 60} minutes`
      );
    }
    await execFileAsync(
      'yt-dlp',
      [
        '--ignore-config',
        '--no-playlist',
        '--no-progress',
        '--format',
        'best[ext=mp4][height<=720]/best[height<=720]',
        '--max-filesize',
        '200M',
        '--output',
        path.join(workdir, 'video.%(ext)s'),
        url,
      ],
      { timeout: ANALYSIS_TIMEOUT_MS, maxBuffer: 1024 * 1024 }
    );
    const videoFile = (await fs.readdir(workdir)).find((file) => file.startsWith('video.'));
    if (!videoFile) throw new Error('yt-dlp did not produce a video file');
    const videoPath = path.join(workdir, videoFile);
    if ((await fs.stat(videoPath)).size > MAX_ANALYSIS_FILE_BYTES) {
      throw new McpError(ErrorCode.InvalidParams, 'Video exceeds TwelveLabs 200 MiB direct-upload limit');
    }
    return { kind: 'upload', value: videoPath, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
