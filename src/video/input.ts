import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { normalizeYouTubeInput } from './youtube.js';

const execFileAsync = promisify(execFile);
const MAX_ANALYSIS_DURATION_SECONDS = 2 * 60 * 60;
const MAX_ANALYSIS_FILE_BYTES = 200 * 1024 * 1024;
const ANALYSIS_TIMEOUT_MS = 15 * 60 * 1000;

const DIRECT_MEDIA = /\.(mp4|mov|webm)(\?.*)?$/i;

function isForbiddenIpv4(parts: number[]): boolean {
  const [first, second] = parts;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224 ||
    (first === 255 && second === 255)
  );
}

function isForbiddenIpv6(address: string): boolean {
  const compact = address.toLowerCase();
  if (compact === '::' || compact === '::1' || compact.startsWith('ff')) return true;
  const firstHextet = Number.parseInt(compact.split(':')[0] ?? '', 16);
  if (
    (firstHextet & 0xfe00) === 0xfc00 ||
    (firstHextet & 0xffc0) === 0xfe80 ||
    (firstHextet & 0xffc0) === 0xfec0
  ) return true;

  const halves = compact.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    .map((group) => Number.parseInt(group || '0', 16));
  const isIpv4Mapped = groups.length === 8 && groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  const isIpv4Compatible = groups.length === 8 && groups.slice(0, 6).every((group) => group === 0);
  if (!isIpv4Mapped && !isIpv4Compatible) return false;
  return isForbiddenIpv4([
    (groups[6]! >> 8) & 0xff,
    groups[6]! & 0xff,
    (groups[7]! >> 8) & 0xff,
    groups[7]! & 0xff,
  ]);
}

export function assertPublicHttpsMediaUrl(parsed: URL): void {
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  const family = isIP(hostname);
  const forbidden =
    parsed.protocol !== 'https:' ||
    Boolean(parsed.username || parsed.password) ||
    (hostname === 'localhost' || hostname.endsWith('.localhost')) ||
    (family === 4 && isForbiddenIpv4(hostname.split('.').map(Number))) ||
    (family === 6 && isForbiddenIpv6(hostname));
  if (forbidden) {
    throw new McpError(ErrorCode.InvalidParams, 'Direct media URL must be a public HTTPS URL');
  }
}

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

  if (DIRECT_MEDIA.test(parsed.pathname)) {
    assertPublicHttpsMediaUrl(parsed);
    return {
      kind: 'direct',
      value: url,
      cleanup: async () => undefined,
    };
  }

  let watchUrl: string;
  try {
    watchUrl = normalizeYouTubeInput(url).watchUrl;
  } catch {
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
      ['--ignore-config', '--no-playlist', '--dump-single-json', watchUrl],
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
        watchUrl,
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
