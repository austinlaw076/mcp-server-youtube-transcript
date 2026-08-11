import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { JobStore, type CreateJobInput, type JobStoreOptions } from './store.js';

async function withStore(
  run: (store: JobStore, stateDir: string) => Promise<void>,
  options: Omit<JobStoreOptions, 'stateDir'> = {},
): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-jobs-'));
  const store = new JobStore({ stateDir, ...options });
  try {
    await store.initialize();
    await run(store, stateDir);
  } finally {
    await store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

const input = (overrides: Partial<CreateJobInput> = {}): CreateJobInput => ({
  videoId: 'dQw4w9WgXcQ',
  language: 'en',
  source: 'auto',
  ...overrides,
});

test('creates UUIDv4 jobs and persists schema metadata', async () => {
  await withStore(async (store) => {
    const job = await store.create(input());
    assert.match(job.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(job.status, 'queued');
    assert.equal(await store.schemaVersion(), 1);
  });
});

test('deduplicates active jobs atomically while retaining terminal history', async () => {
  await withStore(async (store) => {
    const jobs = await Promise.all(Array.from({ length: 12 }, () => store.create(input())));
    assert.equal(new Set(jobs.map((job) => job.id)).size, 1);

    await store.transition(jobs[0].id, 'running');
    await store.transition(jobs[0].id, 'succeeded', { result: { source: 'whisper' } });
    const next = await store.create(input());
    assert.notEqual(next.id, jobs[0].id);
  });
});

test('allows at most one running and one queued active job for a request key', async () => {
  await withStore(async (store) => {
    const first = await store.create(input());
    await store.transition(first.id, 'running');
    const second = await store.create(input());
    assert.equal(second.status, 'queued');
    assert.notEqual(second.id, first.id);
    assert.equal((await store.create(input())).id, second.id);
  });
});

test('cancellation is idempotent and never overwrites a terminal result', async () => {
  await withStore(async (store) => {
    const queued = await store.create(input());
    const cancelled = await store.cancel(queued.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal((await store.cancel(queued.id)).status, 'cancelled');

    const done = await store.create(input({ videoId: 'other-video' }));
    await store.transition(done.id, 'running');
    await store.transition(done.id, 'succeeded', { result: { transcript: 'preserve me' } });
    const afterCancel = await store.cancel(done.id);
    assert.equal(afterCancel.status, 'succeeded');
    assert.deepEqual(afterCancel.result, { transcript: 'preserve me' });
  });
});

test('enforces valid transitions and preserves terminal jobs', async () => {
  await withStore(async (store) => {
    const job = await store.create(input());
    await assert.rejects(() => store.transition(job.id, 'succeeded'));
    await store.transition(job.id, 'running');
    await store.transition(job.id, 'failed', { error: 'transcription failed' });
    await assert.rejects(() => store.transition(job.id, 'queued'));
    assert.equal((await store.get(job.id))?.status, 'failed');
  });
});

test('expires terminal jobs after 24 hours but retains active jobs', async () => {
  let now = Date.now();
  await withStore(async (store) => {
    const old = await store.create(input());
    await store.transition(old.id, 'running');
    await store.transition(old.id, 'succeeded', { result: { ok: true } });
    now += 24 * 60 * 60 * 1000 + 1;
    assert.equal(await store.get(old.id), undefined);

    const active = await store.create(input({ videoId: 'still-active' }));
    now += 48 * 60 * 60 * 1000;
    assert.equal((await store.get(active.id))?.status, 'queued');
  }, { now: () => new Date(now) });
});

test('recovers interrupted running jobs to queued at initialization', async () => {
  await withStore(async (store, stateDir) => {
    const job = await store.create(input());
    await store.transition(job.id, 'running');
    await store.close();

    const recovered = new JobStore({ stateDir });
    try {
      await recovered.initialize();
      assert.equal((await recovered.get(job.id))?.status, 'queued');
    } finally {
      await recovered.close();
    }
  });
});
