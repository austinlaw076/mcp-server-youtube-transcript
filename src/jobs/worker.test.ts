import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { JobStore, type CreateJobInput } from './store.js';
import { TranscriptionWorker, type WorkerProgress } from './worker.js';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((currentResolve) => {
    resolve = currentResolve;
  });
  return { promise, resolve };
}

const input = (overrides: Partial<CreateJobInput> = {}): CreateJobInput => ({
  videoId: 'dQw4w9WgXcQ',
  language: 'en',
  source: 'auto',
  ...overrides,
});

async function withStore(run: (store: JobStore) => Promise<void>): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-worker-'));
  const store = new JobStore({ stateDir });
  try {
    await store.initialize();
    await run(store);
  } finally {
    await store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

test('processes one queued job at a time, forwards progress, and preserves provenance', async () => {
  await withStore(async (store) => {
    const firstStarted = deferred();
    const releaseFirst = deferred();
    const progress: WorkerProgress[] = [];
    let active = 0;
    let maximumActive = 0;
    const processJob = vi.fn(async (job, _signal, reportProgress) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      reportProgress({ phase: 'transcribing', completedChunks: 1, totalChunks: 2, provider: 'groq_whisper' });
      if (job.videoId === 'first') {
        firstStarted.resolve(undefined);
        await releaseFirst.promise;
      }
      active -= 1;
      return {
        text: job.videoId,
        source: 'mixed_whisper',
        provider_chunk_counts: { groq_whisper: 1, deepinfra_whisper: 0, whisper: 1 },
      };
    });
    const cleanup = vi.fn(async () => undefined);
    const worker = new TranscriptionWorker({
      store,
      processJob,
      cleanup,
      onProgress: (event) => progress.push(event),
    });

    const first = await store.create(input({ videoId: 'first' }));
    worker.enqueue(first.id);
    await firstStarted.promise;
    const second = await store.create(input({ videoId: 'second' }));
    worker.enqueue(second.id);
    releaseFirst.resolve(undefined);
    await worker.waitForIdle();

    assert.equal(maximumActive, 1);
    assert.equal((await store.get(first.id))?.status, 'succeeded');
    assert.equal((await store.get(second.id))?.status, 'succeeded');
    assert.deepEqual((await store.get(first.id))?.result, {
      text: 'first',
      source: 'mixed_whisper',
      provider_chunk_counts: { groq_whisper: 1, deepinfra_whisper: 0, whisper: 1 },
    });
    assert.ok(progress.some((event) => event.jobId === first.id && event.phase === 'transcribing'));
    assert.equal(cleanup.mock.calls.length, 2);
  });
});

test('cancels a queued job before processing it', async () => {
  await withStore(async (store) => {
    const processJob = vi.fn();
    const cleanup = vi.fn(async () => undefined);
    const worker = new TranscriptionWorker({ store, processJob, cleanup });
    const job = await store.create(input());

    await worker.cancel(job.id);
    worker.enqueue(job.id);
    await worker.waitForIdle();

    assert.equal((await store.get(job.id))?.status, 'cancelled');
    assert.equal(processJob.mock.calls.length, 0);
    assert.equal(cleanup.mock.calls.length, 0);
  });
});

test('aborts a running job, stores no partial result, and always cleans up', async () => {
  await withStore(async (store) => {
    const started = deferred<AbortSignal>();
    const cleanup = vi.fn(async () => undefined);
    const worker = new TranscriptionWorker({
      store,
      cleanup,
      processJob: async (_job, signal) => {
        started.resolve(signal);
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        return { text: 'partial text must not persist', source: 'groq_whisper' };
      },
    });
    const job = await store.create(input());
    worker.enqueue(job.id);
    const signal = await started.promise;

    await worker.cancel(job.id);
    await worker.waitForIdle();

    assert.equal(signal.aborted, true);
    assert.equal((await store.get(job.id))?.status, 'cancelled');
    assert.equal((await store.get(job.id))?.result, undefined);
    assert.equal(cleanup.mock.calls.length, 1);
  });
});

test('marks processing failures with a sanitized error and cleans up', async () => {
  await withStore(async (store) => {
    const cleanup = vi.fn(async () => undefined);
    const worker = new TranscriptionWorker({
      store,
      cleanup,
      processJob: async () => {
        throw new Error('Authorization: Bearer secret /private/jobs/audio.mp3');
      },
    });
    const job = await store.create(input());
    worker.enqueue(job.id);
    await worker.waitForIdle();

    const failed = await store.get(job.id);
    assert.equal(failed?.status, 'failed');
    assert.equal(failed?.error, 'transcription failed');
    assert.equal(failed?.result, undefined);
    assert.equal(cleanup.mock.calls.length, 1);
  });
});

test('does not restart a store-recovered failed job', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-worker-restart-'));
  let store = new JobStore({ stateDir });
  try {
    await store.initialize();
    const job = await store.create(input());
    await store.transition(job.id, 'running');
    await store.close();

    store = new JobStore({ stateDir });
    await store.initialize();
    const processJob = vi.fn();
    const worker = new TranscriptionWorker({ store, processJob });
    worker.enqueue(job.id);
    await worker.waitForIdle();

    assert.equal((await store.get(job.id))?.status, 'failed');
    assert.equal((await store.get(job.id))?.error, 'service restarted');
    assert.equal(processJob.mock.calls.length, 0);
  } finally {
    await store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
