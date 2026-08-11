# Async Multi-Provider Transcription Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Support two-hour YouTube audio transcription through durable MCP jobs using Groq, DeepInfra, and local Whisper fallback.

**Architecture:** Keep caption reads synchronous. Move audio work into a SQLite-backed single-worker queue created once by the HTTP app. Each job downloads once, splits audio into overlapping chunks, attempts Groq then DeepInfra then local Whisper per chunk, and exposes status/result through explicit MCP tools.

**Tech Stack:** TypeScript, Node.js, Express Streamable HTTP MCP, Vitest, SQLite, ffmpeg, yt-dlp, Groq SDK, native `fetch` for DeepInfra, BWS CLI.

## Global Constraints

- Maximum accepted video duration is exactly 7,200 seconds.
- Runtime requires Node.js 22.22 or later for `node:sqlite`.
- Upgrade `@types/node` to a matching Node 22 release before importing `node:sqlite`.
- Only service-owned SQLite state and job temp directories may be written.
- Never log or return BWS values, authorization headers, raw provider errors, or private temporary paths.
- Cloud fallback applies only to unavailable, throttled, timeout, network, and 5xx conditions.
- Local Whisper concurrency remains exactly one.
- Existing synchronous caption behavior remains unchanged.
- Completed job records and transcript content are unreadable at 24 hours; read-path and hourly cleanup purge them.
- `mixed_whisper` is required whenever chunks use more than one provider.
- `get_transcript` legacy source modes are unchanged: `whisper` is local-only and `youtube_subtitles` never downloads.
- Async jobs are single-tenant, use UUIDv4 ids, and accept at most one running plus one queued job.

---

## Test Cases to Write Before Production Code

All cases below are RED tests first. They use injected adapters, a temporary
service-owned state directory, and fixture audio paths; none calls BWS, Groq,
DeepInfra, YouTube, or a real Whisper model.

| ID | Given | When | Then |
|---|---|---|---|
| P01 | Groq returns text for every chunk | auto audio job completes | result source is `groq_whisper`; DeepInfra and local adapters are not called |
| P02 | Groq returns HTTP 429 | one chunk runs | same chunk is sent to DeepInfra |
| P03 | Groq returns network/timeout/5xx | one chunk runs | same chunk is sent to DeepInfra |
| P04 | Groq returns auth, validation, or empty text | one chunk runs | job fails sanitized; no fallback provider is called |
| P05 | Groq unavailable and DeepInfra succeeds | one chunk runs | result source is `deepinfra_whisper`; local adapter is not called |
| P06 | Both cloud providers have retryable failures | one chunk runs | local adapter runs exactly once |
| P07 | chunks use Groq then local | job completes | result source is `mixed_whisper` with provider chunk counts |
| C01 | duration is 7,200 seconds | audio job starts | it is accepted |
| C02 | duration is 7,201 seconds | audio job starts | it is rejected before download |
| C03 | 2,401-second audio | chunks are created | ranges are 0–1200, 1197–2397, 2394–2401; timestamped overlap segments are emitted once only |
| J01 | equivalent active input starts concurrently | start is called twice | both calls return the same UUIDv4 job id; one active row and one enqueue exist |
| J02 | queued job | cancel is called | state becomes cancelled; worker never downloads it |
| J03 | running job | cancel is called | abort signal fires; no partial transcript is retrievable |
| J04 | running job survives process loss | store opens | state is failed with retryable restart reason |
| J05 | completed job is 24 hours old | status/result is read | it is unreadable even before hourly cleanup deletes the row |
| M01 | captions exist | `get_transcript(source=auto)` | complete caption transcript returns synchronously; no job is created |
| M02 | captions unavailable | `start_transcription(strategy=auto)` | pending response contains job id and 5-second poll interval |
| M03 | explicit legacy sources | `get_transcript(source=whisper|youtube_subtitles)` | local-only/no-download behavior is unchanged; no job is created |
| M04 | an active job exists | status and result tools are called | status is sanitized; result has no text until completed |
| M05 | tools are listed | contract snapshot runs | start/cancel are non-read-only; status/result are read-only; `mixed_whisper` is advertised |
| S01 | adapter throws value/path/header-bearing error | any lifecycle tool returns | result/log-safe error contains no secret, auth header, or temp path |

The core RED test shapes are fixed:

```ts
it('falls back from a rate-limited Groq chunk to DeepInfra', async () => {
  const result = await runAudioChain(fixture, { groq: rateLimited, deepinfra, local });
  expect(deepinfra).toHaveBeenCalledOnce();
  expect(result.source).toBe('deepinfra_whisper');
});
```

```ts
it('deduplicates matching active jobs before downloading', () => {
  expect(store.createOrGet(input).id).toBe(store.createOrGet(input).id);
  expect(worker.enqueue).toHaveBeenCalledTimes(1);
});
```

