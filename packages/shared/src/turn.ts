import { z } from "zod";

import {
  ABILITY_LABELS_DE,
  AbilityKeySchema,
  CheckKindSchema,
  SKILL_LABELS_DE,
  SkillKeySchema,
} from "./protocol";

/**
 * The structured answer the model must produce for one turn.
 *
 * Everything in here is a *proposal*: the server validates it again, clamps
 * numbers, checks that referenced ids exist and only then applies state
 * changes. The model never rolls dice and never decides success on its own.
 */

const idString = z.string().min(1).max(128);

export const KNOWLEDGE_STATES = ["knows", "believes", "suspects", "unaware"] as const;
export const KnowledgeStateSchema = z.enum(KNOWLEDGE_STATES);
export type KnowledgeState = z.infer<typeof KnowledgeStateSchema>;

export const TurnDialogueSchema = z.object({
  npcId: idString,
  text: z.string().min(1).max(2000),
});

export type TurnDialogue = z.infer<typeof TurnDialogueSchema>;

/**
 * A check the model wants the table to roll. `dc` is deliberately not clamped
 * here: the server clamps it to 5–30 once the proposal is accepted.
 */
export const TurnCheckSchema = z
  .object({
    actorId: idString.optional(),
    type: CheckKindSchema.default("skill"),
    skill: SkillKeySchema.nullish(),
    ability: AbilityKeySchema.nullish(),
    dc: z.number().int(),
    reason: z.string().max(200).default(""),
  })
  .refine(
    (value) => (value.type === "skill" ? value.skill !== undefined : value.ability !== undefined),
    {
      message: "check needs a skill for type=skill or an ability for type=ability",
      path: ["skill"],
    },
  );

export type TurnCheck = z.infer<typeof TurnCheckSchema>;

export const AffinityChangeSchema = z.object({
  fromId: idString,
  toId: idString,
  delta: z.number().int(),
  reason: z.string().max(200).optional(),
});

export type AffinityChange = z.infer<typeof AffinityChangeSchema>;

export const KnowledgeChangeSchema = z.object({
  npcId: idString,
  factId: idString,
  state: KnowledgeStateSchema,
});

export type KnowledgeChange = z.infer<typeof KnowledgeChangeSchema>;

export const TurnStateSchema = z.object({
  affinity: z.array(AffinityChangeSchema).max(20).default([]),
  knowledge: z.array(KnowledgeChangeSchema).max(20).default([]),
});

export type TurnState = z.infer<typeof TurnStateSchema>;

export const TurnSceneSchema = z.object({
  ended: z.boolean().optional(),
});

export type TurnScene = z.infer<typeof TurnSceneSchema>;

export const TurnSchema = z.object({
  narration: z.string().min(1).max(4000),
  dialogue: z.array(TurnDialogueSchema).max(10).default([]),
  // Models like to emit `null` for "no check", so accept it as "absent".
  check: TurnCheckSchema.nullish(),
  state: TurnStateSchema.nullish(),
  scene: TurnSceneSchema.nullish(),
});

export type Turn = z.infer<typeof TurnSchema>;

/**
 * JSON schema for the model prompt. `z.toJSONSchema` keeps the schema in sync
 * with the validator, so prompt and parser cannot drift apart.
 */
export function turnJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(TurnSchema, { io: "input" }) as Record<string, unknown>;
}

/**
 * Human-readable skill whitelist for prompts. The model must use these keys,
 * not free-form English skill names.
 */
export function skillWhitelist(): string {
  return Object.entries(SKILL_LABELS_DE)
    .map(([key, label]) => `${key} (${label})`)
    .join(", ");
}

/** Human-readable ability whitelist for prompts. */
export function abilityWhitelist(): string {
  return Object.entries(ABILITY_LABELS_DE)
    .map(([key, label]) => `${key} (${label})`)
    .join(", ");
}
