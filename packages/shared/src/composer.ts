/**
 * The `@` composer grammar.
 *
 * The player types one line into the panel. A leading mention block decides who
 * the line is meant for:
 *
 * - `Ich ziehe mein Schwert.`      → action
 * - `@Brok Wo warst du?`           → speech to Brok
 * - `@Brok, @Mara: Setzt euch.`    → one statement to both
 * - `@DM Kann ich …?`              → out-of-character question
 *
 * Mentions only count at the very start of the line. `Ich sage @Brok, dass …`
 * stays an action, so the action/speech distinction is never ambiguous.
 *
 * This module is pure and shared by the server (authoritative parsing) and the
 * Foundry panel (dropdown and immediate hints).
 */

export const DM_ALIASES = ["dm", "sl", "spielleiter"] as const;
export const MAX_TARGETS = 10;

export interface MentionTarget {
  id: string;
  name: string;
}

export type ComposerParse =
  | { kind: "action"; text: string }
  | { kind: "speech"; targets: string[]; text: string }
  | { kind: "dm"; text: string }
  | { kind: "invalid"; message: string };

export type ResolveTargetsResult =
  { kind: "resolved"; targets: MentionTarget[] } | { kind: "invalid"; message: string };

export interface ActiveMention {
  /** Index of the leading `@`. */
  start: number;
  /** Index just after the mention (after `]` for bracketed names). */
  end: number;
  /** Text typed inside the mention, used to filter the dropdown. */
  query: string;
  bracketed: boolean;
}

export interface MentionEdit {
  text: string;
  caret: number;
}

interface MentionToken {
  label: string;
  start: number;
  end: number;
  contentStart: number;
  contentEnd: number;
  bracketed: boolean;
  closed: boolean;
}

/** True for the reserved out-of-character aliases (`dm`, `sl`, `spielleiter`). */
export function isDmAlias(label: string): boolean {
  return (DM_ALIASES as readonly string[]).includes(label.trim().toLowerCase());
}

/** Turn a name into a mention, adding brackets when the name needs them. */
export function formatMention(name: string): string {
  const clean = name.trim();
  return /[\s,:@[\]]/.test(clean) ? `@[${clean}]` : `@${clean}`;
}

/** `\@` is the escape for a literal at-sign in actions and speech. */
export function unescapeMentions(text: string): string {
  return text.replaceAll("\\@", "@");
}

/**
 * Parse one panel line into an intent.
 *
 * Invalid input returns a German message instead of guessing. The server
 * treats this as authoritative; the panel only uses it for a fast local hint.
 */
export function parseComposerInput(raw: string): ComposerParse {
  const input = raw.trim();
  if (input.length === 0) {
    return { kind: "action", text: "" };
  }

  if (input.startsWith("\\@")) {
    return { kind: "action", text: unescapeMentions(input.slice(1)) };
  }
  if (input[0] !== "@") {
    return { kind: "action", text: unescapeMentions(input) };
  }

  const labels: string[] = [];
  let index = 0;

  while (index < input.length && input[index] === "@") {
    const token = readToken(input, index);
    if (token === null || token.label.length === 0) {
      return {
        kind: "invalid",
        message: "Nach @ fehlt ein Name. Tippe @ und wähle eine Person aus.",
      };
    }
    if (token.bracketed && !token.closed) {
      return {
        kind: "invalid",
        message: "Der Name nach @[ ist nicht geschlossen (die schließende Klammer ] fehlt).",
      };
    }

    labels.push(token.label);
    if (labels.length > MAX_TARGETS) {
      return {
        kind: "invalid",
        message: `Höchstens ${MAX_TARGETS} Adressaten pro Nachricht.`,
      };
    }

    index = token.end;
    const spaces = skipSpace(input, index);
    const next = input[spaces] ?? "";

    if (next === ",") {
      const afterComma = skipSpace(input, spaces + 1);
      if (input[afterComma] === "@") {
        index = afterComma;
        continue;
      }
      // A comma without a following mention is normal punctuation and belongs
      // to the spoken text: `@Brok, wo warst du?`.
      index = spaces;
      break;
    }

    if (next === ":") {
      index = skipSpace(input, spaces + 1);
      break;
    }

    if (next === "@") {
      return {
        kind: "invalid",
        message: "Mehrere Adressaten werden mit Komma getrennt: @Brok, @Mara …",
      };
    }

    index = spaces;
    break;
  }

  const text = unescapeMentions(
    input
      .slice(index)
      .replace(/^\s*[,:]\s*/, "")
      .trim(),
  );
  if (text.length === 0) {
    if (labels.length === 1 && labels[0] !== undefined && isDmAlias(labels[0])) {
      return { kind: "invalid", message: "Stelle deine OOC-Frage nach @DM." };
    }
    return {
      kind: "invalid",
      message: "Sag etwas nach der Adresse (z. B. @Brok Hallo).",
    };
  }

  if (labels.some(isDmAlias)) {
    if (labels.length > 1) {
      return {
        kind: "invalid",
        message: "Eine OOC-Frage an @DM lässt sich nicht mit NPCs kombinieren.",
      };
    }
    return { kind: "dm", text };
  }

  return { kind: "speech", targets: labels, text };
}

/**
 * Resolve typed labels against the NPCs that are actually present.
 *
 * Exact id first, then exact name, then a unique prefix. Any unknown or
 * ambiguous label rejects the whole message; the server never sends a partial
 * address list.
 */