```ts
it('queues only through start_transcription when captions are unavailable', async () => {
  await expect(call('start_transcription', { ...input, strategy: 'auto' })).resolves.toMatchObject({ structuredContent: { status: 'queued' } });
  await expect(call('get_transcript', { ...input, source: 'youtube_subtitles' })).rejects.toThrow('No subtitles');
});
```

---

### Task 1: Define provider-neutral transcription contracts

**Files:**
- Modify: `src/transcription/types.ts`
- Modify: `src/transcription/pipeline.test.ts`
- Test: `src/transcription/pipeline.test.ts`

**Interfaces:**
- Produces `ActualSource` including `deepinfra_whisper` and `mixed_whisper`.
- Produces `ProviderUnavailableError` with provider and retryable reason.
- Produces `AudioTranscriber` accepting `(audioFile, language, signal)`.

- [ ] **Step 1: Write failing tests** for a DeepInfra-produced result, a mixed-provider result, and a `ProviderUnavailableError` retryable-error contract. Actual production provider-chain fallback coverage belongs to Task 3 P02-P07; Task 1 must not implement or pretend to test that future provider chain.
- [ ] **Step 2: Run `npm exec vitest -- run src/transcription/pipeline.test.ts`**; expect missing source/type failures.
- [ ] **Step 3: Add minimal provider-neutral types** without changing existing Groq behavior.
- [ ] **Step 4: Re-run the focused test**; expect PASS.
- [ ] **Step 5: Commit** with message `feat: define multi-provider transcription contracts`.

### Task 2: Add a BWS-backed DeepInfra transcription adapter

**Files:**
- Create: `src/transcription/deepinfra.ts`
- Create: `src/transcription/deepinfra.test.ts`
- Modify: `src/transcription/types.ts`

**Interfaces:**
- Consumes `DEEPINFRA_API_KEY` or `DEEPINFRA_BWS_SECRET_ID`.
- Produces `transcribeWithDeepInfra(audioFile, language)` returning `AudioTranscriptResult`.

- [ ] **Step 1: Write failing adapter tests** for multipart request construction, successful JSON text parsing, BWS key retrieval, and sanitized retryable versus terminal error classification.
- [ ] **Step 2: Run `npm exec vitest -- run src/transcription/deepinfra.test.ts`**; expect module-not-found failure.
- [ ] **Step 3: Implement the adapter with native `fetch` and `FormData`**, using `Authorization: Bearer`, model `openai/whisper-large-v3`, 15-minute request timeout, propagated `AbortSignal`, timestamped segments, and no secret logging.
- [ ] **Step 4: Re-run the focused test**; expect PASS.
- [ ] **Step 5: Commit** with message `feat: add DeepInfra Whisper adapter`.

### Task 3: Add audio chunking and three-provider fallback

**Files:**
- Modify: `src/transcription/pipeline.ts`
- Modify: `src/transcription/pipeline.test.ts`
- Create: `src/transcription/chunks.ts`
- Create: `src/transcription/chunks.test.ts`

**Interfaces:**
- `splitAudio(audioPath, durationSeconds, signal)` creates 1,200-second chunks with three-second overlap.
- `transcribeAudioChain(options, deps, signal)` selects Groq, DeepInfra, then local Whisper and propagates cancellation.

- [ ] **Step 1: Write failing tests** for the 7,200-second acceptance boundary, 7,201-second rejection, chunk boundaries, Groq-to-DeepInfra failover on 429/5xx/network/timeout, DeepInfra-to-local failover, cancellation, mixed-provider provenance, and terminal validation errors.
- [ ] **Step 2: Run focused tests**; expect failures because chunking and DeepInfra injection do not exist.
- [ ] **Step 3: Implement the smallest chunk splitter and pipeline changes**; preserve current 256 MiB download guard, request timestamped provider segments, remove overlap only by timeline, propagate `AbortSignal` through yt-dlp/ffmpeg/adapters/local Whisper, clean all chunks in `finally`, and keep local lock semantics.
- [ ] **Step 4: Re-run focused tests**; expect PASS.
- [ ] **Step 5: Commit** with message `feat: add chunked transcription provider fallback`.

### Task 4: Add durable job store and single worker

**Files:**
- Create: `src/jobs/store.ts`
- Create: `src/jobs/worker.ts`
- Create: `src/jobs/store.test.ts`
- Create: `src/jobs/worker.test.ts`
- Modify: `package.json`

**Interfaces:**
- `JobStore.createOrGet(input): TranscriptionJob` uses an immediate transaction and partial unique index to deduplicate active equivalent jobs.
- `JobStore.get(jobId): TranscriptionJob | undefined` returns sanitized job state.
- `JobStore.cancel(jobId): TranscriptionJob | undefined` is idempotent.
- `TranscriptionWorker.enqueue(jobId): void` processes one queued job at a time.

