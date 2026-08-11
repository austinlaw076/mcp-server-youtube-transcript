import { describe, expect, it } from 'vitest';
import { normalizeYouTubeInput } from './youtube.js';
import { assertYouTubeUrl } from './metadata.js';

describe('YouTube input boundary', () => {
  it('accepts canonical YouTube hosts and normalizes every accepted form', () => {
    for (const input of [
      'jNQXAC9IVRw',
      'https://youtu.be/jNQXAC9IVRw?t=1',
      'https://www.youtube.com/watch?v=jNQXAC9IVRw&feature=share',
      'https://m.youtube.com/shorts/jNQXAC9IVRw',
      'https://music.youtube.com/watch?v=jNQXAC9IVRw',
    ]) {
      expect(normalizeYouTubeInput(input)).toEqual({
        videoId: 'jNQXAC9IVRw',
        watchUrl: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      });
    }
  });

  it('rejects hostname impostors before a downstream process can run', () => {
    for (const input of [
      'https://youtube.com.attacker.example/watch?v=jNQXAC9IVRw',
      'https://notyoutube.com/watch?v=jNQXAC9IVRw',
      'https://youtu.be.attacker.example/jNQXAC9IVRw',
      'https://youtube.com.evil.test/shorts/jNQXAC9IVRw',
    ]) {
      expect(() => normalizeYouTubeInput(input)).toThrow('Invalid YouTube URL or video ID');
      expect(() => assertYouTubeUrl(input)).toThrow('Invalid YouTube URL provided');
    }
  });
});
