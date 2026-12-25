import { describe, expect, it } from "vitest";

import type { PcSheet, Statblock } from "@virtual-dm/shared";

import {
  activeCombatant,
  createEncounter,
  pcCombatantId,
  resolveCombatAction,
  rollDice,
} from "./encounter";

const PC: PcSheet = {
  name: "Aelin",
  img: null,
  level: 3,
  classes: ["Schurkin"],
  species: "Halbelf",
  hp: { value: 21, max: 24, temp: 0 },
  ac: 15,
  profBonus: 2,
  abilities: { str: 10, dex: 16, con: 12, int: 13, wis: 12, cha: 14 },
  saves: {},
  skills: [],
  items: [],
};

const BANDIT: Statblock = {
  id: "bandit",
  name: "Waldräuber",
  ac: 12,
  hp: 11,
  initiativeBonus: 0,
  attacks: [{ id: "klinge", name: "Klinge", toHit: 3, damage: "1d6+1", range: 5 }],
  description: "",
};

/** Predictable die sequence for deterministic combat tests. */
function sequence(values: number[]) {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)]!;
}

describe("combat encounter", () => {
  it("rolls server-owned dice expressions", () => {
    expect(rollDice("1d8+3", sequence([5]))).toMatchObject({ notation: "1d8+3", total: 8 });
    expect(rollDice("2d6-1", sequence([3, 4]))).toMatchObject({ notation: "2d6-1", total: 6 });
  });

  it("builds initiative order from the PC sheet and authored statblocks", () => {
    // PC: 18 + 3 = 21; enemy: 10 + 0 = 10
    const encounter = createEncounter({
      encounterId: "enc_1",
      sceneId: "wald",
      pc: PC,
      foundryActorId: "ActorAelin00001",
      statblocks: [BANDIT],
      enemyIds: ["bandit"],
      randInt: sequence([18, 10]),
      startedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(encounter.order).toEqual([pcCombatantId("ActorAelin00001"), "bandit"]);
    expect(activeCombatant(encounter)).toMatchObject({ name: "Aelin", side: "pc", ac: 15 });
    expect(encounter.combatants[1]).toMatchObject({ name: "Waldräuber", hp: 11, ac: 12 });
    expect(encounter.combatants[0]?.attacks[0]).toMatchObject({
      toHit: 5,
      damage: "1d6+3",
    });
  });

  it("resolves hits, critical damage and victory deterministically", () => {
    // PC initiative 21, enemy 10; PC d20 = 20 (crit), damage dice = [4, 2] => 2d6+2 = 8
    const encounter = createEncounter({
      encounterId: "enc_1",
      sceneId: "wald",
      pc: PC,
      foundryActorId: "ActorAelin00001",
      statblocks: [{ ...BANDIT, hp: 8 }],
      enemyIds: ["bandit"],
      randInt: sequence([18, 10]),
    });
    const pcId = pcCombatantId("ActorAelin00001");

    const result = resolveCombatAction(
      encounter,
      { action: "attack", attackId: "waffenangriff", targetId: "bandit" },
      sequence([20, 4, 2]),
    );

    expect(result.decision).toMatchObject({
      actorId: pcId,
      action: "attack",
      targetId: "bandit",
      hit: true,
      attackRoll: 20,
      damage: 9,
    });
    expect(result.encounter.status).toBe("victory");
    expect(result.decision.text).toContain("Aelin trifft Waldräuber");
    expect(result.decision.text).not.toContain("Geheimnis");
  });

  it("applies dodge (+2 AC) and advances turns", () => {
    const encounter = createEncounter({
      encounterId: "enc_1",
      sceneId: "wald",
      pc: PC,
      foundryActorId: "ActorAelin00001",
      statblocks: [BANDIT],
      enemyIds: ["bandit"],
      randInt: sequence([18, 10]),
    });
    const dodged = resolveCombatAction(encounter, { action: "dodge" });
    expect(dodged.encounter.combatants[0]?.conditions).toContain("abwehr");
    expect(activeCombatant(dodged.encounter)?.id).toBe("bandit");

    // Enemy attacks: d20 = 13 + 3 = 16 vs AC 15+2 = 17 -> miss
    const enemyTurn = resolveCombatAction(
      dodged.encounter,
      { action: "attack", attackId: "klinge", targetId: pcCombatantId("ActorAelin00001") },
      sequence([13]),
    );
    expect(enemyTurn.decision.hit).toBe(false);
    expect(activeCombatant(enemyTurn.encounter)?.side).toBe("pc");
    expect(enemyTurn.encounter.round).toBe(2);
    expect(enemyTurn.encounter.combatants[0]?.conditions).not.toContain("abwehr");
  });

  it("ends the encounter on a successful flee", () => {
    const encounter = createEncounter({
      encounterId: "enc_1",
      sceneId: "wald",
      pc: PC,
      foundryActorId: "ActorAelin00001",
      statblocks: [BANDIT],
      enemyIds: ["bandit"],
      randInt: sequence([18, 10]),
    });
    const result = resolveCombatAction(encounter, { action: "flee" }, sequence([15]));
    expect(result.encounter.status).toBe("fled");
    expect(result.decision.text).toContain("Flucht");
  });
});
