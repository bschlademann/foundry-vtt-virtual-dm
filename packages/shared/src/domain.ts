import { z } from "zod";

import { AFFINITY_MAX, AFFINITY_MIN } from "./clamp";
import {
  JournalSourceSchema,
  PcSheetSchema,
  PublicRelationAttitudeSchema,
  type JournalSource,
  type PublicRelationAttitude,
} from "./protocol";

export { JournalSourceSchema, PublicRelationAttitudeSchema };
export type { JournalSource, PublicRelationAttitude };

/**
 * Campaign data model.
 *
 * These schemas describe what is stored on disk, not what the model sees. The
 * context builder later selects a scene-sized slice from these documents and
 * turns it into prompt text.
 */

export const CAMPAIGN_SCHEMA_VERSION = 1 as const;

/**
 * Ids end up in file names (`npcs/<id>.json`), so they must not contain path
 * separators or start with a dot.
 */
export const DomainIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "id may only contain letters, digits, '.', '_' and '-'");

export type DomainId = z.infer<typeof DomainIdSchema>;

const isoTimestamp = z.iso.datetime();

/* ------------------------------------------------------------------ */
/* Campaign                                                            */
/* ------------------------------------------------------------------ */

export const SceneBeatProgressSchema = z.object({
  sceneId: DomainIdSchema,
  reachedBeatIds: z.array(DomainIdSchema).max(50).default([]),
  /** Facts that became publicly established in this scene. */
  establishedFactIds: z.array(DomainIdSchema).max(50).default([]),
  /** Player turns since the last newly reached required beat (or scene entry). */
  turnsSinceProgress: z.number().int().min(0).max(10_000).default(0),
  updatedAt: isoTimestamp.optional(),
});

export type SceneBeatProgress = z.infer<typeof SceneBeatProgressSchema>;

export const CampaignSchema = z.object({
  schemaVersion: z.literal(CAMPAIGN_SCHEMA_VERSION).default(CAMPAIGN_SCHEMA_VERSION),
  id: DomainIdSchema,
  name: z.string().min(1).max(200),
  system: z.string().min(1).max(50).default("dnd5e"),
  systemVersion: z.string().min(1).max(50).default("5.x"),
  foundryVersion: z.string().min(1).max(50).default("14.371"),
  currentSceneId: DomainIdSchema.nullable().default(null),
  /** Current exploration location (§16 Stufe 1). */
  currentLocationId: DomainIdSchema.nullable().optional(),
  beatProgress: z.array(SceneBeatProgressSchema).max(200).default([]),
  createdAt: isoTimestamp,
});

export type Campaign = z.infer<typeof CampaignSchema>;

/* ------------------------------------------------------------------ */
/* Player character                                                    */
/* ------------------------------------------------------------------ */

export const PcRecordSchema = z.object({
  id: DomainIdSchema,
  foundryActorId: z.string().min(1).max(128),
  importedAt: isoTimestamp,
  foundryVersion: z.string().min(1).max(50).nullable().default(null),
  /** Full `actor.toObject()` for re-imports and later server-side extraction. */
  raw: z.record(z.string(), z.unknown()).nullable().default(null),
  /** Normalised view for prompts; the raw object never enters the context. */
  sheet: PcSheetSchema,
});

export type PcRecord = z.infer<typeof PcRecordSchema>;

/* ------------------------------------------------------------------ */
/* NPCs, relationships and knowledge                                   */
/* ------------------------------------------------------------------ */

export const OgasSchema = z.object({
  occupation: z.string().max(1000).default(""),
  goal: z.string().max(1000).default(""),
  attitude: z.string().max(1000).default(""),
  stake: z.string().max(1000).default(""),
});

export type Ogas = z.infer<typeof OgasSchema>;

export const RELATIONSHIP_KINDS = [
  "kinship",
  "employment",
  "debt",
  "rivalry",
  "romance",
  "other",
] as const;

export const RelationshipKindSchema = z.enum(RELATIONSHIP_KINDS);
export type RelationshipKind = z.infer<typeof RelationshipKindSchema>;

export const DISPOSITIONS = ["hostile", "indifferent", "friendly"] as const;
export const DispositionSchema = z.enum(DISPOSITIONS);
export type Disposition = z.infer<typeof DispositionSchema>;

export const RelationshipHistoryEntrySchema = z.object({
  disposition: DispositionSchema.optional(),
  delta: z.number().int().optional(),
  reason: z.string().max(200).default(""),
  at: isoTimestamp,
});

export type RelationshipHistoryEntry = z.infer<typeof RelationshipHistoryEntrySchema>;

/**
 * A directed edge: `fromId` feels `disposition`/`affinity` towards `toId`.
 *
 * `disposition` is the primary 5e social attitude; `affinity` is a secondary
 * long-term track. `kind` is separate from both.
 */
