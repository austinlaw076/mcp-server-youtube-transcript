import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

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
    assert.equal(await store.schemaVersion(), 3);
  });
});

test('deduplicates equivalent active queued or running jobs atomically', async () => {
  await withStore(async (store, stateDir) => {
    const jobs = await Promise.all(Array.from({ length: 12 }, () => store.create(input())));
    assert.equal(new Set(jobs.map((job) => job.id)).size, 1);

    await store.transition(jobs[0].id, 'running');
    assert.equal((await store.create(input())).id, jobs[0].id);
    const database = new DatabaseSync(join(stateDir, 'jobs.sqlite'));
    try {
      const index = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'jobs_one_global_active_slot_per_status'")
        .get() as { sql: string };
      assert.match(index.sql, /UNIQUE INDEX[\s\S]*ON jobs\(status\) WHERE status IN \('queued', 'running'\)/);
    } finally {
      database.close();
    }
  });
});

test('enforces an atomic global cap of one queued and one running job', async () => {
  await withStore(async (store) => {
    const queued = await store.create(input());
    await assert.rejects(() => store.create(input({ videoId: 'distinct-queued' })), /^Error: Job capacity reached$/);
    await store.transition(queued.id, 'running');
    const nextQueued = await store.create(input({ videoId: 'distinct-queued' }));
    assert.equal(nextQueued.status, 'queued');
    await assert.rejects(() => store.create(input({ videoId: 'another-distinct' })), /^Error: Job capacity reached$/);
  });
});

