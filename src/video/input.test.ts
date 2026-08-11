import { describe, expect, it } from 'vitest';
import { resolveAnalysisInput } from './input.js';

describe('analysis input resolver', () => {
  it('keeps direct media URLs remote', async () => {
    const resolved = await resolveAnalysisInput('https://cdn.example.com/demo.mp4');
    expect(resolved.kind).toBe('direct');
    expect(resolved.value).toBe('https://cdn.example.com/demo.mp4');
    await resolved.cleanup();
  });

  it('accepts only public HTTPS direct media URLs without credentials', async () => {
    for (const url of [
      'https://cdn.example.com/demo.mp4',
      'https://203.0.113.10/demo.mov',
      'https://[2001:db8::10]/demo.webm',
      'https://CDN.EXAMPLE.COM../demo.mp4',
    ]) {
      const resolved = await resolveAnalysisInput(url);
      expect(resolved).toMatchObject({ kind: 'direct', value: url });
      await resolved.cleanup();
    }
    for (const url of [
      'http://cdn.example.com/demo.mp4',
      'https://user:pass@cdn.example.com/demo.mp4',
      'https://localhost/demo.mp4',
      'https://localhost./demo.mp4',
      'https://LOCALHOST./demo.mp4',
      'https://a.localhost/demo.mp4',
      'https://a.localhost./demo.mp4',
      'https://user:pass@localhost./demo.mp4',
      'https://user:pass@LOCALHOST./demo.mp4',
      'https://user:pass@a.localhost/demo.mp4',
      'https://user:pass@a.localhost./demo.mp4',
      'https://127.0.0.1/demo.mp4',
      'https://10.0.0.1/demo.mp4',
      'https://172.16.0.1/demo.mp4',
      'https://192.168.0.1/demo.mp4',
      'https://169.254.1.1/demo.mp4',
      'https://0.0.0.0/demo.mp4',
      'https://224.0.0.1/demo.mp4',
      'https://[::1]/demo.mp4',
      'https://[fc00::1]/demo.mp4',
      'https://[fe80::1]/demo.mp4',
      'https://[ff02::1]/demo.mp4',
      'https://[::ffff:127.0.0.1]/demo.mp4',
      'https://[::127.0.0.1]/demo.mp4',
    ]) {
      await expect(resolveAnalysisInput(url)).rejects.toThrow('Direct media URL must be a public HTTPS URL');
    }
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
