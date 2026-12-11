import type { AbilityKey, RollMode, SkillKey } from "@virtual-dm/shared";

import { SKILL_LABELS, abilityModifier, skillModifier } from "./actor";

export interface RollOutcome {
  total: number;
  /** The d20 face that was kept, when it can be read from the roll. */
  die: number | null;
  /** Every d20 face; two entries for advantage/disadvantage. */
  dice: number[];
  /** Total bonus applied to the d20, when derivable. */
  modifier: number | null;
  formula: string;
  messageId: string | null;
}

type NativeAttempt =
  | { status: "ok"; outcome: RollOutcome }
  | { status: "unavailable" }
  | { status: "posted-unreadable" };

/**
 * Roll a skill check in Foundry.
 *
 * dnd5e 5.x returns an array of evaluated `D20Roll`s from `actor.rollSkill` and
 * posts the chat card itself. If that API is missing, a plain `1d20 + modifier`
 * roll is used instead. Crucially, the generic fallback must never run when
 * Foundry already posted a card, otherwise the table sees two rolls.
 */
export async function rollSkillCheck(
  actor: FoundryActor,
  skill: SkillKey,
  dc: number,
  mode: RollMode = "normal",
): Promise<RollOutcome> {
  const label = SKILL_LABELS[skill];

  const attempt = await attemptNative(label, () =>
    actor.rollSkill?.({ skill, ...modeConfig(mode) }, { configure: false }, { create: true }),
  );
  if (attempt.status === "ok") {
    return attempt.outcome;
  }
  if (attempt.status === "posted-unreadable") {
    throw new Error("Foundry hat gewürfelt, aber das Ergebnis war nicht lesbar.");
  }

  return genericRoll(actor, skillModifier(actor, skill), `${label} (SG ${dc})`, mode);
}

/** Roll an ability check, with the same native-then-generic strategy. */
export async function rollAbilityCheck(
  actor: FoundryActor,
  ability: AbilityKey,
  dc: number,
  mode: RollMode = "normal",
): Promise<RollOutcome> {
  const label = ABILITY_LABELS[ability];
  const roll = actor.rollAbilityCheck ?? actor.rollAbility;

  const attempt = await attemptNative(label, () =>
    roll?.({ ability, ...modeConfig(mode) }, { configure: false }, { create: true }),
  );
  if (attempt.status === "ok") {
    return attempt.outcome;
  }
  if (attempt.status === "posted-unreadable") {
    throw new Error("Foundry hat gewürfelt, aber das Ergebnis war nicht lesbar.");
  }

  return genericRoll(actor, abilityModifier(actor, ability), `${label} (SG ${dc})`, mode);
}

function modeConfig(mode: RollMode): Record<string, boolean> {
  if (mode === "advantage") {
    return { advantage: true };
  }
  if (mode === "disadvantage") {
    return { disadvantage: true };
  }
  return {};
}

const ABILITY_LABELS: Record<AbilityKey, string> = {
  str: "Stärke",
  dex: "Geschicklichkeit",
  con: "Konstitution",
  int: "Intelligenz",
  wis: "Weisheit",
  cha: "Charisma",
};

async function attemptNative(
  label: string,
  call: () => Promise<unknown> | undefined,
): Promise<NativeAttempt> {
  const before = lastMessageId();

  let result: unknown;
  try {
    result = await call();
  } catch (error) {
    console.warn(`virtual-dm | ${label}: nativer Roll fehlgeschlagen.`, error);
  }

  const fromResult = extractOutcome(result);
  if (fromResult !== null) {
    return { status: "ok", outcome: fromResult };
  }

  // The native API may have posted a card without returning readable data, so
  // check the newest chat message before deciding anything.
  const posted = newestMessageSince(before);
  if (posted !== null) {
    const fromMessage = extractOutcome(posted);
    return fromMessage !== null
      ? { status: "ok", outcome: fromMessage }
      : { status: "posted-unreadable" };
  }

  if (result !== null && result !== undefined) {
    console.warn(`virtual-dm | ${label}: Foundry-Roll lieferte kein lesbares Ergebnis.`);
  }
  return { status: "unavailable" };
}