export function resolveComposerTargets(
  labels: string[],
  targets: MentionTarget[],
): ResolveTargetsResult {
  const names = targets.map((target) => target.name);
  const resolved: MentionTarget[] = [];
  const seen = new Set<string>();

  for (const label of labels) {
    if (isDmAlias(label)) {
      return {
        kind: "invalid",
        message: "Eine OOC-Frage an @DM lässt sich nicht mit NPCs kombinieren.",
      };
    }

    const query = label.trim().toLowerCase();
    const exact = targets.find(
      (target) => target.id.toLowerCase() === query || target.name.toLowerCase() === query,
    );
    const candidates =
      exact === undefined
        ? targets.filter(
            (target) =>
              target.id.toLowerCase().startsWith(query) ||
              target.name.toLowerCase().startsWith(query),
          )
        : [exact];

    if (candidates.length === 0) {
      const present =
        names.length > 0 ? ` Anwesend: ${names.join(", ")}.` : " Es ist niemand anwesend.";
      return {
        kind: "invalid",
        message: `Unbekanntes Ziel "@${label}".${present}`,
      };
    }
    if (candidates.length > 1) {
      return {
        kind: "invalid",
        message: `"@${label}" ist mehrdeutig: ${candidates
          .map((target) => target.name)
          .join(", ")}.`,
      };
    }

    const match = candidates[0];
    if (match !== undefined && !seen.has(match.id)) {
      seen.add(match.id);
      resolved.push(match);
    }
  }

  return { kind: "resolved", targets: resolved };
}

/** Labels of the completed leading mentions, used to hide already chosen NPCs. */
export function listMentionLabels(input: string): string[] {
  const labels: string[] = [];
  let index = skipSpace(input, 0);

  while (index < input.length && input[index] === "@") {
    const token = readToken(input, index);
    if (token === null || token.label.length === 0) {
      break;
    }
    labels.push(token.label);
    index = token.end;

    const spaces = skipSpace(input, index);
    if (input[spaces] === ",") {
      const next = skipSpace(input, spaces + 1);
      if (input[next] === "@") {
        index = next;
        continue;
      }
    }
    break;
  }

  return labels;
}

/**
 * The mention token under the caret, if the caret is inside the leading block.
 *
 * The panel uses this to decide whether to show the dropdown, what to filter on
 * and which range to replace.
 */
export function findActiveMention(input: string, caret: number): ActiveMention | null {
  const position = Math.max(0, Math.min(caret, input.length));
  let index = skipSpace(input, 0);

  while (index < input.length && input[index] === "@") {
    const token = readToken(input, index);
    if (token === null) {
      return null;
    }

    if (position >= token.start && position <= token.end) {
      return {
        start: token.start,
        end: token.end,
        query: input.slice(token.contentStart, Math.min(position, token.contentEnd)),
        bracketed: token.bracketed,
      };
    }

    index = token.end;
    const spaces = skipSpace(input, index);
    if (input[spaces] === ",") {
      const next = skipSpace(input, spaces + 1);
      if (input[next] === "@") {
        index = next;
        continue;
      }
    }
    return null;
  }

  return null;
}

/**
 * Replace the active mention with a chosen name and place the caret after it.
 *
 * With `chain` the result ends in `, @` so the dropdown stays open for the next
 * address. Existing following mentions keep their comma.
 */
export function applyMention(
  input: string,
  active: ActiveMention,
  name: string,
  options: { chain?: boolean } = {},
): MentionEdit {
  const before = input.slice(0, active.start);
  const after = input.slice(active.end);
  const trimmedAfter = after.replace(/^\s+/, "");
  const mention = formatMention(name);

  let suffix: string;
  let rest: string;

  if (options.chain === true) {
    if (trimmedAfter.startsWith(",")) {
      suffix = ", ";
      rest = trimmedAfter.replace(/^,\s*/, "");
    } else {
      suffix = ", @";
      rest = trimmedAfter;
    }
  } else if (trimmedAfter.startsWith(",")) {
    suffix = "";
    rest = trimmedAfter;
  } else {
    suffix = " ";
    rest = trimmedAfter;
  }

  return {
    text: before + mention + suffix + rest,
    caret: before.length + mention.length + suffix.length,
  };
}

function readToken(input: string, start: number): MentionToken | null {
  if (input[start] !== "@") {
    return null;
  }

  const afterAt = start + 1;
  if (input[afterAt] === "[") {
    const contentStart = afterAt + 1;
    const close = input.indexOf("]", contentStart);
    if (close === -1) {
      return {
        label: input.slice(contentStart).trim(),
        start,
        end: input.length,
        contentStart,
        contentEnd: input.length,
        bracketed: true,
        closed: false,
      };
    }
    return {
      label: input.slice(contentStart, close).trim(),
      start,
      end: close + 1,
      contentStart,
      contentEnd: close,
      bracketed: true,
      closed: true,
    };
  }

  let end = afterAt;
  while (end < input.length) {
    const ch = input[end] ?? "";
    if (isSpace(ch) || ch === "," || ch === ":" || ch === "]" || ch === "@") {
      break;
    }
    end += 1;
  }

  return {
    label: input.slice(afterAt, end).trim(),
    start,
    end,
    contentStart: afterAt,
    contentEnd: end,
    bracketed: false,
    closed: true,
  };
}

function skipSpace(input: string, index: number): number {
  let cursor = index;
  while (cursor < input.length && isSpace(input[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}
