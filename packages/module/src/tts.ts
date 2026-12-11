/**
 * Read-aloud via the browser's Web Speech API.
 *
 * This deliberately uses no model and no server: Foundry runs in Chromium, and
 * the operating system ships usable German voices. TTS is opt-in through the
 * module setting and should never block the turn.
 */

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

export function stopSpeaking(): void {
  if (typeof speechSynthesis !== "undefined") {
    speechSynthesis.cancel();
  }
}

function germanVoice(synthesis: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = synthesis.getVoices();
  return (
    voices.find((voice) => voice.lang.toLowerCase() === "de-de") ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith("de")) ??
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