async function genericRoll(
  actor: FoundryActor,
  modifier: number,
  flavor: string,
  mode: RollMode,
): Promise<RollOutcome> {
  const sign = modifier >= 0 ? "+" : "-";
  const dice = mode === "advantage" ? "2d20kh1" : mode === "disadvantage" ? "2d20kl1" : "1d20";
  const formula = `${dice} ${sign} ${Math.abs(modifier)}`;
  const roll = await new Roll(formula).evaluate();
  const message = await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
  });

  const diceFaces = readDice(roll);
  const die = readKeptDie(roll) ?? diceFaces[0] ?? null;
  return {
    total: roll.total,
    die,
    dice: diceFaces,
    modifier: die !== null ? roll.total - die : modifier,
    formula: roll.formula,
    messageId: typeof message.id === "string" ? message.id : null,
  };
}

/**
 * Read a roll outcome from any shape Foundry has used: a `D20Roll`, an array of
 * `D20Roll`s (dnd5e 5.x), a `ChatMessage` with `rolls`, or `{ message: … }`.
 *
 * Exported for tests: this is the exact spot that produced duplicate rolls when
 * it failed to recognise the dnd5e 5.x return shape.
 */
export function extractOutcome(result: unknown): RollOutcome | null {
  const source = collectSource(result);

  for (const entry of source.rolls) {
    if (entry === null || entry === undefined || typeof entry !== "object") {
      continue;
    }

    const roll = entry as FoundryRoll & { id?: unknown; parent?: { id?: unknown } };
    const total = nullableNumber(roll.total);
    if (total === null) {
      continue;
    }

    const dice = readDice(roll);
    const die = readKeptDie(roll) ?? dice[0] ?? null;
    const parentId = roll.parent?.id;
    return {
      total,
      die,
      dice,
      modifier: die !== null ? total - die : null,
      formula: typeof roll.formula === "string" ? roll.formula : "",
      messageId:
        typeof parentId === "string"
          ? parentId
          : source.messageId !== null
            ? source.messageId
            : typeof roll.id === "string"
              ? roll.id
              : null,
    };
  }
  return null;
}

interface RollSource {
  rolls: unknown[];
  /** Id of the chat message that owns the rolls, when the shape carries one. */
  messageId: string | null;
}

function collectSource(value: unknown, inheritedId: string | null = null): RollSource {
  if (Array.isArray(value)) {
    return { rolls: value, messageId: inheritedId };
  }
  if (value === null || value === undefined || typeof value !== "object") {
    return { rolls: [], messageId: inheritedId };
  }

  const record = value as Record<string, unknown>;
  const id = typeof record["id"] === "string" ? record["id"] : inheritedId;
  if (Array.isArray(record["rolls"])) {
    return { rolls: record["rolls"], messageId: id };
  }
  if (record["message"] !== undefined) {
    return collectSource(record["message"], id);
  }
  return { rolls: [value], messageId: id };
}

function readDice(roll: FoundryRoll | null | undefined): number[] {
  const values: number[] = [];
  for (const term of roll?.dice ?? []) {
    for (const result of term.results ?? []) {
      if (typeof result.result === "number" && Number.isFinite(result.result)) {
        values.push(result.result);
      }
    }
  }
  return values.slice(0, 5);
}

/** The die Foundry kept, which is the meaningful face for advantage/disadvantage. */
function readKeptDie(roll: FoundryRoll | null | undefined): number | null {
  const term = roll?.dice?.[0];
  const kept = term?.results?.find(
    (result) => result.discarded !== true && typeof result.result === "number",
  );
  if (kept !== undefined && typeof kept.result === "number") {
    return kept.result;
  }
  return readDice(roll)[0] ?? null;
}

function lastMessageId(): string | null {
  const last = game.messages.contents.at(-1);
  return typeof last?.id === "string" ? last.id : null;
}

function newestMessageSince(previousId: string | null): FoundryChatMessage | null {
  const last = game.messages.contents.at(-1);
  if (last === undefined || last.id === previousId) {
    return null;
  }
  return last;
}

function nullableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.round(parsed) : null;
  }
  return null;
}
