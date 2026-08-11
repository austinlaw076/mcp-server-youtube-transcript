import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

const execFileAsync = promisify(execFile);

export type VideoInfo = {
  title: string;
  description: string;
  uploader: string;
  upload_date: string;
  duration: number;
  view_count: number;
  like_count: number;
  channel: string;
  tags: string[];
  thumbnail: string;
  webpage_url: string;
};

export function assertYouTubeUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid YouTube URL provided');
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const okHost = host === 'youtu.be' || host === 'youtube.com' || host === 'm.youtube.com';
  if (!okHost) {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid YouTube URL provided');
  }
}

export function mapYtDlpJson(raw: Record<string, unknown>): VideoInfo {
  return {
    title: String(raw.title ?? ''),
    description: String(raw.description ?? ''),
    uploader: String(raw.uploader ?? ''),
    upload_date: String(raw.upload_date ?? ''),
    duration: Number(raw.duration ?? 0),
    view_count: Number(raw.view_count ?? 0),
    like_count: Number(raw.like_count ?? 0),
    channel: String(raw.channel ?? ''),
    tags: Array.isArray(raw.tags) ? (raw.tags as string[]) : [],
    thumbnail: String(raw.thumbnail ?? ''),
    webpage_url: String(raw.webpage_url ?? ''),
  };
}

export async function getVideoInfo(url: string): Promise<VideoInfo> {
  assertYouTubeUrl(url);
  try {
    const { stdout } = await execFileAsync(
      'yt-dlp',
      ['--ignore-config', '--no-playlist', '--dump-single-json', url],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }
    );
    return mapYtDlpJson(JSON.parse(stdout) as Record<string, unknown>);
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new McpError(
      ErrorCode.InternalError,
      `Failed to extract video info: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
