import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

const VIDEO_ID = /^[A-Za-z0-9_-]{10,11}$/;

function invalidYouTubeInput(): McpError {
  return new McpError(ErrorCode.InvalidParams, 'Invalid YouTube URL or video ID');
}

export function isAllowedYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
}

export type NormalizedYouTubeInput = {
  videoId: string;
  watchUrl: string;
};

/**
 * Accept only a video ID or a URL on YouTube's canonical host boundary, then
 * produce the sole URL form permitted to reach downstream network commands.
 */
export function normalizeYouTubeInput(input: string): NormalizedYouTubeInput {
  if (!input || typeof input !== 'string') throw invalidYouTubeInput();

  if (VIDEO_ID.test(input)) {
    return { videoId: input, watchUrl: `https://www.youtube.com/watch?v=${input}` };
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw invalidYouTubeInput();
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username ||
    parsed.password ||
    !isAllowedYouTubeHost(parsed.hostname)
  ) {
    throw invalidYouTubeInput();
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  let videoId: string | null = null;
  if (host === 'youtu.be') {
    videoId = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (parsed.pathname === '/watch') {
    videoId = parsed.searchParams.get('v');
  } else if (parsed.pathname.startsWith('/shorts/')) {
    videoId = parsed.pathname.slice('/shorts/'.length).split('/')[0] ?? null;
  }

  if (!videoId || !VIDEO_ID.test(videoId)) throw invalidYouTubeInput();
  return { videoId, watchUrl: `https://www.youtube.com/watch?v=${videoId}` };
}
