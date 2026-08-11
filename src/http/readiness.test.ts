import { describe, expect, it, vi } from 'vitest';
import { loadHttpConfig } from './config.js';
import { checkRuntimePrerequisites } from './readiness.js';

const config = loadHttpConfig({
  MCP_PROXY_BEARER_TOKEN: 'test-proxy-token',
  NODE_ENV: 'test',
  REMOTE_MCP_ALLOW_NONPROD: '1',
});

describe('runtime readiness', () => {
  it('requires config, transcriber, yt-dlp, and local Python runtime', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const checkAccess = vi.fn(async () => undefined);
    expect(await checkRuntimePrerequisites(config, { access: checkAccess, execFile: run })).toBe(true);
    expect(checkAccess).toHaveBeenCalledWith(config.stateDir, expect.any(Number));
    expect(run).toHaveBeenCalledWith('ffmpeg', ['-version'], expect.any(Object));
    expect(run).toHaveBeenCalledWith('yt-dlp', ['--version'], expect.any(Object));
    expect(run).toHaveBeenCalledWith('python3', ['-c', 'import faster_whisper'], expect.any(Object));
  });

  it('allows a bounded cold-start window for yt-dlp only', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }));

    expect(await checkRuntimePrerequisites(config, {
      access: async () => undefined,
      execFile: run,
    })).toBe(true);

    expect(run).toHaveBeenCalledWith('yt-dlp', ['--version'], { timeout: 15_000 });
    expect(run).toHaveBeenCalledWith('ffmpeg', ['-version'], { timeout: 5_000 });
    expect(run).toHaveBeenCalledWith('python3', ['-c', 'import faster_whisper'], { timeout: 5_000 });
  });

  it('returns false when a required runtime dependency is unavailable', async () => {
    expect(await checkRuntimePrerequisites(config, {
      access: async () => undefined,
      execFile: async () => { throw new Error('not found'); },
    })).toBe(false);
  });

  it('uses configured Python and fails readiness when faster-whisper cannot import', async () => {
    const run = vi.fn(async (_file: string, args: string[]) => {
      if (args[0] === '-c') throw new Error('ModuleNotFoundError');
      return { stdout: '', stderr: '' };
    });
    expect(await checkRuntimePrerequisites({ ...config, whisperPython: '/opt/whisper/bin/python' }, {
      access: async () => undefined, execFile: run,
    })).toBe(false);
    expect(run).toHaveBeenCalledWith('/opt/whisper/bin/python', ['-c', 'import faster_whisper'], expect.any(Object));
  });

  it('fails when local MCP server construction fails without connecting a transport', async () => {
    const createServer = vi.fn(() => { throw new Error('initialization failure'); });
    expect(await checkRuntimePrerequisites(config, {
      access: async () => undefined,
      execFile: async () => ({ stdout: '', stderr: '' }),
      createServer: createServer as typeof import('../server.js').createTranscriptServer,
    })).toBe(false);
    expect(createServer).toHaveBeenCalledOnce();
  });
});
