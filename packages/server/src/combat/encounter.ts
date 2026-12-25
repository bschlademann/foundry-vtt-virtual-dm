import { randomInt } from "node:crypto";

import {
  type CombatActionKind,
  type CombatDecisionMessage,
  type Combatant,
  type CombatEncounter,
  type DiceExpression,
  type PcSheet,
  type Statblock,
} from "@virtual-dm/shared";

/** Server-owned combat engine (§16 Stufe 3). The model never rolls or mutates it. */
export type RandInt = (minInclusive: number, maxInclusive: number) => number;

export const defaultRandInt: RandInt = (min, max) => randomInt(min, max + 1);

export interface DiceRoll {
  notation: string;
  rolls: number[];
  modifier: number;
  total: number;
}

const DICE_RE = /^(\d{1,2})d(\d{1,3})(?:([+-])(\d{1,2}))?$/i;

/** Roll a server-owned dice expression such as `1d8+3` or `2d6-1`. */
export function rollDice(
  expression: DiceExpression,
  randInt: RandInt = defaultRandInt,
  extraDamageDice = 0,
): DiceRoll {
  const match = DICE_RE.exec(expression);
  if (match === null) {
    throw new Error(`Invalid dice expression "${expression}"`);
  }
  const count = Math.min(Math.max(Number(match[1]) + extraDamageDice, 1), 40);
  const sides = Math.min(Math.max(Number(match[2]), 2), 100);
  const modifier = match[3] === undefined ? 0 : (match[3] === "-" ? -1 : 1) * Number(match[4]);
  const rolls = Array.from({ length: count }, () => randInt(1, sides));
  return {
    notation: `${count}d${sides}${modifier === 0 ? "" : modifier > 0 ? `+${modifier}` : modifier}`,
    rolls,
    modifier,
    total: rolls.reduce((sum, value) => sum + value, modifier),
  };
}

function abilityModifier(score: number | undefined): number {
  return Math.floor(((score ?? 10) - 10) / 2);
}

/** Stable, filename-safe combatant id for the imported PC. */
export function pcCombatantId(foundryActorId: string): string {
  return `pc-${foundryActorId.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120)}`;
}

function pcCombatant(pc: PcSheet, foundryActorId: string, initiative: number): Combatant {
  const dexMod = abilityModifier(pc.abilities.dex);
  const attackMod = Math.max(abilityModifier(pc.abilities.str), dexMod);
  return {
    id: pcCombatantId(foundryActorId),
    name: pc.name,
    side: "pc",
    ac: pc.ac,
    hp: Math.max(0, pc.hp.value),
    maxHp: Math.max(1, pc.hp.max),
    initiative,
    initiativeBonus: dexMod,
    conditions: [],
    attacks: [
      {
        id: "waffenangriff",
        name: "Waffenangriff",
        toHit: pc.profBonus + attackMod,
        damage: `1d6${attackMod === 0 ? "" : attackMod > 0 ? `+${attackMod}` : attackMod}`,
        range: 5,
      },
    ],
  };
}

function enemyCombatant(statblock: Statblock, initiative: number): Combatant {
  return {
    id: statblock.id,
    name: statblock.name,
    side: "enemy",
    ac: statblock.ac,
    hp: statblock.hp,
    maxHp: statblock.hp,
    initiative,
    initiativeBonus: statblock.initiativeBonus,
    conditions: [],
    attacks: statblock.attacks.map((attack) => ({ ...attack })),
  };
}

/** Start an encounter from the scene's authored enemy statblocks. */
export function createEncounter(options: {
  encounterId: string;
  sceneId: string;
  pc: PcSheet;
  foundryActorId: string;
  statblocks: readonly Statblock[];
  enemyIds: readonly string[];
  startedAt?: string;
  randInt?: RandInt;
}): CombatEncounter {
  const rand = options.randInt ?? defaultRandInt;
  const byId = new Map(options.statblocks.map((statblock) => [statblock.id, statblock]));
  const pcInitiative = rollDice("1d20", rand).total + abilityModifier(options.pc.abilities.dex);
  const combatants: Combatant[] = [pcCombatant(options.pc, options.foundryActorId, pcInitiative)];
  for (const enemyId of options.enemyIds) {
    const statblock = byId.get(enemyId);
    if (statblock === undefined) continue;
    combatants.push(enemyCombatant(statblock, rollDice("1d20", rand).total + statblock.initiativeBonus));
  }
  const order = [...combatants]
    .sort((a, b) => b.initiative - a.initiative || (a.side === "pc" ? -1 : 1) || a.id.localeCompare(b.id))
    .map((combatant) => combatant.id);
  return {
    id: options.encounterId,
    sceneId: options.sceneId,
    round: 1,
    order,
    activeIndex: 0,
    combatants,
    status: "active",
    startedAt: options.startedAt ?? new Date().toISOString(),
  };
}

export function activeCombatant(encounter: CombatEncounter): Combatant | null {
  const id = encounter.order[encounter.activeIndex];
  return encounter.combatants.find((combatant) => combatant.id === id) ?? null;
}

function effectiveAc(combatant: Combatant): number {
  return combatant.ac + (combatant.conditions.includes("abwehr") ? 2 : 0);
}

function living(encounter: CombatEncounter, side: "pc" | "enemy"): Combatant[] {
  return encounter.combatants.filter((combatant) => combatant.side === side && combatant.hp > 0);
}

