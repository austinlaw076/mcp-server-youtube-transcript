# YouTube MCP tool contract

## Tools

1. `get_transcript`
2. `get_video_info`
3. `analyze_video`

## get_transcript

Inputs:
- `url` (required): YouTube URL or ID
- `lang` (default `en`)
- `include_timestamps` (default `false`)
- `strip_ads` (default `true`)
- `source`: `auto | youtube_subtitles | whisper | groq_whisper` (default `auto`)

Actual `source` in results is never `auto`. It is exactly one of:
- `youtube_subtitles`
- `groq_whisper`
- `whisper`

Fallback matrix:
- `auto`: captions first; only `SubtitleUnavailableError` enters Groq then local Whisper. Local Whisper after Groq only on typed `GroqUnavailableError`. Never fallback on 429/auth/timeout/parse.
- `youtube_subtitles`: captions only, no audio download
- `whisper`: local faster-whisper CPU INT8 only (never Groq)
- `groq_whisper`: Groq direct; local only on typed Groq-unavailable

`applied_options` reports whether lang/timestamps/strip_ads were actually applied.

## get_video_info

Bounded `yt-dlp --dump-single-json` metadata for a YouTube URL.

## analyze_video

- Direct `.mp4/.mov/.webm` URLs stay remote (`kind=direct`) only when they are public HTTPS URLs without credentials or `localhost`/`*.localhost`/private/link-local/unspecified/multicast literal IP addresses.
- YouTube URLs are downloaded under size/duration limits then uploaded (`kind=upload`)
- TwelveLabs may retain uploaded assets; results disclose retention
- Direct-media validation does not resolve DNS or fetch URLs on the MCP host. DNS answers and third-party redirects are enforced by the downstream TwelveLabs request path; network egress and redirect policy remain an external deployment responsibility.

## External data / secrets

- Groq: `GROQ_API_KEY` or BWS `GROQ_BWS_SECRET_ID`
- TwelveLabs: `TWELVELABS_API_KEY` or BWS `TWELVELABS_BWS_SECRET_ID`
- Local Whisper: `WHISPER_PYTHON`, `WHISPER_MODEL`, `scripts/transcribe.py`
- yt-dlp on PATH

## Enforced OAuth scopes (HTTP service)

- `transcript:read` → get_transcript, get_video_info
- `video:analyze` → analyze_video
