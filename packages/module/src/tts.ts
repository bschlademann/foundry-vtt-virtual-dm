import type { TtsAudioMessage } from "@virtual-dm/shared";

/**
 * Read-aloud for Foundry.
 *
 * Preferred path: the server synthesizes Piper WAV audio offline and sends it
 * as `ttsAudio` messages. The Web Speech API stays available as a fallback for
 * systems without the server-side Piper setup.
 */

let playbackQueue: Promise<void> = Promise.resolve();
let playbackGeneration = 0;
let currentAudio: HTMLAudioElement | null = null;

/** Web Speech fallback; no model, no server. */
export function speakText(text: string, speaker: string): void {
  const synthesis = speechSynthesis;
  if (typeof synthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") {
    return;
  }

  const clean = text.trim();
  if (clean.length === 0) {
    return;
  }

  const utterance = new SpeechSynthesisUtterance(clean.slice(0, 1500));
  utterance.lang = "de-DE";
  utterance.rate = 0.98;

  // A stable, small pitch offset makes narrator, NPCs and the player audibly
  // distinct without needing per-character voice settings.
  const seed = hash(speaker);
  utterance.pitch = 0.88 + (seed % 7) * 0.04;

  const voice = germanVoice(synthesis);
  if (voice !== null) {
    utterance.voice = voice;
  }

  synthesis.speak(utterance);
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
