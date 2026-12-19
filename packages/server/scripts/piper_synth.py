"""Long-lived Piper synthesizer for the Virtual DM server.

One process loads the model once, then answers newline-delimited JSON requests
on stdin. Keeping the model hot avoids a process start per narration line, and
using JSON lines keeps the Node side free of Python-specific parsing.

Request:  {"id":"1","text":"...","emotion":"neutral"}
Response: {"id":"1","audio":"<base64 WAV>"} or {"id":"1","error":"..."}
"""

import base64
import io
import json
import sys
import wave

from piper_tts import PiperVoice
from piper_tts.config import SynthesisConfig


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
            config = SynthesisConfig(speaker_id=speaker_id)

            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as wav_file:
                voice.synthesize_wav(text, wav_file, syn_config=config)

            response = {
                "id": request_id,
                "audio": base64.b64encode(buffer.getvalue()).decode("ascii"),
            }
        except Exception as error:  # noqa: BLE001 - a bad line must not kill the worker
            response = {"id": request_id, "error": str(error)}

        print(json.dumps(response, ensure_ascii=False), flush=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
