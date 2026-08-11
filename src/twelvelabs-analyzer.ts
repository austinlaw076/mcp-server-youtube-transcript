import { createReadStream } from 'node:fs';
import { TwelveLabs } from 'twelvelabs-js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * Pegasus is TwelveLabs' video-understanding model.
 */

export type PegasusModel = 'pegasus1.2' | 'pegasus1.5';

export interface AnalyzeOptions {
  /**
   * Direct media URL, or file:// for local upload path. Prefer localFilePath for uploads.
   */
  url: string;
  prompt: string;
  model?: PegasusModel;
  maxTokens?: number;
  localFilePath?: string;
}

export interface AnalyzeResult {
  text: string;
  model: PegasusModel;
  finishReason?: string;
  assetId?: string;
  taskId?: string;
}

const DEFAULT_MODEL: PegasusModel = 'pegasus1.2';
const DEFAULT_MAX_TOKENS = 2048;
const execFileAsync = promisify(execFile);

async function getApiKey(): Promise<string> {
  if (process.env.TWELVELABS_API_KEY) return process.env.TWELVELABS_API_KEY;
  const secretId = process.env.TWELVELABS_BWS_SECRET_ID;
  if (!secretId) {
    throw new Error(
      'TWELVELABS_API_KEY / TWELVELABS_BWS_SECRET_ID is not set. Get a key at https://twelvelabs.io'
    );
  }
  const { stdout } = await execFileAsync(
    process.env.BWS_BIN ?? 'bws',
    ['secret', 'get', secretId, '--output', 'json'],
    { timeout: 15_000, maxBuffer: 64 * 1024 }
  );
  const secret = JSON.parse(stdout) as { value?: unknown };
  if (typeof secret.value !== 'string' || !secret.value) {
    throw new Error('BWS did not return a TwelveLabs API key');
  }
  return secret.value;
}

export async function analyzeVideo(options: AnalyzeOptions): Promise<AnalyzeResult> {
  const { url, prompt } = options;
  const model = options.model ?? DEFAULT_MODEL;
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;

  if (!url && !options.localFilePath) {
    throw new Error('A video URL is required for analysis.');
  }
  if (!prompt) {
    throw new Error('A prompt is required for analysis.');
  }

  const client = new TwelveLabs({ apiKey: await getApiKey() });

  if (options.localFilePath) {
    const asset = await client.assets.create({
      method: 'direct',
      file: createReadStream(options.localFilePath),
      filename: options.localFilePath.split('/').pop() ?? 'video.mp4',
    });
    if (!asset.id) throw new Error('TwelveLabs did not return an asset ID');

    // Wait for asset readiness with a bounded poll.
    const deadline = Date.now() + 15 * 60 * 1000;
    while (Date.now() < deadline) {
      const current = await client.assets.retrieve(asset.id);
      if (current.status === 'ready') break;
      if (current.status === 'failed') throw new Error('TwelveLabs rejected the uploaded video');
      await new Promise((r) => setTimeout(r, 5000));
    }

    const task = await client.analyzeAsync.tasks.create({
      video: { type: 'asset_id', assetId: asset.id },
      prompt,
      maxTokens,
      temperature: 0.2,
      modelName: model,
    } as any);

    if (!task.taskId) throw new Error('TwelveLabs did not return an analysis task ID');
    const taskDeadline = Date.now() + 15 * 60 * 1000;
    while (Date.now() < taskDeadline) {
      const current = await client.analyzeAsync.tasks.retrieve(task.taskId);
      if (current.status === 'ready' && current.result) {
        return {
          text: current.result.data,
          model,
          finishReason: current.result.finishReason,
          assetId: asset.id,
          taskId: task.taskId,
        };
      }
      if (current.status === 'failed') throw new Error('TwelveLabs analysis failed');
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error('TwelveLabs analysis timed out');
  }

  const response = await client.analyze({
    modelName: model,
    video: { type: 'url', url },
    prompt,
    maxTokens,
  });

  const text = response.data;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('TwelveLabs returned an empty analysis response.');
  }

  return {
    text,
    model,
    finishReason: response.finishReason,
  };
}
