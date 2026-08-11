# Task 5: asynchronous MCP lifecycle tools report

## Outcome

The MCP surface now exposes `start_transcription`,
`get_transcription_status`, `get_transcription_result`, and
`cancel_transcription`. `start_transcription(strategy=auto)` attempts YouTube
captions synchronously and creates or reuses a durable audio job only when the
caption pipeline reports typed subtitle unavailability. Other caption failures
remain failures and do not queue audio work.

All lifecycle dependencies are injected. Queue creation uses the existing
`JobStore`, execution and cancellation use the existing `TranscriptionWorker`,
and duplicate queued enqueue calls remain idempotent at the worker boundary.
The existing `get_transcript` implementation and its explicit `whisper` and
`youtube_subtitles` meanings are unchanged.

## Public behavior and safety

- Active jobs return a five-second polling interval.
- All lifecycle inputs validate UUIDv4 job ids before touching the store or
  worker.
- Status and incomplete result reads expose no transcript text, stored result,
  provider exception, authorization header, or private path.
- Completed result reads return transcript text plus allowlisted source and
  provider chunk-count metadata only. `mixed_whisper` is advertised.
- Failed jobs expose only `Transcription failed`; missing jobs and dependency
  failures use fixed MCP errors.
- Global queue-capacity rejection maps to a fixed tenant-capacity response.
- Start and cancel are explicitly mutating; status and result are read-only.
  Lifecycle tools reuse the existing `transcript:read` authorization boundary.

## TDD evidence

1. RED was re-demonstrated during takeover in an isolated clone at pre-Task5
   `d9b3771`. Applying the final handler and contract tests without production
   changes produced 12 failures and 5 legacy passes. Eleven failures reported
   missing lifecycle tools; the contract failure still exposed only three tools.
2. Final focused non-watch tests passed all 17 tests. The legacy compatibility
   case exercises all four existing `get_transcript` modes: `auto`,
   `youtube_subtitles`, `whisper`, and `groq_whisper`.
3. Final full non-watch suite passed all 127 tests. Final `tsc --noEmit` and
   `git diff --check` passed.

## Scope and exclusions

- Production changes are limited to tool contracts and handlers. Test changes
  cover handlers, contract snapshots, exports, and server tool listing.
- JobStore, worker, provider pipeline, runtime wiring, HTTP configuration,
  Docker, systemd, and deployment files were not changed.
- No provider, YouTube, BWS, or local Whisper process was called by these tests.
- No TestSprite project configuration is present, so no TestSprite run applies.
- No review, live canary, deployment, or push was performed, per task direction.
