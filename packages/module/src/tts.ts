import type { TtsAudioMessage } from "@virtual-dm/shared";

/**
 * Read-aloud for Foundry.
 *
 * Preferred path: the server synthesizes Piper WAV audio offline and sends it
 * as `ttsAudio` messages. The Web Speech API stays available as a fallback for
 * systems without the server-side Piper setup.
 */

const WEB_SPEECH_MAX_CHARS = 500;
const NARRATOR_ALIASES = new Set(["spielleiter", "erzähler", "erzaehler", "erzählung"]);

let playbackQueue: Promise<void> = Promise.resolve();
let playbackGeneration = 0;
let currentAudio: HTMLAudioElement | null = null;

/** Web Speech fallback; no model, no server. Long text is chunked, not truncated. */
export function speakText(text: string, speaker: string): void {
  const synthesis = speechSynthesis;
  if (typeof synthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") {
    return;
  }

  const chunks = splitSpeechText(text, WEB_SPEECH_MAX_CHARS);
  if (chunks.length === 0) {
    return;
  }

  const voice = germanVoice(synthesis);
  const stableVoice = speakerVoice(speaker, synthesis.getVoices());
  const basePitch = speakerPitch(speaker);

  for (const chunk of chunks) {
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.lang = "de-DE";
    utterance.rate = 0.98;
    // A stable, name-derived pitch/voice makes narrator and NPCs audibly
    // distinct without requiring per-character configuration.
    utterance.pitch = basePitch;
    utterance.voice = stableVoice ?? voice;
    synthesis.speak(utterance);
  }
}

function speakerPitch(speaker: string): number {
  const name = speaker.trim().toLowerCase();
  if (NARRATOR_ALIASES.has(name)) return 1;
  const seed = hash(name);
  return 0.88 + (seed % 7) * 0.04;
}

function speakerVoice(speaker: string, voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (NARRATOR_ALIASES.has(speaker.trim().toLowerCase())) return null;
  const german = voices.filter((voice) => voice.lang.toLowerCase().startsWith("de"));
  if (german.length === 0) return null;
  const seed = hash(speaker.trim().toLowerCase());
  return german[seed % german.length] ?? null;
}

/** Split at sentence/word boundaries; the Web Speech API has no length cap. */
function splitSpeechText(text: string, maxChars: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length === 0) return [];
  if (clean.length <= maxChars) return [clean];

  const sentences =
    clean
      .match(/[^.!?]+[.!?]+(?:["'»)\]]+)?\s*|[^.!?]+$/g)
      ?.map((s) => s.trim())
      .filter(Boolean) ?? [clean];
  const chunks: string[] = [];
  let current = "";

  const pushCurrent = (): void => {
    if (current.length > 0) {
      chunks.push(current);
      current = "";
    }
  };

  for (const sentence of sentences) {
    let rest = sentence;
    while (rest.length > maxChars) {
      pushCurrent();
      const window = rest.slice(0, maxChars);
      const sentenceEnd = Math.max(
        window.lastIndexOf(". "),
        window.lastIndexOf("! "),
        window.lastIndexOf("? "),
      );
      const wordEnd = window.lastIndexOf(" ");
      const cut = sentenceEnd > maxChars * 0.35 ? sentenceEnd + 1 : wordEnd > maxChars * 0.35 ? wordEnd : maxChars;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    const candidate = current.length === 0 ? rest : `${current} ${rest}`.trim();
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      pushCurrent();
      current = rest;
    }
  }
  pushCurrent();
  return chunks;
}

/** Queue server-generated audio so several speakers play in chat order. */
export function playTtsAudio(message: TtsAudioMessage): void {
  const audio = message.audio.trim();
  if (audio.length === 0) {
    return;
  }

  const generation = playbackGeneration;
  playbackQueue = playbackQueue
    .then(() => (generation === playbackGeneration ? playAudio(audio) : undefined))
    .catch((error: unknown) => console.warn("virtual-dm | TTS playback failed", error));
}

/** Stop both queued Piper audio and any Web Speech utterance. */
export function stopSpeaking(): void {
  playbackGeneration += 1;
  if (currentAudio !== null) {
    currentAudio.pause();
    currentAudio.src = "";
    currentAudio = null;
  }
  if (typeof speechSynthesis !== "undefined") {
    speechSynthesis.cancel();
  }
}

async function playAudio(base64: string): Promise<void> {
  const bytes = base64ToBytes(base64);
  const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" }));
  const audio = new Audio(url);
  currentAudio = audio;

  try {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve();
      };
      audio.addEventListener("ended", finish, { once: true });
      audio.addEventListener("error", finish, { once: true });
      void audio.play().catch((error: unknown) => {
        console.warn("virtual-dm | Could not play TTS audio", error);
        finish();
      });
    });
  } finally {
    if (currentAudio === audio) {
      currentAudio = null;
    }
    audio.pause();
    audio.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function germanVoice(synthesis: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = synthesis.getVoices();
  const german = voices.filter((voice) => voice.lang.toLowerCase().startsWith("de"));
  return (
    german.find((voice) => /natural|neural/i.test(voice.name)) ??
    german.find((voice) => voice.lang.toLowerCase() === "de-de") ??
    german[0] ??
    null
  );
}

function hash(value: string): number {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) >>> 0;
  }
  return result;
}
