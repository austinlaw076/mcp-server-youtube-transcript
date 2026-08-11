import { describe, expect, it, vi } from 'vitest';
import { loadHttpConfig } from './config.js';
import { checkRuntimePrerequisites } from './readiness.js';

const config = loadHttpConfig({
  AUTH0_ISSUER: 'https://example.auth0.com/',
  NODE_ENV: 'test',
  REMOTE_MCP_ALLOW_NONPROD: '1',
});

describe('runtime readiness', () => {
  it('requires config, transcriber, yt-dlp, and local Python runtime', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }));
    expect(await checkRuntimePrerequisites(config, { access: async () => undefined, execFile: run })).toBe(true);
    expect(run).toHaveBeenCalledWith('yt-dlp', ['--version'], expect.any(Object));
    expect(run).toHaveBeenCalledWith('python3', ['--version'], expect.any(Object));
  });

  it('returns false when a required runtime dependency is unavailable', async () => {
    expect(await checkRuntimePrerequisites(config, {
      access: async () => undefined,
      execFile: async () => { throw new Error('not found'); },
    })).toBe(false);
  });
});