export const RelationshipSchema = z.object({
  fromId: DomainIdSchema,
  toId: DomainIdSchema,
  disposition: DispositionSchema.default("indifferent"),
  affinity: z.number().int().min(AFFINITY_MIN).max(AFFINITY_MAX).default(0),
  kind: RelationshipKindSchema.default("other"),
  label: z.string().max(200).default(""),
  notes: z.string().max(2000).default(""),
  history: z.array(RelationshipHistoryEntrySchema).max(200).default([]),
});

export type Relationship = z.infer<typeof RelationshipSchema>;

export const KNOWLEDGE_STATES = ["knows", "believes", "suspects", "unaware"] as const;
export const KnowledgeStateSchema = z.enum(KNOWLEDGE_STATES);
export type KnowledgeState = z.infer<typeof KnowledgeStateSchema>;

/** One NPC's stance towards one campaign fact. */
export const NpcKnowledgeSchema = z.object({
  npcId: DomainIdSchema,
  factId: DomainIdSchema,
  state: KnowledgeStateSchema,
  source: z.string().max(500).optional(),
});

export type NpcKnowledge = z.infer<typeof NpcKnowledgeSchema>;

export const NpcSchema = z
  .object({
    id: DomainIdSchema,
    name: z.string().min(1).max(200),
    img: z.string().max(1000).nullable().default(null),
    foundryActorId: z.string().min(1).max(128).nullable().default(null),
    ogas: OgasSchema,
    description: z.string().max(8000).default(""),
    secrets: z.array(z.string().min(1).max(2000)).max(100).default([]),
    locationId: DomainIdSchema.nullable().default(null),
    present: z.boolean().default(false),
    knowledge: z.array(NpcKnowledgeSchema).max(200).default([]),
    relationships: z.array(RelationshipSchema).max(200).default([]),
  })
  .superRefine((npc, ctx) => {
    npc.knowledge.forEach((entry, index) => {
      if (entry.npcId !== npc.id) {
        ctx.addIssue({
          code: "custom",
          path: ["knowledge", index, "npcId"],
          message: `knowledge entry belongs to "${entry.npcId}", not "${npc.id}"`,
        });
      }
    });
    npc.relationships.forEach((edge, index) => {
      if (edge.fromId !== npc.id) {
        ctx.addIssue({
          code: "custom",
          path: ["relationships", index, "fromId"],
          message: `relationship starts at "${edge.fromId}", not "${npc.id}"`,
        });
      }
    });
  });

export type Npc = z.infer<typeof NpcSchema>;

/* ------------------------------------------------------------------ */
/* PC-visible NPC journal (M9)                                         */
/* ------------------------------------------------------------------ */

/** When the PC first/last actually met an NPC. */
export const EncounterSchema = z.object({
  sceneId: DomainIdSchema.nullable().default(null),
  at: isoTimestamp,
  turnId: z.string().max(64).nullable().default(null),
});

export type Encounter = z.infer<typeof EncounterSchema>;

export const NpcJournalKnowledgeSchema = z.object({
  text: z.string().min(1).max(1000),
  sceneId: DomainIdSchema.nullable().default(null),
  at: isoTimestamp,
  turnId: z.string().max(64).nullable().default(null),
  source: JournalSourceSchema.default("dm"),
});

export type NpcJournalKnowledge = z.infer<typeof NpcJournalKnowledgeSchema>;

export const NpcPublicRelationSchema = z.object({
  /** Target NPC id (may refer to a stub profile if not fully known). */
  targetNpcId: DomainIdSchema,
  /** Publicly known relationship label, e.g. "Bruder", "misstraut". */
  label: z.string().min(1).max(200),
  /** Optional public disposition/valence. */
  attitude: PublicRelationAttitudeSchema.default("unknown"),
  sceneId: DomainIdSchema.nullable().default(null),
  at: isoTimestamp,
  turnId: z.string().max(64).nullable().default(null),
  source: JournalSourceSchema.default("dm"),
});

export type NpcPublicRelation = z.infer<typeof NpcPublicRelationSchema>;

/**
 * Public information the PC has about an NPC. Deliberately separate from
 * `Npc` (DM state): no secrets, no OGAS goals/stakes and no hidden knowledge.
 */
export const NpcProfileSchema = z.object({
  npcId: DomainIdSchema,
  /** Public display name (needed for stub profiles created from mentions). */
  name: z.string().max(200).default(""),
  /** Public role/occupation shown in panel; only from public text. */
  occupation: z.string().max(200).default(""),
  appearance: z.string().max(2000).default(""),
  aliases: z.array(z.string().min(1).max(200)).max(20).default([]),
  firstSeen: EncounterSchema.nullable().default(null),
  lastSeen: EncounterSchema.nullable().default(null),
  knowledge: z.array(NpcJournalKnowledgeSchema).max(50).default([]),
  questIds: z.array(DomainIdSchema).max(50).default([]),
  /** Provenance per linked quest id; unlisted ids default to "dm". */
  questSources: z.record(DomainIdSchema, JournalSourceSchema).default({}),
  /** Publicly known relations to other known/stub NPCs. */
  relations: z.array(NpcPublicRelationSchema).max(50).default([]),
});

