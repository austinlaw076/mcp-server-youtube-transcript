import { describe, expect, it } from 'vitest';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { assertYouTubeUrl, mapYtDlpJson } from './metadata.js';

describe('video metadata adapter', () => {
  it('rejects invalid hosts before process execution', () => {
    expect(() => assertYouTubeUrl('https://example.com/watch?v=abcdefghijk')).toThrow(McpError);
    try {
      assertYouTubeUrl('not-a-url');
    } catch (error) {
      expect(error).toBeInstanceOf(McpError);
      expect((error as McpError).code).toBe(ErrorCode.InvalidParams);
    }
  });

  it('maps yt-dlp JSON fixture fields', () => {
    const info = mapYtDlpJson({
      title: 'Me at the zoo',
      description: 'desc',
      uploader: 'jawed',
      upload_date: '20050423',
      duration: 19,
      view_count: 100,
      like_count: 10,
      channel: 'jawed',
      tags: ['youtube'],
      thumbnail: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
      webpage_url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    });
    expect(info.title).toBe('Me at the zoo');
    expect(info.duration).toBe(19);
    expect(info.tags).toEqual(['youtube']);
    expect(info.webpage_url).toContain('jNQXAC9IVRw');
  });
});
