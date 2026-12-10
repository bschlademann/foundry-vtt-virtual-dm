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

/**
 * Roll a skill check in Foundry.
 *
 * Prefers the dnd5e `actor.rollSkill` API so the standard chat card, chat
 * flavour and roll modes all apply. If that API is missing or changed (the known
 * M2 risk), it falls back to a plain `1d20 + modifier` roll.
 */
export async function rollSkillCheck(
  actor: FoundryActor,
  skill: SkillKey,
  dc: number,
): Promise<RollOutcome> {
  const label = SKILL_LABELS[skill];

  const viaDnd5e = await tryNative(actor, label, () =>
    actor.rollSkill?.({ skill }, { configure: false }, { create: true }),
  );
  if (viaDnd5e !== null) {
    return viaDnd5e;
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
  const viaDnd5e = await tryNative(actor, label, () =>
    roll?.({ ability }, { configure: false }, { create: true }),
  );
  if (viaDnd5e !== null) {
    return viaDnd5e;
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

async function tryNative(
  actor: FoundryActor,
  label: string,
  call: () => Promise<unknown> | undefined,
): Promise<RollOutcome | null> {
  try {
    const result = await call();
    const outcome = extractOutcome(result);
    if (outcome !== null) {
      return outcome;
    }
    console.warn(`virtual-dm | ${label}: Foundry-Roll lieferte kein lesbares Ergebnis.`);
  } catch (error) {
    console.warn(`virtual-dm | ${label}: nativer Roll fehlgeschlagen, nutze Ersatzwurf.`, error);
  }
  return null;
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

function extractOutcome(result: unknown): RollOutcome | null {
  if (result === null || result === undefined) {
    return null;
  }

  const container = result as { message?: unknown; rolls?: unknown; total?: unknown; id?: unknown };
  const message = (container.message ?? result) as FoundryChatMessage & { total?: unknown };

  const rolls = message.rolls;
  const roll = Array.isArray(rolls) && rolls.length > 0 ? rolls[0] : null;

  const total = nullableNumber(roll?.total) ?? nullableNumber(message.total);
  if (total === null) {
    return null;
  }

  const die = roll ? readDie(roll) : null;
  const formula = typeof roll?.formula === "string" ? roll.formula : "";
  const id = typeof message.id === "string" ? message.id : fallbackMessageId();

  return {
    total,
    die,
    modifier: die !== null ? total - die : null,
    formula,
    messageId: id,
  };
}

function readDie(roll: FoundryRoll | null | undefined): number | null {
  const die = roll?.dice?.[0]?.results?.[0]?.result;
  return typeof die === "number" && Number.isFinite(die) ? die : null;
}

function fallbackMessageId(): string | null {
  const last = game.messages.contents.at(-1);
  return typeof last?.id === "string" ? last.id : null;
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
