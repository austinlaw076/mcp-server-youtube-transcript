# YouTube MCP Superset Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebase the service on pinned upstream commit `50b21f90884fc02a3c3f4adef587ba6c6f87be3b` and produce a tested tool-contract superset without disturbing the current dirty checkout.

**Architecture:** Build in an isolated worktree rooted at the pinned `kimtaeyoon83` commit. Port the current custom behavior behind focused adapters, then expose one transport-independent tool registry consumed later by stdio and HTTP entrypoints.

**Tech Stack:** Node.js 20+, TypeScript 5.6+, MCP TypeScript SDK v1.29.0, Vitest, yt-dlp, Groq SDK, faster-whisper CPU INT8, TwelveLabs SDK.

## Global Constraints

- Preserve `source=auto|youtube_subtitles|whisper|groq_whisper` and always return the actual
  source (`youtube_subtitles`, `groq_whisper`, or `whisper`; never `auto`).
- `source=whisper` is local CPU-only and must never call Groq or Gemini.
- `source=groq_whisper` is the legacy direct-Groq mode and calls local Whisper
  only after an explicit typed Groq-unavailable result, never after Groq 429,
  authentication, timeout, or parse failures.
- `source=auto` enters Groq Whisper then local faster-whisper only after an
  explicit `SubtitleUnavailableError`; 429, authentication, timeout, parse, and
  other backend failures return without fallback. Local Whisper follows Groq
  only on an explicit typed Groq-unavailable result, never those failures.
- Preserve new-base language selection, timestamps, ad filtering, Shorts/video-ID inputs, structured content, and annotations.
- Preserve `get_video_info` and support both YouTube and direct media URLs in `analyze_video`.
- Do not modify, stash, reset, or clean the existing dirty checkout.
- Do not commit credentials, BWS values, downloaded media, `.codegraph`, or generated `dist` output.

---

### Task 1: Create the isolated migration worktree and evidence snapshot

**Files:**
- Create: `docs/migration/upstream-baseline.md`
- Create outside repository: a zstd archive and binary diff under a fresh `mktemp -d`

**Interfaces:**
- Consumes: current dirty checkout and upstream commit `50b21f9`
- Produces: clean migration worktree plus immutable paths to the legacy source snapshot

- [ ] **Step 1: Record current evidence without changing it**

Run `git status --short`, `git diff --binary`, `rg --files src scripts`, and the current test command from the existing checkout. Save the diff and a zstd-compressed source archive in a fresh temporary directory; print the exact paths.

- [ ] **Step 2: Add and fetch the new upstream**

Run `git remote add kim-upstream https://github.com/kimtaeyoon83/mcp-server-youtube-transcript.git` only if absent, then `git fetch kim-upstream 50b21f90884fc02a3c3f4adef587ba6c6f87be3b` and verify the fetched object hash exactly.

- [ ] **Step 3: Create an isolated worktree**

Use the `superpowers:using-git-worktrees` skill. Create branch `feat/auth0-remote-mcp-superset` from the pinned commit; confirm `GIT_DIR != GIT_COMMON` and a clean status.

- [ ] **Step 4: Document provenance**

Write `docs/migration/upstream-baseline.md` with the pinned hash, upstream URL, legacy snapshot paths, initial Node/npm versions, and initial build result.

- [ ] **Step 5: Commit**

Commit only `docs/migration/upstream-baseline.md` as `docs: record upstream migration baseline`.

### Task 2: Establish characterization tests for the upstream contract

