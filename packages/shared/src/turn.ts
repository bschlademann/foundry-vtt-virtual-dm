import { z } from "zod";

import {
  DispositionSchema,
  DomainIdSchema,
  KnowledgeStateSchema,
  QuestStatusSchema,
} from "./domain";
import { InfluenceProposalSchema } from "./influence";
import {
  ABILITY_LABELS_DE,
  AbilityKeySchema,
  CheckKindSchema,
  RollModeSchema,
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
    /** DM-adjudicated circumstance; the server validates it, the player cannot set it. */
    rollMode: RollModeSchema.default("normal"),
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

/** Controlled NPC->PC relationship update (M7). */
export const RelationshipChangeSchema = z.object({
  fromId: idString,
  toId: idString,
  disposition: DispositionSchema.optional(),
  label: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  reason: z.string().max(200).optional(),
});

export type RelationshipChange = z.infer<typeof RelationshipChangeSchema>;

export const RelationProposalSchema = z.object({
  targetNpcId: DomainIdSchema,
  /** Public name of target if it is not known yet (server may create stub). */
  targetName: z.string().max(200).optional(),
  label: z.string().min(1).max(200),
  attitude: z.enum(["friendly", "neutral", "hostile", "suspicious", "unknown"]).optional(),
});

export type RelationProposal = z.infer<typeof RelationProposalSchema>;

/** Model-proposed, server-filtered public journal updates (M9). */
export const ProfileProposalSchema = z.object({
  npcId: DomainIdSchema,
  name: z.string().max(200).optional(),
  occupation: z.string().max(200).optional(),
  appearance: z.string().max(2000).optional(),
  aliases: z.array(z.string().min(1).max(200)).max(20).optional(),
  knowledge: z.array(z.string().min(1).max(1000)).max(20).optional(),
  questIds: z.array(DomainIdSchema).max(50).optional(),
  relations: z.array(RelationProposalSchema).max(10).optional(),
});

export type ProfileProposal = z.infer<typeof ProfileProposalSchema>;

export const QuestProposalSchema = z.object({
  id: DomainIdSchema,
  title: z.string().min(1).max(200),
  status: QuestStatusSchema.optional(),
  summary: z.string().min(1).max(2000).optional(),
  npcIds: z.array(DomainIdSchema).max(50).optional(),
  sceneId: DomainIdSchema.nullable().optional(),
  targetFactId: DomainIdSchema.nullable().optional(),
});

export type QuestProposal = z.infer<typeof QuestProposalSchema>;

/** Model-proposed beat progress; the server only accepts valid `manual` beats. */
export const BeatProposalSchema = z.object({
  id: DomainIdSchema,
  reached: z.literal(true),
});

export type BeatProposal = z.infer<typeof BeatProposalSchema>;

export const TurnStateSchema = z.object({
  affinity: z.array(AffinityChangeSchema).max(20).default([]),
  knowledge: z.array(KnowledgeChangeSchema).max(20).default([]),
  relationships: z.array(RelationshipChangeSchema).max(20).default([]),
  profiles: z.array(ProfileProposalSchema).max(20).default([]),
  quests: z.array(QuestProposalSchema).max(20).default([]),
  beats: z.array(BeatProposalSchema).max(20).default([]),
});

export type TurnState = z.infer<typeof TurnStateSchema>;
/** Raw proposals may omit arrays; Zod fills the defaults during parsing. */
export type TurnStateInput = z.input<typeof TurnStateSchema>;

export const TurnSceneSchema = z.object({
  ended: z.boolean().optional(),
});

export type TurnScene = z.infer<typeof TurnSceneSchema>;

export const TurnSchema = z.object({
  narration: z.string().min(1).max(4000),
  dialogue: z.array(TurnDialogueSchema).max(30).default([]),
  // Models like to emit `null` for "no check", so accept it as "absent".
  check: TurnCheckSchema.nullish(),
  /** Proposed social-influence classification; the server recomputes it. */
  influence: InfluenceProposalSchema.nullish(),
  state: TurnStateSchema.nullish(),
  scene: TurnSceneSchema.nullish(),
});

export type Turn = z.infer<typeof TurnSchema>;
/** Model-shaped turn; defaulted fields may be omitted. */
export type TurnInput = z.input<typeof TurnSchema>;

/**
 * The model's second pass after a check has been rolled.
 *
 * Deliberately narrower than `Turn`: the dice are final, so the aftermath may
 * only narrate consequences and speak through present NPCs. It cannot propose
 * another check, change state or end the scene.
 */
export const TurnAftermathSchema = z.object({
  narration: z.string().min(1).max(4000),
  dialogue: z.array(TurnDialogueSchema).max(30).default([]),
});

export type TurnAftermath = z.infer<typeof TurnAftermathSchema>;

/**
 * JSON schema for the model prompt. `z.toJSONSchema` keeps the schema in sync
 * with the validator, so prompt and parser cannot drift apart.
 */
export function turnJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(TurnSchema, { io: "input" }) as Record<string, unknown>;
}

export function turnAftermathJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(TurnAftermathSchema, { io: "input" }) as Record<string, unknown>;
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
