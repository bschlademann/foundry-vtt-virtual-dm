/**
 * Deterministic helpers for the public narration text handed to Piper.
 *
 * Nothing here inspects private state: callers pass only text that was already
 * delivered to the Foundry chat (or to the panel as an OOC answer).
 */

const NARRATOR_ALIASES = new Set(["spielleiter", "erzähler", "erzaehler", "erzählung"]);

/** Emotions that read well for NPC voices; drunk/sleepy/disgusted are avoided. */
const NPC_EMOTIONS = ["amused", "neutral", "neutral", "surprised", "angry", "whisper"] as const;

export const DEFAULT_MAX_CHARS = 1_500;

/** Mirrors the module's chat-to-log conversion, without keeping HTML tags. */
export function plainTextFromChat(content: string): string {
  return content
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/p>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Stable per-speaker emotion, so an NPC keeps the same voice across turns. */
export function emotionForSpeaker(speaker: string): string {
  const name = speaker.trim().toLowerCase();
  if (NARRATOR_ALIASES.has(name)) {
    return "neutral";
  }
  return NPC_EMOTIONS[hash(name) % NPC_EMOTIONS.length] ?? "neutral";
}

/**
 * Split long lines at sentence or word boundaries. Piper handles long input,
 * but short chunks keep WebSocket frames small and playback responsive.
 */
export function splitTtsText(text: string, maxChars = DEFAULT_MAX_CHARS): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length === 0) {
    return [];
  }
  if (clean.length <= maxChars) {
    return [clean];
  }

  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    const sentenceEnd = Math.max(
      window.lastIndexOf(". "),
      window.lastIndexOf("! "),
      window.lastIndexOf("? "),
    );
    const wordEnd = window.lastIndexOf(" ");
    // Prefer a sentence break, but never cut so early that chunks fragment.
    const cut = sentenceEnd > maxChars * 0.4 ? sentenceEnd + 1 : wordEnd;
    const safe = cut > 0 ? cut : maxChars;
    chunks.push(rest.slice(0, safe).trim());
    rest = rest.slice(safe).trim();
  }
  if (rest.length > 0) {
    chunks.push(rest);
  }
  return chunks.filter((chunk) => chunk.length > 0);
}

function hash(value: string): number {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) >>> 0;
  }
  return result;
}
