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

`get_transcript` first tries YouTube captions as it does today. A successful
caption result is returned in the same tool call. If captions are unavailable,
the call returns a structured pending result containing a `job_id` rather than
holding the ChatGPT HTTP request open.

New tools provide the lifecycle:

| Tool | Input | Result |
|---|---|---|
| `start_transcription` | YouTube URL, optional language | Existing or newly queued job id and initial status |
| `get_transcription_status` | Job id | Sanitized state, progress, provider, and polling interval |
| `get_transcription_result` | Job id | Transcript on completion; status otherwise |
| `cancel_transcription` | Job id | Idempotent cancellation acknowledgement |

The `get_transcript` pending result directs clients to use the status and result
tools. Completed transcripts expose one actual source: `youtube_subtitles`,
`groq_whisper`, `deepinfra_whisper`, or `whisper`.

## Processing design

The service validates and downloads the audio once, rejects videos longer than
7,200 seconds, then splits it into deterministic 20-minute MP3 chunks with a
three-second overlap. A job processes chunks serially so a cancellation point
exists between chunks and local CPU remains bounded. The final result merges
chunk transcripts while removing only overlap duplication.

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
is the first non-local provider only if every chunk used that provider,
otherwise `whisper` is reported with provider provenance in job metadata.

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
job worker by default. `start_transcription` deduplicates an active job by the
canonical video URL, language, and requested options, returning the existing
job id rather than downloading the video twice.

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

## Validation requirements

- Unit tests cover provider order, each fallback class, and terminal error
  classes without live credentials.
- Unit tests cover job deduplication, cancellation, restart recovery, chunk
  progress, and result visibility.
- Tool-contract snapshots cover the four new lifecycle tools and the new source.
- Existing tests, TypeScript typecheck, build, and a loopback MCP probe pass.
- A live provider canary is opt-in and uses a short public video only; it never
  prints transcript content or provider credentials to logs.

## References

- [MCP Tasks specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/utilities/tasks.mdx)
- [Groq speech-to-text documentation](https://console.groq.com/docs/speech-to-text)
- [DeepInfra audio transcriptions API](https://docs.deepinfra.com/api-reference/audio/openai-audio-transcriptions)
