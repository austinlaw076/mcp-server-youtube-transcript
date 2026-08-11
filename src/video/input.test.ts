import { describe, expect, it } from 'vitest';
import { resolveAnalysisInput } from './input.js';

describe('analysis input resolver', () => {
  it('keeps direct media URLs remote', async () => {
    const resolved = await resolveAnalysisInput('https://cdn.example.com/demo.mp4');
    expect(resolved.kind).toBe('direct');
    expect(resolved.value).toBe('https://cdn.example.com/demo.mp4');
    await resolved.cleanup();
  });

  it('rejects unrelated hosts', async () => {
    await expect(resolveAnalysisInput('https://example.com/page')).rejects.toThrow(
      /direct media URLs|YouTube/
    );
  });

  it('rejects YouTube hostname impostors before yt-dlp is invoked', async () => {
    await expect(resolveAnalysisInput('https://youtube.com.attacker.example/watch?v=jNQXAC9IVRw')).rejects.toThrow(
      /direct media URLs|YouTube/
    );
  });
});
