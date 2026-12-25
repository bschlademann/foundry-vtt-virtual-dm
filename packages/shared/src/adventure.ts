import { z } from "zod";

import { StatblockSchema } from "./combat";

import {
  DomainIdSchema,
  FactSchema,
  KnowledgeStateSchema,
  OgasSchema,
  PublicRelationAttitudeSchema,
  RelationshipKindSchema,
} from "./domain";
import { ABILITY_KEYS, CheckKindSchema, SKILL_KEYS } from "./protocol";

/**
 * Schemas for the Markdown adventure format.
 *
 * The parser in the server package reads the prose and these YAML blocks. The
 * schemas live here so the runtime data model and the authoring format cannot
 * drift apart unnoticed.
 */

export const ADVENTURE_FORMAT = "virtual-dm-adventure";
export const ADVENTURE_VERSION = 1 as const;

export const AdventureMetaSchema = z.object({
  format: z.literal(ADVENTURE_FORMAT),
  version: z.number().int().min(1),
  title: z.string().min(1).max(200),
  system: z.string().min(1).max(50).default("dnd5e"),
  language: z.string().min(1).max(20).default("de"),
  start: DomainIdSchema,
});

export type AdventureMeta = z.infer<typeof AdventureMetaSchema>;

export const AdventureKnowledgeSchema = z.object({
  fact: DomainIdSchema,
  state: KnowledgeStateSchema.default("knows"),
  source: z.string().max(500).optional(),
});

export type AdventureKnowledge = z.infer<typeof AdventureKnowledgeSchema>;

export const AdventureRelationshipSchema = z.object({
  // `pc` is a placeholder that is resolved to the imported PC at scene start.
  to: DomainIdSchema,
  affinity: z.number().int().min(-10).max(10).default(0),
  kind: RelationshipKindSchema.default("other"),
  label: z.string().max(200).default(""),
  notes: z.string().max(2000).optional(),
});

export type AdventureRelationship = z.infer<typeof AdventureRelationshipSchema>;

const AdventureBeatTriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("scene_entered") }),
  z.object({ type: z.literal("fact_known"), factId: DomainIdSchema }),
  z.object({
    type: z.literal("player_action"),
    /** Any of these phrases (case-insensitive) establishes the beat. */
    phrases: z.array(z.string().min(1).max(200)).min(1).max(20),
  }),
  z.object({ type: z.literal("manual") }),
]);

export const AdventureBeatSchema = z.object({
  id: DomainIdSchema,
  summary: z.string().min(1).max(500),
  required: z.boolean().default(true),
  trigger: AdventureBeatTriggerSchema,
  unlockFacts: z.array(DomainIdSchema).max(50).default([]),
  stallTurns: z.number().int().min(1).max(20).nullable().optional(),
  stallNpcAction: z.string().max(1000).optional(),
  stallNpcId: DomainIdSchema.nullable().optional(),
});

export type AdventureBeat = z.infer<typeof AdventureBeatSchema>;

export const AdventureSceneYamlSchema = z.object({
  type: z.literal("scene"),
  id: DomainIdSchema,
  name: z.string().min(1).max(200).optional(),
  location: z.string().max(200).optional(),
  objective: z.string().max(1000).default(""),
  mood: z.string().max(1000).default(""),
  /** Starting location for this scene (references `type: location` id). */
  locationId: DomainIdSchema.nullable().optional(),
  present: z.array(DomainIdSchema).max(100).default([]),
  /** Enemy statblock ids that ambush the PCs when this scene opens (§16 Stufe 3). */
  enemies: z.array(DomainIdSchema).max(30).default([]),
  secrets: z.array(z.string().min(1).max(2000)).max(100).default([]),
  beats: z.array(AdventureBeatSchema).max(20).default([]),
});

export type AdventureSceneYaml = z.infer<typeof AdventureSceneYamlSchema>;

export const AdventureEnemyYamlSchema = StatblockSchema.extend({ type: z.literal("enemy") });
export type AdventureEnemyYaml = z.infer<typeof AdventureEnemyYamlSchema>;

export const AdventureNpcYamlSchema = z.object({
  type: z.literal("npc"),
  id: DomainIdSchema,
  name: z.string().min(1).max(200).optional(),
  img: z.string().max(1000).nullable().optional(),
  foundryActorId: z.string().min(1).max(128).nullable().optional(),
  ogas: OgasSchema,
  knowledge: z.array(AdventureKnowledgeSchema).max(200).default([]),
  relationships: z.array(AdventureRelationshipSchema).max(200).default([]),
  secrets: z.array(z.string().min(1).max(2000)).max(100).default([]),
  locationId: DomainIdSchema.nullable().optional(),
  present: z.boolean().optional(),
});

export type AdventureNpcYaml = z.infer<typeof AdventureNpcYamlSchema>;

export const AdventureFactsYamlSchema = z.object({
  type: z.literal("facts"),
  items: z.array(FactSchema).min(1).max(500),
});

export type AdventureFactsYaml = z.infer<typeof AdventureFactsYamlSchema>;

