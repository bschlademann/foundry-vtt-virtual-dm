import {
  ABILITY_KEYS,
  SKILL_KEYS,
  type AbilityKey,
  type PcSheet,
  type PcSkill,
  type SkillKey,
} from "@virtual-dm/shared";

/**
 * Actor normalisation.
 *
 * Deliberately loose: dnd5e 5.x changed several data paths, and the module must
 * not crash when a field is missing. Normalisation below is defensive and fills
 * defaults instead of throwing.
 */

export interface ActorOption {
  id: string;
  name: string;
}

export interface ActorImportPayload {
  actorId: string;
  sheet: PcSheet;
  raw: Record<string, unknown>;
}

/** Default ability per skill, used when the actor does not report one. */
export const SKILL_ABILITY: Record<SkillKey, AbilityKey> = {
  acr: "dex",
  ani: "wis",
  arc: "int",
  ath: "str",
  dec: "cha",
  his: "int",
  ins: "wis",
  itm: "cha",
  inv: "int",
  med: "wis",
  nat: "int",
  prc: "wis",
  prf: "cha",
  per: "cha",
  rel: "int",
  slt: "dex",
  ste: "dex",
  sur: "wis",
};

/** German labels for the panel; dnd5e supplies its own for chat cards. */
export const SKILL_LABELS: Record<SkillKey, string> = {
  acr: "Akrobatik",
  ani: "Tierkunde",
  arc: "Arkane Kunde",
  ath: "Athletik",
  dec: "Täuschung",
  his: "Geschichte",
  ins: "Einsicht",
  itm: "Einschüchtern",
  inv: "Nachforschung",
  med: "Heilkunde",
  nat: "Naturkunde",
  prc: "Wahrnehmung",
  prf: "Auftreten",
  per: "Überzeugen",
  rel: "Religion",
  slt: "Fingerfertigkeit",
  ste: "Heimlichkeit",
  sur: "Überlebenskunst",
};

const NON_EQUIPMENT_TYPES = new Set(["class", "subclass", "race", "background"]);

export function listCharacterActors(): ActorOption[] {
  return game.actors.contents
    .filter((actor) => actor.type === "character")
    .map((actor) => ({ id: actor.id, name: actor.name }))
    .sort((a, b) => a.name.localeCompare(b.name, "de"));
}

export function buildActorImport(actor: FoundryActor): ActorImportPayload {
  return {
    actorId: actor.id,
    sheet: normalizeActor(actor),
    raw: actor.toObject(),
  };
}

/** Convert a dnd5e actor into the normalised view the server prompts with. */
export function normalizeActor(actor: FoundryActor): PcSheet {
  const system = actor.system ?? {};
  const details = record(system["details"]);
  const attributes = record(system["attributes"]);
  const hp = record(attributes["hp"]);
  const items = itemList(actor);

  const profBonus = number(attributes["prof"], 2);

  return {
    name: actor.name,
    img: typeof actor.img === "string" && actor.img.length > 0 ? actor.img : null,
    level: levelOf(details),
    classes: items
      .filter((item) => item.type === "class")
      .map((item) => text(item.name))
      .filter((name) => name.length > 0)
      .slice(0, 10),
    species: speciesOf(details, items),
    hp: {
      value: number(hp["value"]),
      max: number(hp["max"], number(hp["value"])),
      temp: number(hp["temp"]),
    },
    ac: number(record(attributes["ac"])["value"], 10),
    profBonus,
    abilities: abilitiesOf(system),
    saves: savesOf(system, profBonus),
    skills: skillsOf(system, profBonus),
    items: items
      .filter((item) => !NON_EQUIPMENT_TYPES.has(text(item.type)))
      .filter((item) => text(item.name).length > 0)
      .slice(0, 200)
      .map((item) => ({
        name: text(item.name),
        type: text(item.type, "loot"),
        quantity: number(record(item.system)["quantity"], 1),
        equipped: Boolean(record(item.system)["equipped"]),
      })),
  };
}

