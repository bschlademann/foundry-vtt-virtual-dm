import { describe, expect, it } from "vitest";

import { buildActorImport, normalizeActor, skillModifier } from "./actor";

function fullActor(): FoundryActor {
  return {
    id: "actor-1",
    name: "Aelin",
    img: "icons/aelin.webp",
    type: "character",
    system: {
      details: { level: 3 },
      attributes: {
        hp: { value: 21, max: 24, temp: 2 },
        ac: { value: 15 },
        prof: 2,
      },
      abilities: {
        str: { value: 10, mod: 0, save: 0, proficient: 0 },
        dex: { value: 16, mod: 3, save: 2, proficient: 1 },
        con: { value: 12, mod: 1, save: 1, proficient: 0 },
        int: { value: 13, mod: 1, save: 1, proficient: 0 },
        wis: { value: 12, mod: 1, save: 1, proficient: 0 },
        cha: { value: 14, mod: 2, save: 2, proficient: 0 },
      },
      skills: {
        ste: { ability: "dex", total: 7, proficient: 2, passive: 17 },
        per: { ability: "cha", mod: 4, proficient: 1 },
      },
    },
    items: {
      contents: [
        { type: "class", name: "Schurkin" },
        { type: "race", name: "Halbelf" },
        { type: "weapon", name: "Dolch", system: { quantity: 2, equipped: true } },
      ],
    },
    toObject: () => ({ id: "actor-1", name: "Aelin" }),
  };
}

describe("normalizeActor", () => {
  it("normalises a dnd5e character", () => {
    const sheet = normalizeActor(fullActor());

    expect(sheet).toMatchObject({
      name: "Aelin",
      img: "icons/aelin.webp",
      level: 3,
      classes: ["Schurkin"],
      species: "Halbelf",
      hp: { value: 21, max: 24, temp: 2 },
      ac: 15,
      profBonus: 2,
    });
    expect(sheet.abilities).toEqual({
      str: 10,
      dex: 16,
      con: 12,
      int: 13,
      wis: 12,
      cha: 14,
    });
    expect(sheet.saves.dex).toEqual({ total: 7, proficient: 1 });
    expect(sheet.skills).toEqual([
      { key: "per", ability: "cha", total: 6, proficient: 1, passive: null },
      { key: "ste", ability: "dex", total: 7, proficient: 2, passive: 17 },
    ]);
    expect(sheet.items).toEqual([{ name: "Dolch", type: "weapon", quantity: 2, equipped: true }]);
  });

  it("fills defaults for an actor without system data", () => {
    const sheet = normalizeActor({
      id: "bare",
      name: "Namenlos",
      type: "character",
      toObject: () => ({}),
    });

    expect(sheet).toMatchObject({
      level: 1,
      ac: 10,
      hp: { value: 0, max: 0, temp: 0 },
      classes: [],
      species: null,
      skills: [],
    });
  });

  it("reads a nested level value and legacy proficiency objects", () => {
    const sheet = normalizeActor({
      id: "old",
      name: "Alt",
      type: "character",
      system: {
        details: { level: { value: 5 } },
        attributes: { prof: 3 },
        abilities: { str: { value: 18, mod: 4 } },
        skills: { ath: { ability: "str", mod: 4, prof: { hasProficiency: true } } },
      },
      items: [],
      toObject: () => ({}),
    });

    expect(sheet.level).toBe(5);
    expect(sheet.skills).toEqual([
      { key: "ath", ability: "str", total: 7, proficient: 1, passive: null },
    ]);
  });

  it("accepts items as an array", () => {
    const sheet = normalizeActor({
      id: "arr",
      name: "Arr",
      type: "character",
      system: {},
      items: [{ type: "race", name: "Zwerg" }],
      toObject: () => ({}),
    });

    expect(sheet.species).toBe("Zwerg");
  });
});

describe("skillModifier", () => {
  it("prefers the total reported by dnd5e", () => {
    expect(skillModifier(fullActor(), "ste")).toBe(7);
  });

  it("computes mod plus proficiency when only mod is present", () => {
    const actor: FoundryActor = {
      id: "x",
      name: "X",
      type: "character",
      system: {
        attributes: { prof: 2 },
        skills: { per: { mod: 3, prof: { hasProficiency: true } } },
      },
      toObject: () => ({}),
    };

    expect(skillModifier(actor, "per")).toBe(5);
  });

  it("returns 0 for an unknown skill", () => {
    const actor: FoundryActor = {
      id: "x",
      name: "X",
      type: "character",
      system: {},
      toObject: () => ({}),
    };

    expect(skillModifier(actor, "arc")).toBe(0);
  });
});

describe("buildActorImport", () => {
  it("carries the normalised sheet and the raw actor object", () => {
    const payload = buildActorImport(fullActor());

    expect(payload.actorId).toBe("actor-1");
    expect(payload.sheet.name).toBe("Aelin");
    expect(payload.raw).toEqual({ id: "actor-1", name: "Aelin" });
  });
});
