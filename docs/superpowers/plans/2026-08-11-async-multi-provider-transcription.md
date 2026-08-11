# Async Multi-Provider Transcription Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Support two-hour YouTube audio transcription through durable MCP jobs using Groq, DeepInfra, and local Whisper fallback.

**Architecture:** Keep caption reads synchronous. Move audio work into a SQLite-backed single-worker queue. Each job downloads once, splits audio into overlapping chunks, attempts Groq then DeepInfra then local Whisper per chunk, and exposes status/result through explicit MCP tools.

**Tech Stack:** TypeScript, Node.js, Express Streamable HTTP MCP, Vitest, SQLite, ffmpeg, yt-dlp, Groq SDK, native `fetch` for DeepInfra, BWS CLI.

## Global Constraints

- Maximum accepted video duration is exactly 7,200 seconds.
- Runtime requires Node.js 22.22 or later for `node:sqlite`.
- Only service-owned SQLite state and job temp directories may be written.
- Never log or return BWS values, authorization headers, raw provider errors, or private temporary paths.
- Cloud fallback applies only to unavailable, throttled, timeout, network, and 5xx conditions.
- Local Whisper concurrency remains exactly one.
- Existing synchronous caption behavior remains unchanged.

---

### Task 1: Define provider-neutral transcription contracts

**Files:**
- Modify: `src/transcription/types.ts`
- Modify: `src/transcription/pipeline.test.ts`
- Test: `src/transcription/pipeline.test.ts`

**Interfaces:**
- Produces `ActualSource` including `deepinfra_whisper`.
- Produces `ProviderUnavailableError` with provider and retryable reason.
- Produces `AudioTranscriber` accepting `(audioFile, language)`.

- [ ] **Step 1: Write failing tests** for a DeepInfra-produced result and for a retryable provider failure that advances to the next provider.
- [ ] **Step 2: Run `npm test -- src/transcription/pipeline.test.ts`**; expect missing source/type failures.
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
- [ ] **Step 2: Run `npm test -- src/transcription/deepinfra.test.ts`**; expect module-not-found failure.
- [ ] **Step 3: Implement the adapter with native `fetch` and `FormData`**, using `Authorization: Bearer`, model `openai/whisper-large-v3`, 15-minute request timeout, and no secret logging.
- [ ] **Step 4: Re-run the focused test**; expect PASS.
- [ ] **Step 5: Commit** with message `feat: add DeepInfra Whisper adapter`.

### Task 3: Add audio chunking and three-provider fallback

**Files:**
- Modify: `src/transcription/pipeline.ts`
- Modify: `src/transcription/pipeline.test.ts`
- Create: `src/transcription/chunks.ts`
- Create: `src/transcription/chunks.test.ts`

**Interfaces:**
- `splitAudio(audioPath, durationSeconds)` creates 1,200-second chunks with three-second overlap.
- `transcribeAudioChain(options, deps)` selects Groq, DeepInfra, then local Whisper.

- [ ] **Step 1: Write failing tests** for the 7,200-second acceptance boundary, 7,201-second rejection, chunk boundaries, Groq-to-DeepInfra failover, DeepInfra-to-local failover, and terminal validation errors.
- [ ] **Step 2: Run focused tests**; expect failures because chunking and DeepInfra injection do not exist.
- [ ] **Step 3: Implement the smallest chunk splitter and pipeline changes**; preserve current 256 MB download guard, clean all chunks in `finally`, and keep local lock semantics.
- [ ] **Step 4: Re-run focused tests**; expect PASS.
- [ ] **Step 5: Commit** with message `feat: add chunked transcription provider fallback`.

### Task 4: Add durable job store and single worker

**Files:**
- Create: `src/jobs/store.ts`
- Create: `src/jobs/worker.ts`
- Create: `src/jobs/store.test.ts`
- Create: `src/jobs/worker.test.ts`

**Interfaces:**
- `JobStore.createOrGet(input): TranscriptionJob` deduplicates active equivalent jobs.
- `JobStore.get(jobId): TranscriptionJob | undefined` returns sanitized job state.
- `JobStore.cancel(jobId): TranscriptionJob | undefined` is idempotent.
- `TranscriptionWorker.enqueue(jobId): void` processes one queued job at a time.

- [ ] **Step 1: Write failing store tests** for creation, active deduplication, terminal-result preservation, cancellation, and restart recovery.
- [ ] **Step 2: Run `npm test -- src/jobs/store.test.ts src/jobs/worker.test.ts`**; expect module-not-found failure.
- [ ] **Step 3: Add the smallest `node:sqlite`-backed store and worker** with service-owned state path, state transition validation, and restart recovery.
- [ ] **Step 4: Write failing worker tests** for progress updates, provider provenance, cleanup on terminal states, and no local parallelism.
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
- `get_transcript` returns pending structured content when captions are unavailable.

- [ ] **Step 1: Write failing handler and contract tests** for all four lifecycle tools, authorization, invalid job IDs, pending result shape, and no provider error leakage.
- [ ] **Step 2: Run `npm test -- src/tools/handlers.test.ts src/superset-contract.test.ts`**; expect missing-tool failures.
- [ ] **Step 3: Implement contracts and handlers** using the job store, keeping captions synchronous and returning a five-second poll interval for active jobs.
- [ ] **Step 4: Update snapshots deliberately and rerun focused tests**; expect PASS.
- [ ] **Step 5: Commit** with message `feat: expose async transcription lifecycle tools`.

### Task 6: Wire runtime configuration and documentation

**Files:**
- Modify: `src/http.ts`
- Modify: `docs/tool-contract.md`
- Modify: `docs/remote-mcp.md`
- Modify: service drop-in under `/home/austin/.config/systemd/user/youtube-remote-mcp.service.d/`

**Interfaces:**
- Runtime receives BWS secret IDs, state directory, and job worker configuration.

- [ ] **Step 1: Write a failing runtime construction test** proving no job worker starts until the HTTP service is initialized and BWS values are not required during module import.
- [ ] **Step 2: Run the focused runtime test**; expect failure.
- [ ] **Step 3: Wire service-owned state, worker lifecycle, `GROQ_BWS_SECRET_ID`, and `DEEPINFRA_BWS_SECRET_ID`**; do not add secret values to source or unit files.
- [ ] **Step 4: Update public tool/deployment docs** with async use and 2-hour limit.
- [ ] **Step 5: Run runtime test and typecheck**; expect PASS.
- [ ] **Step 6: Commit** with message `feat: configure async transcription runtime`.

### Task 7: Verify and deploy

**Files:**
- Modify: none unless verification exposes a defect

- [ ] **Step 1: Run `npm test`, `npm run typecheck`, and `npm run build`**; expect zero failures.
- [ ] **Step 2: Run an authenticated loopback MCP probe** for tool listing, a synchronous metadata request, and lifecycle-tool validation; do not print bearer values.
- [ ] **Step 3: Run a short opt-in live provider canary** after BWS secret ID configuration; record source and elapsed time only.
- [ ] **Step 4: Restart the user service using its existing deployment procedure and verify health, ready state, journal cleanliness, and public OAuth-proxy MCP round trip.**
- [ ] **Step 5: Commit any verification-only documentation change** with message `docs: record async transcription verification`.