- [ ] **Step 1: Write failing store tests** for concurrent creation, active deduplication, global queue cap, UUIDv4 IDs, terminal-result preservation, cancellation, restart recovery, and read-path 24-hour expiration.
- [ ] **Step 2: Run `npm exec vitest -- run src/jobs/store.test.ts src/jobs/worker.test.ts`**; expect module-not-found failure.
- [ ] **Step 3: Upgrade `@types/node` to Node 22 and add the smallest `node:sqlite`-backed store and worker** with a versioned schema, transactional migrations, timestamped pre-migration backup, service-owned state path, state transition validation, and restart recovery.
- [ ] **Step 4: Write failing worker tests** for progress updates, provider provenance, cleanup on terminal states, cancellation with no partial result, and no local parallelism.
- [ ] **Step 5: Implement only the behavior needed for those tests and rerun all job tests**; expect PASS.
- [ ] **Step 6: Commit** with message `feat: add durable transcription jobs`.

### Task 5: Expose async lifecycle through MCP tools

**Files:**
- Modify: `src/tools/contracts.ts`
- Modify: `src/tools/handlers.ts`
- Modify: `src/tools/handlers.test.ts`
- Modify: `src/superset-contract.test.ts`
- Modify: `src/__snapshots__/superset-contract.test.ts.snap`

**Interfaces:**
- `start_transcription`, `get_transcription_status`, `get_transcription_result`, and `cancel_transcription` use `job_id`.
- `start_transcription(strategy=auto)` returns a pending job only when captions are unavailable; `get_transcript` stays backward compatible.

- [ ] **Step 1: Write failing handler and contract tests** for all four lifecycle tools, tenant queue rejection, invalid and UUID job IDs, pending result shape, all legacy source-mode preservation, mutating-tool annotations, and no provider error leakage.
- [ ] **Step 2: Run `npm exec vitest -- run src/tools/handlers.test.ts src/superset-contract.test.ts`**; expect missing-tool failures.
- [ ] **Step 3: Implement contracts and handlers** using the job store, keeping captions synchronous and returning a five-second poll interval for active jobs.
- [ ] **Step 4: Update snapshots deliberately and rerun focused tests**; expect PASS.
- [ ] **Step 5: Commit** with message `feat: expose async transcription lifecycle tools`.

### Task 6: Wire runtime configuration and documentation

**Files:**
- Modify: `src/http.ts`
- Modify: `src/http/app.ts`
- Modify: `src/http/config.ts`
- Modify: `src/http/readiness.ts`
- Modify: `Dockerfile`
- Modify: `docs/tool-contract.md`
- Modify: `docs/remote-mcp.md`
- Modify: service drop-in under `/home/austin/.config/systemd/user/youtube-remote-mcp.service.d/`

**Interfaces:**
- Runtime receives BWS secret IDs, state directory, and job worker configuration.

- [ ] **Step 1: Write a failing runtime construction test** proving one job store/worker is shared across per-request MCP server instances, no job worker starts until HTTP service initialization, state expiry cleanup runs hourly, and BWS values are not required during module import.
- [ ] **Step 2: Run the focused runtime test**; expect failure.
- [ ] **Step 3: Wire service-owned state at `/home/austin/.local/state/yt-transcript-mcp`, worker lifecycle, `GROQ_BWS_SECRET_ID`, `DEEPINFRA_BWS_SECRET_ID`, read-path/hourly 24-hour retention, and ffmpeg/write-access readiness checks**; use a systemd drop-in to replace the existing `ReadWritePaths` allowlist, remove worktree write access, set `PrivateTmp=true`, and do not add secret values to source or unit files.
- [ ] **Step 4: Update public tool/deployment docs** with async use and 2-hour limit.
- [ ] **Step 5: Upgrade both Docker stages to Node 22.22 or later and add a container build probe importing `node:sqlite`; then run runtime test and typecheck**; expect PASS.
- [ ] **Step 6: Commit** with message `feat: configure async transcription runtime`.

### Task 7: Verify and deploy

**Files:**
- Modify: none unless verification exposes a defect

- [ ] **Step 1: Run `npm exec vitest -- run`, `npm run typecheck`, `npm run build`, and the Docker Node-SQLite probe**; expect zero failures.
- [ ] **Step 2: Run an authenticated loopback MCP probe** for tool listing, a synchronous metadata request, and lifecycle-tool validation; do not print bearer values.
- [ ] **Step 3: Run a short opt-in live provider canary** after BWS secret ID configuration; record source and elapsed time only.
- [ ] **Step 4: Before deployment, create a compressed state-db/drop-in backup and record rollback commands. Run `daemon-reload`, then verify health, ready state, journal cleanliness, controlled restart recovery of a running job, and public OAuth-proxy MCP round trip. On failed gate, restore the previous build/drop-in and retain the new state-db backup for forensics.**
- [ ] **Step 5: Commit any verification-only documentation change** with message `docs: record async transcription verification`.
