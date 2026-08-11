# Tasks 3b/4b: pipeline and worker integration report

## Outcome

The production audio chain now validates the exact 7,200-second boundary before
download, downloads once, splits serially, and transcribes each chunk through
Groq, DeepInfra, then local Whisper. Only retryable unavailability, HTTP 429,
HTTP 5xx, network, and timeout failures advance to the next provider. Terminal
authentication, validation, empty-result, and unrelated failures stop the job.

The final result records the actual source, uses `mixed_whisper` across provider
boundaries, and includes per-provider chunk counts. Timestamped segments use the
existing timeline-only merger; when an adapter has no timestamped segments, the
pipeline preserves complete chunk text without text-based deduplication or
fabricated clipping.

The new worker processes one queued job at a time, forwards sanitized progress,
owns one active `AbortController`, and commits results only after successful
completion. Queued and running cancellation, failure, restart-recovered jobs,
no-partial-result behavior, serial execution, and finally cleanup are covered.

The store now hardens compatible state-directory and database permissions to
0700/0600 before creating a pre-migration backup. The future-schema check still
runs first and leaves the database, directory modes, and file set unchanged.

## TDD evidence

1. Pipeline RED: the focused run exited 1 with the eight legacy tests passing
   and all thirteen initial chain tests failing because `transcribeAudioChain`
   did not exist.
2. Worker RED: the focused run exited 1 before collecting tests because
   `src/jobs/worker.ts` did not exist.
3. Store RED: 14 tests passed and the permission-order regression failed after
   observing 0775/0664 at backup time instead of the required 0700/0600.
4. Retry-boundary RED: 21 pipeline tests passed and two failed because status
   600 and a non-network `TypeError` incorrectly fell through to DeepInfra.
5. Focused GREEN: pipeline and chunks passed 41 tests before the retry-boundary
   strengthening; jobs passed 20 tests. The final pipeline-only run passed 24
   tests after the classifier was narrowed.
6. Typecheck passed with `tsc --noEmit` after the final cancellation and retry
   wiring.
7. Final full non-watch suite passed 17 files and 115 tests. Final typecheck and
   diff whitespace checks passed with no errors.

## 7,200-second chunk coverage finding

A requested regression now proves that an exact 7,200-second input ends with
the range 7,182-7,200 and has continuous overlap coverage from zero. Contrary
to the reported suspected gap, this test was GREEN against the pre-integration
`chunks.ts` at HEAD `4e85c61`; the existing implementation already included
the final range. The regression was retained and no artificial production
change was made to the correct chunk planner.

## Cancellation and cleanup

The same caller signal reaches yt-dlp, ffmpeg, injected provider adapters,
DeepInfra fetch, the Groq SDK request options, and the local Python child. Chunk
and download cleanup both run after success, failure, or cancellation. Cleanup
failures never replace a primary cancellation or provider failure; they are
retained as error metadata, while cleanup-only failure remains visible.

## Scope and verification notes

- Changed only pipeline, worker, their focused tests, the store permission-order
  fix/test, the 7,200-second chunk regression test, and this report.
- MCP handlers, HTTP, runtime, Docker, deployment, and service state were not
  touched.
- Existing synchronous source selection and local lock behavior remain intact.
- No TestSprite project configuration is present, so no TestSprite run applies.
- No reviewer review was requested or performed, per task direction.
- No live provider call, secret read, push, or deployment was performed.
