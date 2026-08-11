import { DatabaseSync } from 'node:sqlite';
import { chmod, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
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

const SCHEMA_VERSION = 3;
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
  private readonly stateDir: string;
  private readonly dbPath: string;
  private readonly now: () => Date;
  private db?: DatabaseSync;

  constructor({ stateDir, now = () => new Date() }: JobStoreOptions) {
    this.stateDir = stateDir;
    this.dbPath = join(stateDir, 'jobs.sqlite');
    this.now = now;
  }

  async initialize(): Promise<void> {
    if (this.db) return;
    const stateDirExisted = existsSync(this.stateDir);
    if (!stateDirExisted) await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const databaseExisted = existsSync(this.dbPath);
    const db = new DatabaseSync(this.dbPath);
    this.db = db;
    try {
      const version = this.inspectSchemaVersion(db);
      if (version > SCHEMA_VERSION) throw new Error(`Unsupported JobStore schema version: ${version}`);
      await chmod(this.stateDir, 0o700);
      await chmod(this.dbPath, 0o600);
      if (databaseExisted && version < SCHEMA_VERSION) await this.backupBeforeMigration(db, version);
      db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; BEGIN EXCLUSIVE;');
      if (version < 1) {
        db.exec('CREATE TABLE IF NOT EXISTS job_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
        this.migrateToV1(db);
      }
      if (version < 2) this.migrateToV2(db);
      if (version < 3) this.migrateToV3(db);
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
      const active = this.findActive(db, requestKey);
      if (active) {
        db.exec('COMMIT;');
        return this.toJob(active);
      }
      if (this.findActiveByStatus(db, 'queued')) throw new Error('Job capacity reached');
      const id = randomUUID();
      try {
        db.prepare(`INSERT INTO jobs (
          id, request_key, video_id, language, source, status, result, error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'queued', NULL, NULL, ?, ?)`)
          .run(id, requestKey, input.videoId, input.language, input.source, now, now);
      } catch {
        throw new Error('Job capacity reached');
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

  async listQueued(): Promise<Job[]> {
    const rows = this.database()
      .prepare("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at ASC, id ASC")
      .all() as JobRow[];
    return rows.map((row) => this.toJob(row));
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
      if (this.expireTerminal(db, current)) throw new Error(`Job not found: ${id}`);
      if (!TRANSITIONS[current.status].has(status)) {
        throw new Error(`Invalid transition: ${current.status} -> ${status}`);
      }
      if (status === 'running' && this.findActiveByStatus(db, 'running')) {
        throw new Error('Job capacity reached');
      }
      const result = status === 'succeeded' && details.result !== undefined ? JSON.stringify(details.result) : null;
      const error = status === 'succeeded' ? null : (details.error === undefined ? current.error : details.error);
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
      if (this.expireTerminal(db, current)) throw new Error(`Job not found: ${id}`);
      if (TERMINAL_STATUSES.has(current.status)) {
        db.exec('COMMIT;');
        return this.toJob(current);
      }
      db.prepare("UPDATE jobs SET status = 'cancelled', result = NULL, updated_at = ? WHERE id = ?")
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
    INSERT INTO job_store_meta (key, value) VALUES ('schema_version', '1');`);
  }

  private migrateToV2(db: DatabaseSync): void {
    db.exec(`UPDATE jobs SET status = 'cancelled', result = NULL, error = 'superseded during active-job migration'
      WHERE status = 'queued' AND EXISTS (
        SELECT 1 FROM jobs running
        WHERE running.request_key = jobs.request_key AND running.status = 'running'
      );
    DROP INDEX jobs_one_active_slot_per_request;
    CREATE UNIQUE INDEX jobs_one_active_slot_per_request
      ON jobs(request_key) WHERE status IN ('queued', 'running');
    UPDATE job_store_meta SET value = '2' WHERE key = 'schema_version';`);
  }

  private migrateToV3(db: DatabaseSync): void {
    db.exec(`UPDATE jobs SET status = 'failed', result = NULL, error = 'superseded during global-capacity migration'
      WHERE status IN ('queued', 'running') AND EXISTS (
        SELECT 1 FROM jobs retained
        WHERE retained.status = jobs.status AND (
          retained.created_at < jobs.created_at OR
          (retained.created_at = jobs.created_at AND retained.id < jobs.id)
        )
      );
    DROP INDEX jobs_one_active_slot_per_request;
    CREATE UNIQUE INDEX jobs_one_global_active_slot_per_status
      ON jobs(status) WHERE status IN ('queued', 'running');
    UPDATE job_store_meta SET value = '3' WHERE key = 'schema_version';`);
  }

  private recoverRunningJobs(db: DatabaseSync): void {
    const now = this.now().getTime();
    db.prepare("UPDATE jobs SET status = 'failed', result = NULL, error = 'service restarted', updated_at = ? WHERE status = 'running'")
      .run(now);
  }

  private inspectSchemaVersion(db: DatabaseSync): number {
    const metadata = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'job_store_meta'")
      .get() as { name: string } | undefined;
    if (!metadata) return 0;
    const row = db.prepare("SELECT value FROM job_store_meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
    const version = Number(row?.value);
    if (!Number.isInteger(version) || version < 0) {
      throw new Error(`Unsupported JobStore schema version: ${row?.value ?? 'missing'}`);
    }
    return version;
  }

  private async backupBeforeMigration(db: DatabaseSync, version: number): Promise<void> {
    const timestamp = this.now().toISOString().replace(/[:.]/g, '-');
    const backupPath = join(this.stateDir, `jobs.sqlite.pre-migration-v${version}-${timestamp}.sqlite`);
    const quotedPath = backupPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${quotedPath}'`);
    await chmod(backupPath, 0o600);
  }

  private database(): DatabaseSync {
    if (!this.db) throw new Error('JobStore has not been initialized');
    return this.db;
  }

  private requestKey(input: CreateJobInput): string {
    return JSON.stringify([input.videoId, input.language, input.source]);
  }

  private findActive(db: DatabaseSync, requestKey: string): JobRow | undefined {
    return db.prepare("SELECT * FROM jobs WHERE request_key = ? AND status IN ('queued', 'running')")
      .get(requestKey) as JobRow | undefined;
  }

  private findActiveByStatus(db: DatabaseSync, status: 'queued' | 'running'): JobRow | undefined {
    return db.prepare('SELECT * FROM jobs WHERE status = ?').get(status) as JobRow | undefined;
  }

  private getRow(db: DatabaseSync, id: string): JobRow | undefined {
    return db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
  }

  private expireTerminal(db: DatabaseSync, row: JobRow): boolean {
    if (!TERMINAL_STATUSES.has(row.status) || row.updated_at > this.now().getTime() - DAY_MS) return false;
    db.prepare('DELETE FROM jobs WHERE id = ?').run(row.id);
    return true;
  }

  private toJob(row: JobRow): Job {
    return {
      id: row.id,
      videoId: row.video_id,
      language: row.language,
      source: row.source,
      status: row.status,
      result: row.status === 'succeeded' && row.result !== null ? JSON.parse(row.result) : undefined,
      error: row.error ?? undefined,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
