/**
 * Deterministic helpers for the public narration text handed to Piper.
 *
 * Nothing here inspects private state: callers pass only text that was already
 * delivered to the Foundry chat (or to the panel as an OOC answer).
 */

const NARRATOR_ALIASES = new Set(["spielleiter", "erzähler", "erzaehler", "erzählung"]);

/** Emotions that read well for NPC voices; drunk/sleepy/disgusted are avoided. */
const NPC_EMOTIONS = ["amused", "neutral", "neutral", "surprised", "angry", "whisper"] as const;

// Conservative default: long German narration can exceed the WS-safe WAV size
// when synthesized as a single 1500-char block.
export const DEFAULT_MAX_CHARS = 500;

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
  const clean = text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (clean.length === 0) {
    return [];
  }
  if (clean.length <= maxChars) {
    return [clean];
  }

  const paragraphs = clean
    .split(/\n\s*\n/)
    .flatMap((paragraph) => splitParagraph(paragraph.trim(), maxChars));
  return paragraphs.filter((chunk) => chunk.length > 0);
}

function splitParagraph(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const sentences =
    text
      .match(/[^.!?]+[.!?]+(?:["'»)\]]+)?\s*|[^.!?]+$/g)
      ?.map((s) => s.trim())
      .filter(Boolean) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      chunks.push(...splitLongText(sentence, maxChars));
      continue;
    }
    const candidate = current.length === 0 ? sentence : `${current} ${sentence}`;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      current = sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks.flatMap((chunk) =>
    chunk.length > maxChars ? splitLongText(chunk, maxChars) : [chunk],
  );
}

function splitLongText(text: string, maxChars: number): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    const sentenceEnd = Math.max(
      window.lastIndexOf(". "),
      window.lastIndexOf("! "),
      window.lastIndexOf("? "),
    );
    const clauseEnd = Math.max(
      window.lastIndexOf("; "),
      window.lastIndexOf(": "),
      window.lastIndexOf(", "),
    );
    const wordEnd = window.lastIndexOf(" ");
    // Prefer sentence breaks, then clause/word breaks; never cut too early.
    const min = Math.floor(maxChars * 0.35);
    const cut =
      sentenceEnd > min
        ? sentenceEnd + 1
        : clauseEnd > min
          ? clauseEnd + 1
          : wordEnd > min
            ? wordEnd
            : maxChars;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

function hash(value: string): number {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) >>> 0;
  }
  return result;
}
