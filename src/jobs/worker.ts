import type { Job, JobStore } from './store.js';

export type WorkerPhase =
  | 'running'
  | 'downloading'
  | 'transcribing'
  | 'merging'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type WorkerProgress = {
  jobId: string;
  phase: WorkerPhase;
  completedChunks?: number;
  totalChunks?: number;
  provider?: string;
};

export type ProcessProgress = Omit<WorkerProgress, 'jobId'>;

export type TranscriptionWorkerOptions = {
  store: Pick<JobStore, 'get' | 'transition' | 'cancel'>;
  processJob: (
    job: Job,
    signal: AbortSignal,
    reportProgress: (progress: ProcessProgress) => void,
  ) => Promise<unknown>;
  cleanup?: (job: Job) => Promise<void>;
  onProgress?: (progress: WorkerProgress) => void;
};

export class TranscriptionWorker {
  private readonly store: TranscriptionWorkerOptions['store'];
  private readonly processJob: TranscriptionWorkerOptions['processJob'];
  private readonly cleanup: NonNullable<TranscriptionWorkerOptions['cleanup']>;
  private readonly onProgress?: TranscriptionWorkerOptions['onProgress'];
  private readonly queued = new Set<string>();
  private readonly queue: string[] = [];
  private active?: { jobId: string; controller: AbortController };
  private drainPromise?: Promise<void>;

  constructor({ store, processJob, cleanup = async () => undefined, onProgress }: TranscriptionWorkerOptions) {
    this.store = store;
    this.processJob = processJob;
    this.cleanup = cleanup;
    this.onProgress = onProgress;
  }

  enqueue(jobId: string): void {
    if (this.queued.has(jobId) || this.active?.jobId === jobId) return;
    this.queued.add(jobId);
    this.queue.push(jobId);
    if (!this.drainPromise) {
      this.drainPromise = Promise.resolve()
        .then(() => this.drain())
        .finally(() => {
          this.drainPromise = undefined;
          if (this.queue.length > 0) this.enqueueDrain();
        });
    }
  }

  async cancel(jobId: string): Promise<Job> {
    if (this.active?.jobId === jobId) this.active.controller.abort();
    return this.store.cancel(jobId);
  }

  async waitForIdle(): Promise<void> {
    while (this.drainPromise) await this.drainPromise;
  }

  private enqueueDrain(): void {
    if (this.drainPromise) return;
    this.drainPromise = Promise.resolve()
      .then(() => this.drain())
      .finally(() => {
        this.drainPromise = undefined;
        if (this.queue.length > 0) this.enqueueDrain();
      });
  }

  private emit(jobId: string, progress: ProcessProgress): void {
    this.onProgress?.({ jobId, ...progress });
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const jobId = this.queue.shift()!;
      this.queued.delete(jobId);
      const queuedJob = await this.store.get(jobId);
      if (!queuedJob || queuedJob.status !== 'queued') continue;

      let running: Job;
      try {
        running = await this.store.transition(jobId, 'running');
      } catch {
        continue;
      }
      const controller = new AbortController();
      this.active = { jobId, controller };
      this.emit(jobId, { phase: 'running' });

      try {
        const result = await this.processJob(
          running,
          controller.signal,
          (progress) => this.emit(jobId, progress),
        );
        const current = await this.store.get(jobId);
        if (controller.signal.aborted || current?.status === 'cancelled') {
          if (current?.status === 'running') await this.store.cancel(jobId);
          this.emit(jobId, { phase: 'cancelled' });
        } else if (current?.status === 'running') {
          await this.store.transition(jobId, 'succeeded', { result });
          this.emit(jobId, { phase: 'completed' });
        }
      } catch {
        const current = await this.store.get(jobId);
        if (controller.signal.aborted || current?.status === 'cancelled') {
          if (current?.status === 'running') await this.store.cancel(jobId);
          this.emit(jobId, { phase: 'cancelled' });
        } else if (current?.status === 'running') {
          await this.store.transition(jobId, 'failed', { error: 'transcription failed' });
          this.emit(jobId, { phase: 'failed' });
        }
      } finally {
        try {
          await this.cleanup(running);
        } catch {
          // Lifecycle state is authoritative; cleanup remains best-effort here.
        }
        if (this.active?.jobId === jobId) this.active = undefined;
      }
    }
  }
}
