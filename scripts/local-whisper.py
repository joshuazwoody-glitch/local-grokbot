import json
import os
import sys

from faster_whisper import WhisperModel

MODEL_NAME = os.environ.get("WHISPER_MODEL", "base")

def load_model():
    return WhisperModel(MODEL_NAME, device="cpu", compute_type="int8")

def main():
    if len(sys.argv) == 2 and sys.argv[1] == "--warmup":
        load_model()
        print(json.dumps({"ok": True, "model": MODEL_NAME}))
        return

    if len(sys.argv) < 3:
        raise SystemExit("usage: local-whisper.py AUDIO_FILE LANGUAGE")

    audio_path = sys.argv[1]
    language = sys.argv[2]
    model = load_model()
    segments, info = model.transcribe(
        audio_path,
        language=None if language == "auto" else language,
        beam_size=5,
        vad_filter=True,
    )
    text = " ".join(segment.text.strip() for segment in segments).strip()
    print(json.dumps({"text": text, "language": info.language}))

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        raise
