import { DatabaseSync } from 'node:sqlite';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface CreateJobInput {
  videoId: string;
  language: string;
  source: string;
}

export interface Job {
  id: string;
  videoId: string;
  language: string;
  source: string;
  status: JobStatus;
  result?: unknown;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface JobStoreOptions {
  stateDir: string;
  now?: () => Date;
}

type JobRow = {
  id: string;
  video_id: string;
  language: string;
  source: string;
  status: JobStatus;
  result: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
};

const SCHEMA_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const TERMINAL_STATUSES = new Set<JobStatus>(['succeeded', 'failed', 'cancelled']);
const TRANSITIONS: Record<JobStatus, ReadonlySet<JobStatus>> = {
  queued: new Set(['running', 'cancelled']),
  running: new Set(['succeeded', 'failed', 'cancelled']),
  succeeded: new Set(),
  failed: new Set(),
  cancelled: new Set(),
};

export class JobStore {
  private readonly dbPath: string;
  private readonly now: () => Date;
  private db?: DatabaseSync;

  constructor({ stateDir, now = () => new Date() }: JobStoreOptions) {
    this.dbPath = join(stateDir, 'jobs.sqlite');
    this.now = now;
  }

  async initialize(): Promise<void> {
    if (this.db) return;
    await mkdir(join(this.dbPath, '..'), { recursive: true });
    const db = new DatabaseSync(this.dbPath);
    this.db = db;
    try {
      db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; BEGIN EXCLUSIVE;');
      db.exec(`CREATE TABLE IF NOT EXISTS job_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
      const row = db.prepare("SELECT value FROM job_store_meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
      const version = row ? Number(row.value) : 0;
      if (!Number.isInteger(version) || version > SCHEMA_VERSION) {
        throw new Error(`Unsupported JobStore schema version: ${row?.value ?? 'missing'}`);
      }
      if (version < 1) this.migrateToV1(db);
      this.recoverRunningJobs(db);
      db.exec('COMMIT;');
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch { /* no transaction to roll back */ }
      db.close();
      this.db = undefined;
      throw error;
    }
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = undefined;
  }

  async schemaVersion(): Promise<number> {
    const row = this.database().prepare("SELECT value FROM job_store_meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
    return Number(row?.value ?? 0);
  }

  async create(input: CreateJobInput): Promise<Job> {
    const db = this.database();
    const requestKey = this.requestKey(input);
    const now = this.now().getTime();
    db.exec('BEGIN IMMEDIATE;');
    try {
      const queued = this.findActive(db, requestKey, 'queued');
      if (queued) {
        db.exec('COMMIT;');
        return this.toJob(queued);
      }
      const id = randomUUID();
      try {
        db.prepare(`INSERT INTO jobs (
          id, request_key, video_id, language, source, status, result, error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'queued', NULL, NULL, ?, ?)`)
          .run(id, requestKey, input.videoId, input.language, input.source, now, now);
      } catch (error) {
        const existing = this.findActive(db, requestKey, 'queued');
        if (!existing) throw error;
        db.exec('COMMIT;');
        return this.toJob(existing);
      }
      const created = this.getRow(db, id);
      db.exec('COMMIT;');
      return this.toJob(created!);
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch { /* already committed */ }
      throw error;
    }
  }

  async get(id: string): Promise<Job | undefined> {
    const db = this.database();
    const row = this.getRow(db, id);
    if (!row) return undefined;
    if (TERMINAL_STATUSES.has(row.status) && row.updated_at <= this.now().getTime() - DAY_MS) {
      db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
      return undefined;
    }
    return this.toJob(row);
  }

  async transition(
    id: string,
    status: JobStatus,
    details: { result?: unknown; error?: string } = {},
  ): Promise<Job> {
    const db = this.database();
    db.exec('BEGIN IMMEDIATE;');
    try {
      const current = this.getRow(db, id);
      if (!current) throw new Error(`Job not found: ${id}`);
      if (!TRANSITIONS[current.status].has(status)) {
        throw new Error(`Invalid transition: ${current.status} -> ${status}`);
      }
      const result = details.result === undefined ? current.result : JSON.stringify(details.result);
      const error = details.error === undefined ? current.error : details.error;
      db.prepare('UPDATE jobs SET status = ?, result = ?, error = ?, updated_at = ? WHERE id = ?')
        .run(status, result, error, this.now().getTime(), id);
      const updated = this.getRow(db, id)!;
      db.exec('COMMIT;');
      return this.toJob(updated);
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch { /* already committed */ }
      throw error;
    }
  }

  async cancel(id: string): Promise<Job> {
    const db = this.database();
    db.exec('BEGIN IMMEDIATE;');
    try {
      const current = this.getRow(db, id);
      if (!current) throw new Error(`Job not found: ${id}`);
      if (TERMINAL_STATUSES.has(current.status)) {
        db.exec('COMMIT;');
        return this.toJob(current);
      }
      db.prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ?")
        .run(this.now().getTime(), id);
      const cancelled = this.getRow(db, id)!;
      db.exec('COMMIT;');
      return this.toJob(cancelled);
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch { /* already committed */ }
      throw error;
    }
  }

  private migrateToV1(db: DatabaseSync): void {
    db.exec(`CREATE TABLE jobs (
      id TEXT PRIMARY KEY,
      request_key TEXT NOT NULL,
      video_id TEXT NOT NULL,
      language TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
      result TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX jobs_one_active_slot_per_request
      ON jobs(request_key, status) WHERE status IN ('queued', 'running');
    INSERT INTO job_store_meta (key, value) VALUES ('schema_version', '${SCHEMA_VERSION}');`);
  }

  private recoverRunningJobs(db: DatabaseSync): void {
    const now = this.now().getTime();
    db.prepare(`UPDATE jobs SET status = 'cancelled', error = ?, updated_at = ?
      WHERE status = 'running' AND EXISTS (
        SELECT 1 FROM jobs queued
        WHERE queued.request_key = jobs.request_key AND queued.status = 'queued'
      )`).run('Recovered after process restart; a queued replacement exists.', now);
    db.prepare("UPDATE jobs SET status = 'queued', updated_at = ? WHERE status = 'running'").run(now);
  }

  private database(): DatabaseSync {
    if (!this.db) throw new Error('JobStore has not been initialized');
    return this.db;
  }

  private requestKey(input: CreateJobInput): string {
    return JSON.stringify([input.videoId, input.language, input.source]);
  }

  private findActive(db: DatabaseSync, requestKey: string, status: 'queued' | 'running'): JobRow | undefined {
    return db.prepare('SELECT * FROM jobs WHERE request_key = ? AND status = ?').get(requestKey, status) as JobRow | undefined;
  }

  private getRow(db: DatabaseSync, id: string): JobRow | undefined {
    return db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
  }

  private toJob(row: JobRow): Job {
    return {
      id: row.id,
      videoId: row.video_id,
      language: row.language,
      source: row.source,
      status: row.status,
      result: row.result === null ? undefined : JSON.parse(row.result),
      error: row.error ?? undefined,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
