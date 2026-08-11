import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createHttpMcpApp } from './app.js';
import { loadHttpConfig } from './config.js';
import { initializeTranscriptionRuntime } from '../http.js';
import { createTranscriptServer } from '../server.js';
import { JobStore } from '../jobs/store.js';

const config = loadHttpConfig({
  MCP_PROXY_BEARER_TOKEN: 'test-proxy-token',
  NODE_ENV: 'test',
  REMOTE_MCP_ALLOW_NONPROD: '1',
});

const stateDirs: string[] = [];
const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '0.0.1' },
  },
};

afterEach(async () => {
  await Promise.all(stateDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('async transcription HTTP runtime', () => {
  it('creates one shared runtime only during HTTP initialization, cleans expiry hourly, and does not require BWS values at import', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'yt-http-runtime-'));
    stateDirs.push(stateDir);
    const createStore = vi.fn(() => ({
      initialize: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      get: vi.fn(),
      listQueued: vi.fn(async () => []),
      transition: vi.fn(),
      cancel: vi.fn(),
      create: vi.fn(),
    }));
    const createWorker = vi.fn(() => ({ enqueue: vi.fn(), cancel: vi.fn() }));
    const cleanupExpired = vi.fn(async () => undefined);
    const runtimeEnv: NodeJS.ProcessEnv = {};
    let hourlyCleanup: (() => void) | undefined;
    const schedule = vi.fn((callback: () => void, intervalMs: number) => {
      hourlyCleanup = callback;
      return { unref: vi.fn() } as unknown as NodeJS.Timeout;
    });

    expect(createStore).not.toHaveBeenCalled();
    expect(createWorker).not.toHaveBeenCalled();

    const runtime = await initializeTranscriptionRuntime(
      { ...config, stateDir, groqBwsSecretId: 'groq-secret-id', deepinfraBwsSecretId: 'deepinfra-secret-id' },
      { createStore, createWorker, cleanupExpired, setInterval: schedule, env: runtimeEnv },
    );

    expect(createStore).toHaveBeenCalledOnce();
    expect(createWorker).toHaveBeenCalledOnce();
    expect(runtimeEnv).toMatchObject({
      GROQ_BWS_SECRET_ID: 'groq-secret-id',
      DEEPINFRA_BWS_SECRET_ID: 'deepinfra-secret-id',
    });
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 60 * 60 * 1000);
    hourlyCleanup?.();
    await vi.waitFor(() => expect(cleanupExpired).toHaveBeenCalledWith(stateDir));

    const serverFactory = vi.fn((deps) => createTranscriptServer(deps));
    const app = createHttpMcpApp({
      config: { ...config, stateDir },
      transcriptionRuntime: runtime,
      serverFactory,
    });
    for (const id of [1, 2]) {
      const response = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${config.proxyBearerToken}`)
        .set('Accept', 'application/json, text/event-stream')
        .send({ ...initialize, id });
      expect([200, 202]).toContain(response.status);
    }
    expect(serverFactory).toHaveBeenCalledTimes(2);
    for (const [serverDeps] of serverFactory.mock.calls) {
      expect(serverDeps.jobStore).toBe(createStore.mock.results[0]?.value);
      expect(serverDeps.transcriptionWorker).toBe(createWorker.mock.results[0]?.value);
    }
    expect(app).toBeDefined();
    expect(runtime.toolDeps.jobStore).toBe(createStore.mock.results[0]?.value);
    expect(runtime.toolDeps.transcriptionWorker).toBe(createWorker.mock.results[0]?.value);

    const env = { MCP_PROXY_BEARER_TOKEN: 'test-proxy-token' } as NodeJS.ProcessEnv;
    expect(() => loadHttpConfig(env)).not.toThrow();
  });

  it('re-enqueues a durable queued job when a new HTTP runtime starts', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'yt-http-runtime-recovery-'));
    stateDirs.push(stateDir);
    const previousStore = new JobStore({ stateDir });
    await previousStore.initialize();
    const queued = await previousStore.create({
      videoId: 'jNQXAC9IVRw',
      language: 'en',
      source: 'auto',
    });
    await previousStore.close();

    const runtime = await initializeTranscriptionRuntime(
      { ...config, stateDir },
      {
        getVideoInfo: vi.fn(async () => ({ duration: 1 })) as typeof import('../video/metadata.js').getVideoInfo,
        transcribeAudioChain: vi.fn(async () => ({
          text: 'recovered queued transcript',
          source: 'groq_whisper',
          engine: 'groq-whisper',
          model: 'whisper-large-v3-turbo',
          language: 'en',
          language_probability: null,
          applied_options: { lang: true, include_timestamps: true, strip_ads: true },
          segments: [],
          provider_chunk_counts: { groq_whisper: 1, deepinfra_whisper: 0, whisper: 0 },
        })) as typeof import('../transcription/pipeline.js').transcribeAudioChain,
      },
    );

    await vi.waitFor(async () => {
      expect((await runtime.toolDeps.jobStore.get(queued.id))?.status).toBe('succeeded');
    });
    await runtime.close();
  });
});
