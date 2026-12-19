"""Long-lived Piper synthesizer for the Virtual DM server.

One process loads the model once, then answers newline-delimited JSON requests
on stdin. Keeping the model hot avoids a process start per narration line, and
using JSON lines keeps the Node side free of Python-specific parsing.

Request:  {"id":"1","text":"...","emotion":"neutral",
           "sentence_silence":0.25,"length_scale":1.0}
Response: {"id":"1","audio":"<base64 WAV>"} or {"id":"1","error":"..."}
"""

import base64
import io
import json
import sys
import wave

from piper_tts import PiperVoice
from piper_tts.config import SynthesisConfig

# Piper's sentence_silence is inserted *between* sentences, never after the
# final one. Every chat line is its own WAV, so a line ending in punctuation
# needs a tail to give the next speaker the same pause.
SENTENCE_END_CHARS = tuple('.!?:;…"“”‘’»«')

# Node writes the JSON lines as UTF-8. On Windows Python otherwise decodes stdin
# with cp1252: "ü" becomes "Ã¼" and espeak says "Tilde" instead of the umlaut.
for stream in (sys.stdin, sys.stdout, sys.stderr):
    if hasattr(stream, "reconfigure"):
        stream.reconfigure(encoding="utf-8")


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: piper_synth.py <model.onnx>", file=sys.stderr)
        return 2

    voice = PiperVoice.load(sys.argv[1])
    speaker_map = voice.config.speaker_id_map or {}
    fallback = speaker_map.get("neutral", next(iter(speaker_map.values()), 0))

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        request_id = ""
        try:
            request = json.loads(line)
            request_id = str(request.get("id", ""))
            text = str(request.get("text", "")).strip()
            if not text:
                raise ValueError("empty text")

            emotion = str(request.get("emotion", "neutral"))
            speaker_id = speaker_map.get(emotion, fallback)
            sentence_silence = max(0.0, min(1.0, float(request.get("sentence_silence", 0.25))))
            length_scale = max(0.8, min(1.3, float(request.get("length_scale", 1.0))))
            config = SynthesisConfig(
                speaker_id=speaker_id,
                sentence_silence=sentence_silence,
                length_scale=length_scale,
            )

            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as wav_file:
                voice.synthesize_wav(text, wav_file, syn_config=config)
                if sentence_silence > 0 and text.endswith(SENTENCE_END_CHARS):
                    samples = int(wav_file.getframerate() * sentence_silence)
                    wav_file.writeframes(
                        b"\x00" * samples * wav_file.getsampwidth() * wav_file.getnchannels()
                    )

            response = {
                "id": request_id,
                "audio": base64.b64encode(buffer.getvalue()).decode("ascii"),
            }
        except Exception as error:  # noqa: BLE001 - a bad line must not kill the worker
            response = {"id": request_id, "error": str(error)}

        # Keep the JSON line pure ASCII; the WAV payload is base64 anyway.
        print(json.dumps(response, ensure_ascii=True), flush=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