export type NpcProfile = z.infer<typeof NpcProfileSchema>;

/**
 * Player-private notes are deliberately NOT part of `NpcProfile`: they are not
 * public journal data, not DM truth and never enter a model prompt. They are
 * keyed by the Foundry player id so notes survive reconnects and cannot leak
 * to another player.
 */
export const PlayerNoteRecordSchema = z.object({
  ownerId: z.string().min(1).max(128),
  npcId: DomainIdSchema,
  note: z.string().max(4000),
  updatedAt: isoTimestamp,
});

export type PlayerNoteRecord = z.infer<typeof PlayerNoteRecordSchema>;

export const PlayerNotesFileSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  records: z.array(PlayerNoteRecordSchema).max(1000).default([]),
});

export type PlayerNotesFile = z.infer<typeof PlayerNotesFileSchema>;

export const QUEST_STATUSES = ["open", "active", "completed", "failed"] as const;
export const QuestStatusSchema = z.enum(QUEST_STATUSES);
export type QuestStatus = z.infer<typeof QuestStatusSchema>;

/** A public quest record; secret objectives belong in facts/NPC secrets. */
export const QuestSchema = z.object({
  id: DomainIdSchema,
  title: z.string().min(1).max(200),
  status: QuestStatusSchema.default("open"),
  summary: z.string().min(1).max(2000).default(""),
  npcIds: z.array(DomainIdSchema).max(50).default([]),
  sceneId: DomainIdSchema.nullable().default(null),
  /** Optional fact that completes this quest when it becomes publicly known. */
  targetFactId: DomainIdSchema.nullable().default(null),
});

export type Quest = z.infer<typeof QuestSchema>;

/* ------------------------------------------------------------------ */
/* Facts and scenes                                                    */
/* ------------------------------------------------------------------ */

export const FactSchema = z.object({
  id: DomainIdSchema,
  text: z.string().min(1).max(4000),
  truth: z.boolean().default(true),
  secret: z.boolean().default(false),
});

export type Fact = z.infer<typeof FactSchema>;

export const BeatTriggerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("scene_entered"),
  }),
  z.object({
    type: z.literal("fact_known"),
    factId: DomainIdSchema,
  }),
  z.object({
    type: z.literal("player_action"),
    /** Any of these phrases (case-insensitive) establishes the beat. */
    phrases: z.array(z.string().min(1).max(200)).min(1).max(20),
  }),
  z.object({
    type: z.literal("manual"),
  }),
]);

export type BeatTrigger = z.infer<typeof BeatTriggerSchema>;

export const SceneBeatSchema = z.object({
  id: DomainIdSchema,
  summary: z.string().min(1).max(500),
  required: z.boolean().default(true),
  trigger: BeatTriggerSchema,
  /** Fact ids that may be revealed/established only after this beat is reached. */
  unlockFactIds: z.array(DomainIdSchema).max(50).default([]),
  /** After this many player turns without a newly reached required beat, nudge the DM. */
  stallTurns: z.number().int().min(1).max(20).nullable().default(null),
  /** Spoiler-safe NPC initiative used when the beat stalls. */
  stallNpcAction: z.string().max(1000).default(""),
  /** Optional NPC who should perform the stall initiative. */
  stallNpcId: DomainIdSchema.nullable().default(null),
});

export type SceneBeat = z.infer<typeof SceneBeatSchema>;

export const SceneSchema = z.object({
  id: DomainIdSchema,
  name: z.string().min(1).max(200),
  location: z.string().max(200).default(""),
  locationId: DomainIdSchema.nullable().optional(),
  objective: z.string().max(1000).default(""),
  mood: z.string().max(1000).default(""),
  description: z.string().max(20_000).default(""),
  presentNpcIds: z.array(DomainIdSchema).max(100).default([]),
  secrets: z.array(z.string().min(1).max(2000)).max(100).default([]),
  beats: z.array(SceneBeatSchema).max(20).default([]),
  ended: z.boolean().default(false),
});

export type Scene = z.infer<typeof SceneSchema>;

/** Per-PC exploration ledger (§16 Stufe 2): established facts and search clock. */
export const DiscoveryLedgerSchema = z.object({
  schemaVersion: z.literal(1),
  pcId: DomainIdSchema,
  /** Public fact ids this PC has discovered through exploration. */
  discoveredFactIds: z.array(DomainIdSchema).max(500).default([]),
  /** Failed searches per location id; drives the investigation clock. */
  failedSearches: z.record(DomainIdSchema, z.number().int().min(0).max(100)).default({}),
  updatedAt: z.string().default(() => new Date().toISOString()),
});

export type DiscoveryLedger = z.infer<typeof DiscoveryLedgerSchema>;