/** Resolve victory/defeat and advance to the next living combatant. */
export function advanceTurn(
  encounter: CombatEncounter,
  roundIncremented = false,
): CombatEncounter {
  if (living(encounter, "enemy").length === 0) {
    return { ...encounter, status: "victory" };
  }
  if (living(encounter, "pc").length === 0) {
    return { ...encounter, status: "defeat" };
  }

  const order = encounter.order;
  let nextIndex = encounter.activeIndex + 1;
  let nextRound = encounter.round;
  let wrapped = roundIncremented;
  for (let step = 0; step < order.length; step += 1) {
    if (nextIndex >= order.length) {
      nextIndex = 0;
      if (!wrapped) {
        nextRound += 1;
        wrapped = true;
      }
    }
    const candidate = encounter.combatants.find((combatant) => combatant.id === order[nextIndex]);
    if (candidate !== undefined && candidate.hp > 0) {
      const combatants = encounter.combatants.map((combatant) =>
        combatant.id === order[nextIndex]
          ? { ...combatant, conditions: combatant.conditions.filter((c) => c !== "abwehr") }
          : combatant,
      );
      return { ...encounter, round: Math.min(100, nextRound), activeIndex: nextIndex, combatants };
    }
    nextIndex += 1;
  }
  return { ...encounter, status: "victory" };
}

export interface CombatActionInput {
  action: CombatActionKind;
  attackId?: string;
  targetId?: string;
}

export interface CombatActionResult {
  encounter: CombatEncounter;
  decision: Omit<CombatDecisionMessage, "type" | "encounterId">;
}

/** Deterministically resolve one structured action of the active combatant. */
export function resolveCombatAction(
  encounter: CombatEncounter,
  input: CombatActionInput,
  randInt: RandInt = defaultRandInt,
): CombatActionResult {
  const actor = activeCombatant(encounter);
  if (encounter.status !== "active" || actor === null) {
    return {
      encounter,
      decision: {
        actorId: actor?.id ?? "pc",
        action: input.action,
        targetId: null,
        hit: null,
        attackRoll: null,
        damage: null,
        text: "Kein aktiver Zug.",
      },
    };
  }

  const fail = (text: string): CombatActionResult => ({
    encounter,
    decision: {
      actorId: actor.id,
      action: input.action,
      targetId: null,
      hit: null,
      attackRoll: null,
      damage: null,
      text,
    },
  });

  if (input.action === "attack") {
    const attack = actor.attacks.find((candidate) => candidate.id === input.attackId);
    if (attack === undefined) return fail(`${actor.name} kennt diesen Angriff nicht.`);
    const target = encounter.combatants.find(
      (candidate) => candidate.id === input.targetId && candidate.side !== actor.side && candidate.hp > 0,
    );
    if (target === undefined) return fail("Kein gültiges Ziel.");

    const d20 = randInt(1, 20);
    const total = d20 + attack.toHit;
    const ac = effectiveAc(target);
    const hit = d20 === 20 || (d20 !== 1 && total >= ac);
    let damage: number | null = null;
    if (hit) {
      const crit = d20 === 20;
      const baseDice = Number(DICE_RE.exec(attack.damage)?.[1] ?? 1);
      const roll = rollDice(attack.damage, randInt, crit ? baseDice : 0);
      damage = Math.max(0, roll.total);
    }
    const combatants = encounter.combatants.map((combatant) => {
      if (combatant.id !== target.id || damage === null) return combatant;
      const hp = Math.max(0, combatant.hp - damage);
      return {
        ...combatant,
        hp,
        conditions: hp === 0 && !combatant.conditions.includes("down")
          ? [...combatant.conditions, "down"]
          : combatant.conditions,
      };
    });
    const next: CombatEncounter = { ...encounter, combatants };
    const text = hit
      ? `${actor.name} trifft ${target.name} mit ${attack.name} (W20 ${d20} + ${attack.toHit} = ${total} gegen RK ${ac}) und verursacht ${damage} Schaden.`
      : `${actor.name} verfehlt ${target.name} mit ${attack.name} (W20 ${d20} + ${attack.toHit} = ${total} gegen RK ${ac}).`;
    return {
      encounter: advanceTurn(next),
      decision: {
        actorId: actor.id,
        action: "attack",
        targetId: target.id,
        hit,
        attackRoll: d20,
        damage,
        text,
      },
    };
  }

  if (input.action === "dodge") {
    const combatants = encounter.combatants.map((combatant) =>
      combatant.id === actor.id && !combatant.conditions.includes("abwehr")
        ? { ...combatant, conditions: [...combatant.conditions, "abwehr"] }
        : combatant,
    );
    return {
      encounter: advanceTurn({ ...encounter, combatants }),
      decision: {
        actorId: actor.id,
        action: "dodge",
        targetId: null,
        hit: null,
        attackRoll: null,
        damage: null,
        text: `${actor.name} weicht aus und erschwert Treffer bis zum nächsten Zug.`,
      },
    };
  }

  if (input.action === "flee") {
    if (actor.side !== "pc") return fail("Nur die PC-Seite kann fliehen.");
    const d20 = randInt(1, 20);
    if (d20 >= 10) {
      return {
        encounter: { ...encounter, status: "fled" },
        decision: {
          actorId: actor.id,
          action: "flee",
          targetId: null,
          hit: null,
          attackRoll: d20,
          damage: null,
          text: `${actor.name} gelingt die Flucht (W20 ${d20}).`,
        },
      };
    }
    return {
      encounter: advanceTurn(encounter),
      decision: {
        actorId: actor.id,
        action: "flee",
        targetId: null,
        hit: null,
        attackRoll: d20,
        damage: null,
        text: `${actor.name} findet keinen Weg ins Freie (W20 ${d20}).`,
      },
    };
  }

  return {
    encounter: advanceTurn(encounter),
    decision: {
      actorId: actor.id,
      action: "endTurn",
      targetId: null,
      hit: null,
      attackRoll: null,
      damage: null,
      text: `${actor.name} beendet den Zug.`,
    },
  };
}
