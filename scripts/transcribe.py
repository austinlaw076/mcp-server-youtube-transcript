#!/usr/bin/env python3
"""Transcribe one local audio file with a local faster-whisper model."""

import argparse
import json
import os
import sys

from faster_whisper import WhisperModel


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True)
    parser.add_argument("--model", default=os.environ.get("WHISPER_MODEL", "base"))
    parser.add_argument("--language")
    arguments = parser.parse_args()

    model = WhisperModel(
        arguments.model,
        device="cpu",
        compute_type="int8",
        download_root=os.environ.get(
            "WHISPER_DOWNLOAD_ROOT", "/home/austin/.cache/yt-transcript-mcp/whisper"
        ),
    )
    segments, info = model.transcribe(
        arguments.audio,
        language=arguments.language,
        vad_filter=True,
        condition_on_previous_text=True,
    )
    text = "".join(segment.text for segment in segments).strip()
    if not text:
        raise RuntimeError("Whisper returned an empty transcript")

    print(
        json.dumps(
            {
                "text": text,
                "language": info.language,
                "language_probability": info.language_probability,
                "model": arguments.model,
                "engine": "faster-whisper",
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Whisper transcription failed: {error}", file=sys.stderr)
        raise SystemExit(1)