test('serializes concurrent distinct requests against the global queued capacity', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-jobs-capacity-'));
  const first = new JobStore({ stateDir });
  const second = new JobStore({ stateDir });
  try {
    await first.initialize();
    await second.initialize();
    const outcomes = await Promise.allSettled([
      first.create(input({ videoId: 'concurrent-a' })),
      second.create(input({ videoId: 'concurrent-b' })),
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
  } finally {
    await first.close();
    await second.close();
    await rm(stateDir, { recursive: true, force: true });
  }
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

test('persists and returns results only for completed jobs, clearing partial results on failure or cancellation', async () => {
  await withStore(async (store, stateDir) => {
    const failed = await store.create(input());
    await store.transition(failed.id, 'running');
    const failedJob = await store.transition(failed.id, 'failed', { result: { partial: true } });
    assert.equal(failedJob.result, undefined);

    const database = new DatabaseSync(join(stateDir, 'jobs.sqlite'));
    try {
      const row = database.prepare('SELECT result FROM jobs WHERE id = ?').get(failed.id) as { result: string | null };
      assert.equal(row.result, null);
    } finally {
      database.close();
    }

    const cancelled = await store.create(input({ videoId: 'cancelled-video' }));
    await store.transition(cancelled.id, 'running');
    const cancelledJob = await store.cancel(cancelled.id);
    assert.equal(cancelledJob.result, undefined);

    const completed = await store.create(input({ videoId: 'completed-video' }));
    await store.transition(completed.id, 'running');
    const succeeded = await store.transition(completed.id, 'succeeded', { result: { transcript: 'complete' } });
    assert.deepEqual(succeeded.result, { transcript: 'complete' });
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

test('expires terminal jobs before cancel or transition can return them', async () => {
  let now = Date.now();
  await withStore(async (store) => {
    const completed = await store.create(input());
    await store.transition(completed.id, 'running');
    await store.transition(completed.id, 'succeeded', { result: { transcript: 'expired' } });
    now += 24 * 60 * 60 * 1000;
    await assert.rejects(() => store.cancel(completed.id), /Job not found/);
    await assert.rejects(() => store.transition(completed.id, 'cancelled'), /Job not found/);
    assert.equal(await store.get(completed.id), undefined);
  }, { now: () => new Date(now) });
});

test('recovers every interrupted running job as retryable failed without internal details', async () => {
  await withStore(async (store, stateDir) => {
    const job = await store.create(input());
    await store.transition(job.id, 'running');
    await store.close();

    const recovered = new JobStore({ stateDir });
    try {
      await recovered.initialize();
      const recoveredJob = await recovered.get(job.id);
      assert.equal(recoveredJob?.status, 'failed');
      assert.equal(recoveredJob?.error, 'service restarted');
      assert.doesNotMatch(recoveredJob?.error ?? '', /process|restart; a queued replacement/i);
    } finally {
      await recovered.close();
    }
  });
});

test('backs up legacy databases before migration and rejects future schemas without mutation', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-jobs-migration-'));
  const databasePath = join(stateDir, 'jobs.sqlite');
  try {
    const legacy = new DatabaseSync(databasePath);
    legacy.exec('CREATE TABLE legacy_data (value TEXT); INSERT INTO legacy_data VALUES (\'preserve\');');
    legacy.close();

    const store = new JobStore({ stateDir });
    await store.initialize();
    await store.close();
    assert.ok((await readdir(stateDir)).some((name) => /^jobs\.sqlite\.pre-migration-v0-.*\.sqlite$/.test(name)));

    const future = new DatabaseSync(databasePath);
    future.exec("UPDATE job_store_meta SET value = '999' WHERE key = 'schema_version';");
    future.close();
    await chmod(stateDir, 0o755);
    await chmod(databasePath, 0o644);
    const before = await readFile(databasePath);
    const beforeFiles = await readdir(stateDir);
    await assert.rejects(() => new JobStore({ stateDir }).initialize(), /Unsupported JobStore schema version: 999/);
    assert.deepEqual(await readFile(databasePath), before);
    assert.deepEqual(await readdir(stateDir), beforeFiles);
    assert.equal((await stat(stateDir)).mode & 0o777, 0o755);
    assert.equal((await stat(databasePath)).mode & 0o777, 0o644);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('migrates v2 active-job indexes with a timestamped v2 backup', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-jobs-v1-migration-'));
  const databasePath = join(stateDir, 'jobs.sqlite');
  try {
    const v2 = new DatabaseSync(databasePath);
    v2.exec(`CREATE TABLE job_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO job_store_meta (key, value) VALUES ('schema_version', '2');
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY, request_key TEXT NOT NULL, video_id TEXT NOT NULL, language TEXT NOT NULL,
        source TEXT NOT NULL, status TEXT NOT NULL, result TEXT, error TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX jobs_one_active_slot_per_request
        ON jobs(request_key, status) WHERE status IN ('queued', 'running');`);
    v2.close();

    const store = new JobStore({ stateDir });
    await store.initialize();
    assert.equal(await store.schemaVersion(), 3);
    await store.close();
    assert.ok((await readdir(stateDir)).some((name) => /^jobs\.sqlite\.pre-migration-v2-.*\.sqlite$/.test(name)));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('rolls back all schema changes when a migration fails after backup', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-jobs-migration-rollback-'));
  const databasePath = join(stateDir, 'jobs.sqlite');
  try {
    const legacy = new DatabaseSync(databasePath);
    legacy.exec('CREATE TABLE jobs (legacy TEXT);');
    legacy.close();

    await assert.rejects(() => new JobStore({ stateDir }).initialize());
    const check = new DatabaseSync(databasePath);
    try {
      assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'job_store_meta'").get(), undefined);
      assert.deepEqual(check.prepare('PRAGMA table_info(jobs)').all().map((row) => String(row.name)), ['legacy']);
    } finally {
      check.close();
    }
    assert.ok((await readdir(stateDir)).some((name) => /^jobs\.sqlite\.pre-migration-v0-.*\.sqlite$/.test(name)));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('repairs private state directory and database permissions under a permissive umask', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-jobs-permissions-'));
  const databasePath = join(stateDir, 'jobs.sqlite');
  try {
    await chmod(stateDir, 0o775);
    const database = new DatabaseSync(databasePath);
    database.close();
    await chmod(databasePath, 0o664);

    const store = new JobStore({ stateDir });
    await store.initialize();
    await store.close();
    assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
    assert.equal((await stat(databasePath)).mode & 0o777, 0o600);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('hardens compatible state and database permissions before creating a migration backup', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'yt-transcript-jobs-private-backup-'));
  const databasePath = join(stateDir, 'jobs.sqlite');
  const prototype = JobStore.prototype as unknown as {
    backupBeforeMigration(database: DatabaseSync, version: number): Promise<void>;
  };
  const original = prototype.backupBeforeMigration;
  const observedModes: number[][] = [];
  try {
    const legacy = new DatabaseSync(databasePath);
    legacy.exec('CREATE TABLE legacy_data (value TEXT);');
    legacy.close();
    await chmod(stateDir, 0o775);
    await chmod(databasePath, 0o664);

    const backup = vi.spyOn(prototype, 'backupBeforeMigration').mockImplementation(async function (
      this: JobStore,
      database,
      version,
    ) {
      observedModes.push([
        (await stat(stateDir)).mode & 0o777,
        (await stat(databasePath)).mode & 0o777,
      ]);
      await original.call(this, database, version);
    });
    const store = new JobStore({ stateDir });
    await store.initialize();
    await store.close();
    backup.mockRestore();

    assert.deepEqual(observedModes, [[0o700, 0o600]]);
  } finally {
    vi.restoreAllMocks();
    await rm(stateDir, { recursive: true, force: true });
  }
});
