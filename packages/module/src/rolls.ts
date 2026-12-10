import type { AbilityKey, SkillKey } from "@virtual-dm/shared";

import { SKILL_LABELS, abilityModifier, skillModifier } from "./actor";

export interface RollOutcome {
  total: number;
  /** The d20 face, when it can be read from the roll. */
  die: number | null;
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
): Promise<RollOutcome> {
  const label = SKILL_LABELS[skill];

  const attempt = await attemptNative(label, () =>
    actor.rollSkill?.({ skill }, { configure: false }, { create: true }),
  );
  if (attempt.status === "ok") {
    return attempt.outcome;
  }
  if (attempt.status === "posted-unreadable") {
    throw new Error("Foundry hat gewürfelt, aber das Ergebnis war nicht lesbar.");
  }

  return genericRoll(actor, skillModifier(actor, skill), `${label} (SG ${dc})`);
}

/** Roll an ability check, with the same native-then-generic strategy. */
export async function rollAbilityCheck(
  actor: FoundryActor,
  ability: AbilityKey,
  dc: number,
): Promise<RollOutcome> {
  const label = ABILITY_LABELS[ability];
  const roll = actor.rollAbilityCheck ?? actor.rollAbility;

  const attempt = await attemptNative(label, () =>
    roll?.({ ability }, { configure: false }, { create: true }),
  );
  if (attempt.status === "ok") {
    return attempt.outcome;
  }
  if (attempt.status === "posted-unreadable") {
    throw new Error("Foundry hat gewürfelt, aber das Ergebnis war nicht lesbar.");
  }

  return genericRoll(actor, abilityModifier(actor, ability), `${label} (SG ${dc})`);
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
): Promise<RollOutcome> {
  const sign = modifier >= 0 ? "+" : "-";
  const formula = `1d20 ${sign} ${Math.abs(modifier)}`;
  const roll = await new Roll(formula).evaluate();
  const message = await roll.toMessage({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor,
  });

  const die = readDie(roll);
  return {
    total: roll.total,
    die,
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

    const die = readDie(roll);
    const parentId = roll.parent?.id;
    return {
      total,
      die,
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

function readDie(roll: FoundryRoll | null | undefined): number | null {
  const die = roll?.dice?.[0]?.results?.[0]?.result;
  return typeof die === "number" && Number.isFinite(die) ? die : null;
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
