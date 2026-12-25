import { z } from "zod";

import { DomainIdSchema } from "./ids";

/** Server-owned dice expression such as `1d8+3`, `2d6-1` (§16 Stufe 3). */
export const DiceExpressionSchema = z
  .string()
  .min(3)
  .max(40)
  .regex(/^\d{1,2}d(?:[2-9]|[1-9]\d|100)(?:[+-]\d{1,2})?$/i, "Expected a dice expression like 1d8+3");

export type DiceExpression = z.infer<typeof DiceExpressionSchema>;

export const CombatAttackSchema = z.object({
  id: DomainIdSchema,
  name: z.string().min(1).max(100),
  /** Attack bonus added to the d20 roll. */
  toHit: z.number().int().min(-10).max(30),
  damage: DiceExpressionSchema,
  /** Distance in feet; 5 is melee. */
  range: z.number().int().min(0).max(1000).default(5),
});

export type CombatAttack = z.infer<typeof CombatAttackSchema>;

/** Public statblock for an enemy (`type: enemy` in adventure.md). */
export const StatblockSchema = z.object({
  id: DomainIdSchema,
  name: z.string().min(1).max(200),
  ac: z.number().int().min(1).max(40),
  hp: z.number().int().min(1).max(1000),
  initiativeBonus: z.number().int().min(-10).max(20).default(0),
  attacks: z.array(CombatAttackSchema).min(1).max(10),
  description: z.string().max(1000).default(""),
});

export type Statblock = z.infer<typeof StatblockSchema>;

export const CombatSideSchema = z.enum(["pc", "ally", "enemy"]);
export type CombatSide = z.infer<typeof CombatSideSchema>;

export const CombatantSchema = z.object({
  id: DomainIdSchema,
  name: z.string().min(1).max(200),
  side: CombatSideSchema,
  ac: z.number().int().min(1).max(40),
  hp: z.number().int().min(0).max(1000),
  maxHp: z.number().int().min(1).max(1000),
  initiative: z.number().int().min(-20).max(60),
  initiativeBonus: z.number().int().min(-10).max(20),
  conditions: z.array(z.string().min(1).max(40)).max(20).default([]),
  attacks: z.array(CombatAttackSchema).max(10).default([]),
});

export type Combatant = z.infer<typeof CombatantSchema>;

export const EncounterStatusSchema = z.enum(["active", "victory", "defeat", "fled"]);
export type EncounterStatus = z.infer<typeof EncounterStatusSchema>;

/** Complete server-owned encounter state; the model never sees or mutates it. */
export const CombatEncounterSchema = z.object({
  id: DomainIdSchema,
  sceneId: DomainIdSchema,
  round: z.number().int().min(1).max(100),
  order: z.array(DomainIdSchema).min(1).max(50),
  activeIndex: z.number().int().min(0).max(49),
  combatants: z.array(CombatantSchema).min(1).max(50),
  status: EncounterStatusSchema,
  startedAt: z.string(),
});

export type CombatEncounter = z.infer<typeof CombatEncounterSchema>;

export const CombatActionKindSchema = z.enum(["attack", "dodge", "flee", "endTurn"]);
export type CombatActionKind = z.infer<typeof CombatActionKindSchema>;
