import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { HttpConfig } from './config.js';
import { createTranscriptServer } from '../server.js';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const transcriberPath = path.join(projectRoot, 'scripts', 'transcribe.py');

export type ReadinessDeps = {
  access?: typeof access;
  execFile?: (file: string, args: string[], options: { timeout: number }) => Promise<unknown>;
  createServer?: typeof createTranscriptServer;
};

/** Checks dependencies that are required for every advertised local processing path. */
export async function checkRuntimePrerequisites(
  config: HttpConfig,
  deps: ReadinessDeps = {}
): Promise<boolean> {
  if (
    config.host !== '127.0.0.1' ||
    !config.proxyBearerToken ||
    !config.publicOrigin.startsWith('https://')
  ) {
    return false;
  }

  const checkAccess = deps.access ?? access;
  const run = deps.execFile ?? ((file, args, options) => execFileAsync(file, args, options));
  const createServer = deps.createServer ?? createTranscriptServer;
  try {
    createServer();
    await checkAccess(transcriberPath);
    await checkAccess(config.stateDir, constants.R_OK | constants.W_OK);
    await run('yt-dlp', ['--version'], { timeout: 15_000 });
    await run('ffmpeg', ['-version'], { timeout: 5_000 });
    await run(config.whisperPython, ['-c', 'import faster_whisper'], { timeout: 5_000 });
    return true;
  } catch {
    console.error('[remote-mcp] readiness check failed: required local runtime unavailable');
    return false;
  }
}
