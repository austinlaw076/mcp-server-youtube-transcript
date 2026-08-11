#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { loadHttpConfig } from './http/config.js';
import { createHttpMcpApp } from './http/app.js';
import { checkRuntimePrerequisites } from './http/readiness.js';
import { listenLoopback } from './http/transport.js';
import { JobStore } from './jobs/store.js';
import { TranscriptionWorker, type TranscriptionWorkerOptions } from './jobs/worker.js';
import { transcribeAudioChain } from './transcription/pipeline.js';
import { getVideoInfo } from './video/metadata.js';
import type { HttpConfig } from './http/config.js';
import type { ToolDependencies } from './tools/handlers.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

type RuntimeJobStore = Pick<JobStore, 'initialize' | 'close' | 'create' | 'get' | 'listQueued' | 'transition' | 'cancel'>;
type RuntimeWorker = Pick<TranscriptionWorker, 'enqueue' | 'cancel'>;

type TranscriptionRuntime = {
  toolDeps: Pick<ToolDependencies, 'jobStore' | 'transcriptionWorker'>;
  close: () => Promise<void>;
};

type TranscriptionRuntimeDeps = {
  createStore?: (stateDir: string) => RuntimeJobStore;
  createWorker?: (options: TranscriptionWorkerOptions) => RuntimeWorker;
  cleanupExpired?: (stateDir: string) => Promise<void>;
  setInterval?: (callback: () => void, intervalMs: number) => ReturnType<typeof setInterval>;
  clearInterval?: (timer: ReturnType<typeof setInterval>) => void;
  getVideoInfo?: typeof getVideoInfo;
  transcribeAudioChain?: typeof transcribeAudioChain;
  env?: NodeJS.ProcessEnv;
};

/** Deletes expired terminal jobs independently of result reads. */
export async function cleanupExpiredTranscriptionJobs(stateDir: string): Promise<void> {
  const databasePath = join(stateDir, 'jobs.sqlite');
  if (!existsSync(databasePath)) return;
  const database = new DatabaseSync(databasePath);
  try {
    database.prepare(
      "DELETE FROM jobs WHERE status IN ('succeeded', 'failed', 'cancelled') AND updated_at <= ?",
    ).run(Date.now() - DAY_MS);
  } finally {
    database.close();
  }
}

/** Initializes exactly one durable transcription runtime for the HTTP service. */
export async function initializeTranscriptionRuntime(
  config: HttpConfig,
  deps: TranscriptionRuntimeDeps = {},
): Promise<TranscriptionRuntime> {
  const store = (deps.createStore ?? ((stateDir: string) => new JobStore({ stateDir })))(config.stateDir);
  await store.initialize();

  const env = deps.env ?? process.env;
  if (config.groqBwsSecretId && !env.GROQ_BWS_SECRET_ID) env.GROQ_BWS_SECRET_ID = config.groqBwsSecretId;
  if (config.deepinfraBwsSecretId && !env.DEEPINFRA_BWS_SECRET_ID) env.DEEPINFRA_BWS_SECRET_ID = config.deepinfraBwsSecretId;

  const readVideoInfo = deps.getVideoInfo ?? getVideoInfo;
  const runAudioChain = deps.transcribeAudioChain ?? transcribeAudioChain;
  const worker = (deps.createWorker ?? ((options: TranscriptionWorkerOptions) => new TranscriptionWorker(options)))({
    store,
    processJob: async (job, signal, reportProgress) => {
      const url = `https://www.youtube.com/watch?v=${encodeURIComponent(job.videoId)}`;
      const video = await readVideoInfo(url);
      return runAudioChain({
        url,
        videoId: job.videoId,
        source: 'auto',
        lang: job.language,
        durationSeconds: video.duration,
      }, { onProgress: reportProgress }, signal);
    },
  });
  for (const job of await store.listQueued()) worker.enqueue(job.id);

  const cleanupExpired = deps.cleanupExpired ?? cleanupExpiredTranscriptionJobs;
  const schedule = deps.setInterval ?? setInterval;
  const cancelSchedule = deps.clearInterval ?? clearInterval;
  const timer = schedule(() => {
    void cleanupExpired(config.stateDir).catch(() => {
      console.error('[remote-mcp] transcription expiry cleanup failed');
    });
  }, HOUR_MS);
  timer.unref?.();

  return {
    toolDeps: { jobStore: store, transcriptionWorker: worker },
    close: async () => {
      cancelSchedule(timer);
      await store.close();
    },
  };
}

async function main(): Promise<void> {
  const config = loadHttpConfig();
  const transcriptionRuntime = await initializeTranscriptionRuntime(config);
  const app = createHttpMcpApp({
    config,
    transcriptionRuntime,
    ready: () => checkRuntimePrerequisites(config),
  });
  const server = await listenLoopback(app, config);
  console.error(
    `YouTube Remote MCP listening on http://${config.host}:${config.port}/mcp (public ${config.publicOrigin}/mcp)`
  );

  const shutdown = async (signal: string) => {
    console.error(`Received ${signal}, shutting down Remote MCP`);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await transcriptionRuntime.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// Only start when executed directly
const isDirect = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isDirect || process.env.REMOTE_MCP_FORCE_START === '1') {
  main().catch((error) => {
    console.error('Remote MCP failed to start:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

export { main as startRemoteMcp };