export const AdventureLocationExitSchema = z.object({
  to: DomainIdSchema,
  label: z.string().min(1).max(200).optional(),
  /** Exit is only available once this fact is publicly established. */
  requiresFactId: DomainIdSchema.optional(),
  /** Skill check DC to find/reach the exit; defaults to the location's searchDc. */
  dc: z.number().int().min(5).max(30).optional(),
});

export type AdventureLocationExit = z.infer<typeof AdventureLocationExitSchema>;

export const AdventureLocationHiddenFactSchema = z.object({
  factId: DomainIdSchema,
  searchDc: z.number().int().min(5).max(30),
  skill: z.enum(SKILL_KEYS).default("per"),
});

export type AdventureLocationHiddenFact = z.infer<typeof AdventureLocationHiddenFactSchema>;

export const AdventureLocationYamlSchema = z.object({
  type: z.literal("location"),
  id: DomainIdSchema,
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(20_000).optional(),
  parentId: DomainIdSchema.nullable().optional(),
  exits: z.array(AdventureLocationExitSchema).max(30).default([]),
  hiddenFacts: z.array(AdventureLocationHiddenFactSchema).max(30).default([]),
  searchDc: z.number().int().min(5).max(30).optional(),
});

export type AdventureLocationYaml = z.infer<typeof AdventureLocationYamlSchema>;
export type AdventureLocationYamlInput = z.input<typeof AdventureLocationYamlSchema>;

/**
 * Public starting relationships authored explicitly in adventure.md.
 * Unlike `AdventureRelationshipSchema` (DM state), these are PC-visible from
 * the start and never derived from hidden NPC relationships.
 */
export const AdventurePublicRelationSchema = z.object({
  from: DomainIdSchema,
  /** `pc` resolves to the imported player character; no stub profile is made. */
  to: z.union([DomainIdSchema, z.literal("pc")]),
  label: z.string().min(1).max(200),
  attitude: PublicRelationAttitudeSchema.default("unknown"),
  /** Must be `true` to be published; explicit `false` is ignored with a warning. */
  public: z.boolean().default(true),
});

export type AdventurePublicRelation = z.infer<typeof AdventurePublicRelationSchema>;
export type AdventurePublicRelationInput = z.input<typeof AdventurePublicRelationSchema>;

export const AdventureKnownRelationsYamlSchema = z.object({
  type: z.literal("knownRelations"),
  relations: z.array(AdventurePublicRelationSchema).min(1).max(200),
});

export type AdventureKnownRelationsYaml = z.infer<typeof AdventureKnownRelationsYamlSchema>;

/** A named location after parsing; the section heading fills in `name`. */
export const AdventureLocationSchema = z.object({
  id: DomainIdSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(20_000).default(""),
  parentId: DomainIdSchema.nullable().default(null),
  exits: z.array(AdventureLocationExitSchema).max(30).default([]),
  hiddenFacts: z.array(AdventureLocationHiddenFactSchema).max(30).default([]),
  searchDc: z.number().int().min(5).max(30).optional(),
  /** Fact ids already discovered by successful searches at this location. */
  discovered: z.array(DomainIdSchema).max(50).default([]),
});

export type AdventureLocation = z.infer<typeof AdventureLocationSchema>;

const AdventureCheckBaseSchema = z.object({
  type: z.literal("check"),
  id: DomainIdSchema,
  kind: CheckKindSchema.default("skill"),
  skill: z.enum(SKILL_KEYS).nullish(),
  ability: z.enum(ABILITY_KEYS).nullish(),
  dc: z.number().int(),
  reason: z.string().max(200).default(""),
});

export const AdventureCheckYamlSchema = AdventureCheckBaseSchema.refine(
  (value) => (value.kind === "skill" ? value.skill != null : value.ability != null),
  {
    message: "check needs a skill for kind=skill or an ability for kind=ability",
    path: ["skill"],
  },
);

export type AdventureCheckYaml = z.infer<typeof AdventureCheckYamlSchema>;

/** A predefined check after parsing, without the YAML `type` marker. */
export const AdventureCheckSchema = AdventureCheckBaseSchema.omit({ type: true }).superRefine(
  (value, ctx) => {
    if (value.kind === "skill" && value.skill == null) {
      ctx.addIssue({ code: "custom", path: ["skill"], message: "skill is required" });
    }
    if (value.kind === "ability" && value.ability == null) {
      ctx.addIssue({ code: "custom", path: ["ability"], message: "ability is required" });
    }
  },
);

export type AdventureCheck = z.infer<typeof AdventureCheckSchema>;

export const AdventureEntityYamlSchema = z.union([
  AdventureSceneYamlSchema,
  AdventureNpcYamlSchema,
  AdventureFactsYamlSchema,
  AdventureLocationYamlSchema,
  AdventureEnemyYamlSchema,
  AdventureCheckYamlSchema,
  AdventureKnownRelationsYamlSchema,
]);

export type AdventureEntityYaml = z.infer<typeof AdventureEntityYamlSchema>;