/** Skill modifier used when only a generic d20 roll is possible. */
export function skillModifier(actor: FoundryActor, skill: SkillKey): number {
  const entry = record(record(actor.system)["skills"])[skill];
  if (entry !== undefined) {
    const value = record(entry);
    const total = optionalNumber(value["total"]);
    if (total !== null) {
      return total;
    }
    const mod = optionalNumber(value["mod"]);
    if (mod !== null) {
      const profBonus = number(record(record(actor.system)["attributes"])["prof"], 2);
      return mod + proficiencyLevel(value) * profBonus;
    }
  }
  return 0;
}

/** Ability modifier used when only a generic d20 roll is possible. */
export function abilityModifier(actor: FoundryActor, ability: AbilityKey): number {
  const entry = record(record(actor.system)["abilities"])[ability];
  if (entry !== undefined) {
    const value = record(entry);
    const mod = optionalNumber(value["mod"]);
    if (mod !== null) {
      return mod;
    }
    const score = optionalNumber(value["value"]);
    if (score !== null) {
      return Math.floor((score - 10) / 2);
    }
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* internals                                                           */
/* ------------------------------------------------------------------ */

function abilitiesOf(system: Record<string, unknown>): PcSheet["abilities"] {
  const abilities: PcSheet["abilities"] = {};
  const source = record(system["abilities"]);
  for (const key of ABILITY_KEYS) {
    const value = optionalNumber(record(source[key])["value"]);
    if (value !== null) {
      abilities[key] = value;
    }
  }
  return abilities;
}

function savesOf(system: Record<string, unknown>, profBonus: number): PcSheet["saves"] {
  const saves: PcSheet["saves"] = {};
  const source = record(system["abilities"]);

  for (const key of ABILITY_KEYS) {
    const entry = record(source[key]);
    const mod = optionalNumber(entry["mod"]);
    const score = optionalNumber(entry["value"]);
    if (mod === null && score === null) {
      continue;
    }
    const proficient = proficiencyLevel(entry);
    const base = mod ?? Math.floor(((score ?? 10) - 10) / 2);
    const saveBonus = number(entry["save"]);
    saves[key] = { total: base + saveBonus + proficient * profBonus, proficient };
  }
  return saves;
}

function skillsOf(system: Record<string, unknown>, profBonus: number): PcSkill[] {
  const source = record(system["skills"]);
  const skills: PcSkill[] = [];

  for (const key of SKILL_KEYS) {
    const entry = record(source[key]);
    if (Object.keys(entry).length === 0) {
      continue;
    }

    const ability = ABILITY_KEYS.includes(entry["ability"] as AbilityKey)
      ? (entry["ability"] as AbilityKey)
      : SKILL_ABILITY[key];
    const proficient = proficiencyLevel(entry);

    let total = optionalNumber(entry["total"]);
    if (total === null) {
      const mod = optionalNumber(entry["mod"]);
      total = (mod ?? 0) + proficient * profBonus;
    }

    const passive = optionalNumber(entry["passive"]);
    skills.push({ key, ability, total, proficient, passive });
  }

  return skills;
}

function levelOf(details: Record<string, unknown>): number {
  const raw = details["level"];
  const direct = optionalNumber(raw);
  if (direct !== null) {
    return Math.max(1, direct);
  }
  const nested = optionalNumber(record(raw)["value"]);
  return Math.max(1, nested ?? 1);
}

function speciesOf(details: Record<string, unknown>, items: FoundryItem[]): string | null {
  const fromItem = items.find((item) => item.type === "race")?.name;
  if (typeof fromItem === "string" && fromItem.length > 0) {
    return fromItem;
  }
  for (const key of ["race", "species"]) {
    const value = details[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return null;
}

function itemList(actor: FoundryActor): FoundryItem[] {
  if (actor.items === undefined) {
    return [];
  }
  if (Array.isArray(actor.items)) {
    return actor.items;
  }
  return Array.isArray(actor.items.contents) ? actor.items.contents : [];
}

function proficiencyLevel(entry: Record<string, unknown>): number {
  const raw = entry["proficient"] ?? entry["prof"];

  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw >= 2) {
      return 2;
    }
    return raw >= 1 ? 1 : 0;
  }

  const prof = record(raw);
  if (prof["expertise"] === true) {
    return 2;
  }
  if (prof["hasProficiency"] === true) {
    return 1;
  }
  return 0;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function optionalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.round(parsed) : null;
  }
  return null;
}

function number(value: unknown, fallback = 0): number {
  return optionalNumber(value) ?? fallback;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}
