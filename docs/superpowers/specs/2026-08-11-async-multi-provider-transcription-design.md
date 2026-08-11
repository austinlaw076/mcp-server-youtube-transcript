# Async Multi-Provider Transcription Design

## Goal

Let the remote YouTube MCP return transcripts for videos up to two hours while
keeping ChatGPT-facing requests bounded. Caption retrieval remains synchronous;
audio transcription runs as a durable asynchronous job.

## Scope

- Raise the audio duration limit from 30 minutes to two hours.
- Add Groq, DeepInfra, then local CPU `faster-whisper` provider failover.
- Add MCP tools to start, observe, retrieve, and cancel a transcription job.
- Preserve current `get_transcript`, `get_video_info`, and `analyze_video`
  behavior for existing clients.

Out of scope: changing the OAuth proxy, accepting arbitrary media URLs, adding
parallel local Whisper execution, or persisting API-key values.

## User-visible behavior

`get_transcript` retains its current synchronous contract and all existing
`source` meanings. In particular, `source=whisper` remains local-only and
never sends audio to BWS, Groq, or DeepInfra; `source=youtube_subtitles` never
downloads audio. Long-running requests use the new `start_transcription` tool.

New tools provide the lifecycle:

| Tool | Input | Result |
|---|---|---|
| `start_transcription` | YouTube URL, optional language | Existing or newly queued job id and initial status |
| `get_transcription_status` | Job id | Sanitized state, progress, provider, and polling interval |
| `get_transcription_result` | Job id | Transcript on completion; status otherwise |
| `cancel_transcription` | Job id | Idempotent cancellation acknowledgement |

`start_transcription` accepts one new `strategy=auto` input only. It checks
captions first and returns a completed caption result if available; otherwise it
queues the audio chain. Legacy source modes remain exclusive to
`get_transcript` and are not silently reinterpreted.

Completed transcripts expose one actual source: `youtube_subtitles`,
`groq_whisper`, `deepinfra_whisper`, `whisper`, or `mixed_whisper`. The last
value is mandatory when different chunks were transcribed by different
providers; its result metadata includes sanitized per-provider chunk counts.

## Processing design

The service validates and downloads the audio once, rejects videos longer than
7,200 seconds or 256 MiB, then splits it into deterministic 20-minute MP3
chunks with a three-second overlap. A job processes chunks serially so a
cancellation point exists between chunks and local CPU remains bounded. Every
adapter returns timestamped segments. The final result removes only segments
whose timeline falls inside an already-emitted overlap; it never applies
text-based de-duplication, which could delete legitimate repeated speech.

For each chunk, the provider order is:

1. Groq `whisper-large-v3-turbo`.
2. DeepInfra `openai/whisper-large-v3` through its OpenAI-compatible
   `/v1/audio/transcriptions` endpoint.
3. Existing local CPU `faster-whisper` model (`base`, INT8 by default).

A provider advances to the next one only for service availability conditions:
missing configured key, rate limit, timeout, network failure, or HTTP 5xx.
Authentication, validation, empty/invalid provider responses, unsupported media,
and download failures are terminal and reported with a sanitized job error. The
job records the provider that produced every completed chunk; its final source
is the provider only if every chunk used it. Mixed chunks are reported as
`mixed_whisper`, never mislabelled as a local-only transcript.

## Persistence and concurrency

Jobs and their state live in a service-owned SQLite database beneath
`XDG_STATE_HOME` (defaulting to the service state directory), not `/tmp`. The
runtime pins Node.js 22.22 or later and uses its built-in `node:sqlite` module;
this avoids adding a native database dependency to the deployed service.
Audio and intermediate chunks live in a job-specific temporary directory and
are removed after completion, cancellation, or terminal failure. A startup
reconciler marks an interrupted running job as failed with a retryable
"service restarted" status; it never claims a partial transcript is complete.

Only one local Whisper chunk may execute at a time. Cloud provider work has one
job worker by default. This dedicated MCP tenant is reachable only through the
OAuth proxy's single-email allowlist; the backend trusts its injected bearer
and has no direct public listener. Job IDs are UUIDv4 values and the queue
accepts at most one running and one queued job. The HTTP app constructs one job
store and worker at startup and passes those same instances into every
per-request MCP server. `start_transcription` uses an immediate SQLite
transaction plus a partial unique index over the canonical video URL, language,
and options for active states, returning an existing job rather than downloading
the video twice.

Cancelling a queued job is immediate. Cancelling a running job records the
request and aborts the in-flight yt-dlp download, ffmpeg splitter, provider HTTP
request, or local Whisper child process through one propagated `AbortSignal`.
A cancelled job never exposes partial transcript text. Completed job records and
transcripts become unreadable at 24 hours exactly by an expiry check on every
read; a startup and hourly cleanup removes expired rows and files.

## Secrets and observability

`GROQ_BWS_SECRET_ID` and `DEEPINFRA_BWS_SECRET_ID` identify BWS secrets.
The service reads values only at request time using the existing bounded BWS
subprocess pattern. Secret values, authorization headers, paths outside the
service temp directory, and raw provider responses must not reach logs or MCP
results.

Each job emits only sanitized state transitions: queued, downloading,
transcribing, merging, completed, failed, or cancelled. Status returns a
five-second polling interval while active and no ETA claim unless enough chunk
measurements exist to calculate one.

The service state directory is exactly
`/home/austin/.local/state/yt-transcript-mcp`. It holds a versioned SQLite
schema; migrations run in one transaction after a timestamped pre-migration
backup, and an incompatible future schema fails readiness without modification.
The service drop-in grants write access only to this directory, its existing
cache directory, and its private `/tmp`; it removes worktree write access and
sets `PrivateTmp=true`. The service readiness check verifies `yt-dlp`,
`ffmpeg`, the configured local Whisper runtime, state-directory write access,
and construction of the job store. It does not fetch BWS secrets or contact
cloud providers.

## Validation requirements

- Unit tests cover provider order, each fallback class, and terminal error
  classes without live credentials.
- Unit tests cover job deduplication, cancellation, restart recovery, chunk
  progress, and result visibility.
- Tool-contract snapshots cover the four new lifecycle tools and the new source.
- Tool annotations mark status and result reads as read-only, while start and
  cancel are explicitly non-read-only; authorization remains at the outer OAuth
  proxy for remote requests and preserves existing scope behavior for stdio.
- Existing tests, TypeScript typecheck, build, and a loopback MCP probe pass.
- Docker remains supported and both build and runtime stages run Node.js 22.22
  or later; its build proves `node:sqlite` is importable.
- Deployment has a state-db backup, schema gate, drop-in backup, daemon reload,
  authenticated public round trip, controlled restart-recovery test, and a
  documented rollback restoring the prior build/drop-in while retaining a
  forensic copy of the state database.
- A live provider canary is opt-in and uses a short public video only; it never
  prints transcript content or provider credentials to logs.

## References

- [MCP Tasks specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/utilities/tasks.mdx)
- [Groq speech-to-text documentation](https://console.groq.com/docs/speech-to-text)
- [DeepInfra audio transcriptions API](https://docs.deepinfra.com/api-reference/audio/openai-audio-transcriptions)