**Files:**
- Create: `vitest.config.ts`
- Create: `src/youtube-fetcher.test.ts`
- Create: `src/tool-contract.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: upstream `extractYoutubeId`, subtitle formatting, and `TOOLS`
- Produces: executable assertions for language, timestamps, ad filtering, URL handling, structured output, and annotations

- [ ] **Step 1: Add the test runner and scripts**

Add Vitest as a dev dependency and scripts `test`, `test:watch`, and `typecheck`. Configure Node environment and include `src/**/*.test.ts`.

- [ ] **Step 2: Write failing characterization tests**

Export only the minimum units needed for testing. Assert regular URLs, Shorts URLs, direct IDs, timestamp formats below/above one hour, language fallback metadata, ad-filter counts, and both upstream tool annotations.

- [ ] **Step 3: Run tests and confirm failures are export/seam failures**

Run `npm test -- --run`; expected failures must identify inaccessible units, not behavior mismatches.

- [ ] **Step 4: Add minimal exports without changing behavior**

Export the extractor, tool registry, and pure transcript formatter. Do not alter network logic.

- [ ] **Step 5: Run tests, typecheck, and build**

Run `npm test -- --run`, `npm run typecheck`, and `npm run build`; all must pass.

- [ ] **Step 6: Commit**

Commit test configuration, tests, package metadata, and minimal exports as `test: characterize upstream youtube tool contract`.

### Task 3: Extract a transport-independent server factory

**Files:**
- Create: `src/tools/contracts.ts`
- Create: `src/tools/handlers.ts`
- Create: `src/server.ts`
- Modify: `src/index.ts`
- Test: `src/server.test.ts`

**Interfaces:**
- Consumes: upstream tool definitions and handlers
- Produces: `createTranscriptServer(deps?: ToolDependencies): Server` and `handleToolCall(name, args, context): Promise<CallToolResult>`

- [ ] **Step 1: Write a failing server-factory test**

Assert that two calls to `createTranscriptServer()` return independent server instances with identical tool lists, and that importing `src/server.ts` does not attach signal handlers or start stdio.

- [ ] **Step 2: Run the focused test**

Run `npm test -- --run src/server.test.ts`; expect failure because the factory does not exist.

- [ ] **Step 3: Move contracts and handlers behind explicit interfaces**

Define `ToolDependencies` for subtitles, transcription, metadata, and analysis adapters. Keep the factory side-effect free. Keep signal handling and `StdioServerTransport` only in `src/index.ts`.

- [ ] **Step 4: Run characterization and factory tests**

Run all tests, typecheck, and build. Tool schemas and outputs must remain unchanged.

- [ ] **Step 5: Commit**

Commit as `refactor: separate youtube tool core from stdio transport`.

### Task 4: Port transcript source selection and Whisper fallbacks

**Files:**
- Create: `src/transcription/types.ts`
- Create: `src/transcription/groq.ts`
- Create: `src/transcription/local-whisper.ts`
- Create: `src/transcription/pipeline.ts`
- Create: `scripts/transcribe.py`
- Modify: `src/tools/contracts.ts`
- Modify: `src/tools/handlers.ts`
- Test: `src/transcription/pipeline.test.ts`
- Test: `src/tool-contract.test.ts`

**Interfaces:**
- Produces: `transcribe(options): Promise<TranscriptResult>` where `TranscriptResult` includes `text`, `source`, `engine`, `model`, `language`, and applied-option metadata
- Consumes: BWS-injected `GROQ_API_KEY`; local faster-whisper runtime

- [ ] **Step 1: Write the fallback-matrix tests**

Use injected fakes to assert: subtitle success stops fallback;
`SubtitleUnavailableError` alone starts Groq then (only on typed
Groq-unavailable) local Whisper; subtitle/Groq 429, authentication, timeout,
and parse failures never fall back; `source=whisper` calls local only;
`source=groq_whisper` calls Groq directly then local only on typed
Groq-unavailable. Contract-test all four input modes (`auto`,
`youtube_subtitles`, `whisper`, `groq_whisper`); `source=youtube_subtitles`
never downloads audio; every result reports exactly
`youtube_subtitles`, `groq_whisper`, or `whisper`, never `auto`.

- [ ] **Step 2: Run tests and confirm missing pipeline failure**

Run `npm test -- --run src/transcription/pipeline.test.ts` and verify it fails because `transcribe` is absent.

- [ ] **Step 3: Implement typed adapters and minimal pipeline**

Port the existing Groq `whisper-large-v3-turbo` adapter, isolated temporary audio handling, and local Python faster-whisper CPU INT8 adapter. Limit local transcription to one concurrent job.

- [ ] **Step 4: Merge new-base transcript options**

Add `source` to `get_transcript`. Apply `lang`, timestamps, and chapter filtering when subtitle timing data exists; return explicit `applied_options` booleans when fallback text lacks chapter timing.

- [ ] **Step 5: Run unit tests and a controlled local CPU canary**

Run all tests, typecheck, build, then one short fixture through `source=whisper`.
Confirm no Groq request and actual `source=whisper` metadata. Cover Groq with
the fake-provider contract; run a real provider-quota canary only when separately
approved.

- [ ] **Step 6: Commit**

Commit as `feat: add auditable groq and local whisper fallback pipeline`.

### Task 5: Port video metadata as `get_video_info`

**Files:**
- Create: `src/video/metadata.ts`
- Modify: `src/tools/contracts.ts`
- Modify: `src/tools/handlers.ts`
- Test: `src/video/metadata.test.ts`
- Test: `src/tool-contract.test.ts`

**Interfaces:**
- Produces: `getVideoInfo(url): Promise<VideoInfo>` with title, description, uploader, dates, counts, channel, tags, thumbnail, and canonical URL

- [ ] **Step 1: Write failing argument and parsing tests**

Assert invalid hosts are rejected before process execution and a recorded yt-dlp JSON fixture maps to the documented `VideoInfo` fields.

- [ ] **Step 2: Run focused tests**

Run the metadata and tool-contract tests; expect missing adapter/tool failures.

- [ ] **Step 3: Port the bounded yt-dlp metadata adapter**

Use argument-array process spawning, explicit timeout, isolated temporary directory, and cleanup in `finally`. Do not invoke a shell.

- [ ] **Step 4: Register the tool with read-only annotations and structured output**

Require `url`, return both text and structured content, and sanitize provider errors.

- [ ] **Step 5: Run full verification and commit**

Run tests, typecheck, and build; commit as `feat: restore youtube video metadata tool`.

### Task 6: Merge direct-URL and YouTube analysis paths

**Files:**
- Modify: `src/twelvelabs-analyzer.ts`
- Create: `src/video/input.ts`
- Modify: `src/tools/handlers.ts`
- Test: `src/video/input.test.ts`
- Test: `src/twelvelabs-analyzer.test.ts`

**Interfaces:**
- Produces: `resolveAnalysisInput(url): Promise<{ kind: 'direct'|'upload'; value: string; cleanup(): Promise<void> }>`
- Consumes: direct media URL or validated YouTube URL; BWS-injected `TWELVELABS_API_KEY`

- [ ] **Step 1: Write failing routing and cleanup tests**

Assert direct `.mp4/.mov/.webm` URLs stay remote, YouTube URLs use bounded yt-dlp download, unrelated URLs are rejected, and cleanup runs on success and failure.

- [ ] **Step 2: Run focused tests and confirm failure**

Run both new test files; expect missing resolver behavior.

- [ ] **Step 3: Implement the input resolver and analyzer integration**

Preserve upstream Pegasus model validation while porting the current YouTube download/upload flow. Keep TwelveLabs asset-retention disclosure in results.

- [ ] **Step 4: Run mock tests plus one explicitly approved quota canary**

Run all offline tests first. Run a real TwelveLabs canary only when a short user-approved test video and quota use are confirmed.

- [ ] **Step 5: Commit**

Commit as `feat: support direct and youtube video analysis inputs`.

### Task 7: Prove the superset contract and update operator documentation

**Files:**
- Modify: `README.md`
- Create: `docs/tool-contract.md`
- Test: `src/superset-contract.test.ts`

**Interfaces:**
- Consumes: all three merged tools
- Produces: stable contract baseline for the Remote MCP/Auth0 plan

- [ ] **Step 1: Add a single contract snapshot test**

Snapshot tool names, required inputs, the four-value source enum (`auto`,
`youtube_subtitles`, `whisper`, `groq_whisper`), output metadata fields,
scopes-to-be-added, and annotations. Assert exactly `get_transcript`,
`get_video_info`, and `analyze_video`.

- [ ] **Step 2: Run all verification**

Run tests, typecheck, build, and stdio MCP Inspector/list-tools probe. Confirm stdout contains protocol only and diagnostics use stderr.

- [ ] **Step 3: Document behavior and migration provenance**

Document every input, fallback order, external data transfer, BWS dependency, and actual-source fields.

- [ ] **Step 4: Commit**

Commit as `docs: publish youtube mcp superset contract`.
