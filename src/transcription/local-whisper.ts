import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioTranscriptResult } from './types.js';

const execFileAsync = promisify(execFile);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_TRANSCRIBER = path.join(PROJECT_ROOT, 'scripts/transcribe.py');
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

export type LocalWhisperDeps = {
  pythonBin?: string;
  transcriberPath?: string;
  timeoutMs?: number;
  execFile?: typeof execFileAsync;
};

export async function transcribeWithLocalWhisper(
  audioFile: string,
  language: string | undefined,
  deps: LocalWhisperDeps = {}
): Promise<AudioTranscriptResult> {
  const run = deps.execFile ?? execFileAsync;
  const args = [deps.transcriberPath ?? DEFAULT_TRANSCRIBER, '--audio', audioFile];
  if (language) args.push('--language', language);
  const { stdout } = await run(process.env.WHISPER_PYTHON ?? deps.pythonBin ?? 'python3', args, {
    timeout: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
  });
  const result = JSON.parse(stdout) as AudioTranscriptResult;
  if (result.engine !== 'faster-whisper' || !result.text) {
    throw new Error('Local Whisper returned an invalid transcription result');
  }
  return {
    ...result,
    source: 'whisper',
  };
}
