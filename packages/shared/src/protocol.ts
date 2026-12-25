import { z } from "zod";

import { CombatActionKindSchema, CombatEncounterSchema, EncounterStatusSchema } from "./combat";
import { DomainIdSchema } from "./ids";

/**
 * Wire protocol between the Foundry module and the virtual-DM server.
 *
 * The module is a dumb bridge: it authenticates, forwards player actions and
 * executes Foundry-side commands. The server never trusts the module and the
 * module never trusts the server, so both directions are validated.
 */

export const PROTOCOL_VERSION = 8 as const;

const versionString = z.string().min(1).max(64);
const idString = z.string().min(1).max(128);
const labelString = z.string().min(1).max(200);

/* ------------------------------------------------------------------ */
/* D&D 5e vocabulary                                                   */
/* ------------------------------------------------------------------ */

export const ABILITY_KEYS = ["str", "dex", "con", "int", "wis", "cha"] as const;
export const AbilityKeySchema = z.enum(ABILITY_KEYS);
export type AbilityKey = z.infer<typeof AbilityKeySchema>;

export const SKILL_KEYS = [
  "acr",
  "ani",
  "arc",
  "ath",
  "dec",
  "his",
  "ins",
  "itm",
  "inv",
  "med",
  "nat",
  "prc",
  "prf",
  "per",
  "rel",
  "slt",
  "ste",
  "sur",
] as const;
export const SkillKeySchema = z.enum(SKILL_KEYS);
export type SkillKey = z.infer<typeof SkillKeySchema>;

/** German display names, used for chat text and future prompts. */
export const SKILL_LABELS_DE: Record<SkillKey, string> = {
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

export const ABILITY_LABELS_DE: Record<AbilityKey, string> = {
  str: "Stärke",
  dex: "Geschicklichkeit",
  con: "Konstitution",
  int: "Intelligenz",
  wis: "Weisheit",
  cha: "Charisma",
};

export const CheckKindSchema = z.enum(["skill", "ability"]);
export type CheckKind = z.infer<typeof CheckKindSchema>;

/** How a d20 check is rolled. The server fixes this from the circumstances. */
export const RollModeSchema = z.enum(["normal", "advantage", "disadvantage"]);
export type RollMode = z.infer<typeof RollModeSchema>;

/** Origin of a PC-visible journal entry; never user-supplied. */
export const JOURNAL_SOURCES = ["adventure", "system", "dm", "player"] as const;
export const JournalSourceSchema = z.enum(JOURNAL_SOURCES);
export type JournalSource = z.infer<typeof JournalSourceSchema>;

export const PUBLIC_RELATION_ATTITUDES = [
  "friendly",
  "neutral",
  "hostile",
  "suspicious",
  "unknown",
] as const;
export const PublicRelationAttitudeSchema = z.enum(PUBLIC_RELATION_ATTITUDES);
export type PublicRelationAttitude = z.infer<typeof PublicRelationAttitudeSchema>;

/** Player decision on an offered check. `cancel` declines it without rolling. */
export const CheckDecisionChoiceSchema = z.enum(["roll", "cancel"]);

/* ------------------------------------------------------------------ */
/* Player character sheet (normalised view, never the raw actor)       */
/* ------------------------------------------------------------------ */

export const PcSkillSchema = z.object({
  key: SkillKeySchema,
  ability: AbilityKeySchema,
  total: z.number().int(),
  proficient: z.number().int().min(0).max(2),
  passive: z.number().int().nullable(),
});

export type PcSkill = z.infer<typeof PcSkillSchema>;

const PcSaveSchema = z.object({
  total: z.number().int(),
  proficient: z.number().int().min(0).max(2),
});

export const PcSheetSchema = z.object({
  name: labelString,
  img: z.string().max(1000).nullable(),
  level: z.number().int().min(1).max(30),
  classes: z.array(z.string().min(1).max(100)).max(10),
  species: z.string().max(100).nullable(),
  hp: z.object({
    value: z.number().int(),
    max: z.number().int(),
    temp: z.number().int(),
  }),
  ac: z.number().int(),
  profBonus: z.number().int(),
  abilities: z.partialRecord(AbilityKeySchema, z.number().int()),
  saves: z.partialRecord(AbilityKeySchema, PcSaveSchema),
  skills: z.array(PcSkillSchema).max(SKILL_KEYS.length),
  items: z
    .array(
      z.object({
        name: labelString,
        type: z.string().min(1).max(50),
        quantity: z.number().int().min(0),
        equipped: z.boolean(),
      }),
    )
    .max(200),
});

export type PcSheet = z.infer<typeof PcSheetSchema>;

/* ------------------------------------------------------------------ */
/* Client -> server                                                    */
/* ------------------------------------------------------------------ */

export const ClientInfoSchema = z.object({
  name: versionString,
  version: versionString,
  /** Stable Foundry user id; lets private notes survive a WebSocket reconnect. */
  playerId: versionString.optional(),
  foundryVersion: versionString.optional(),
  systemId: versionString.optional(),
  systemVersion: versionString.optional(),
});

export type ClientInfo = z.infer<typeof ClientInfoSchema>;

export const ErrorCodeSchema = z.enum(["unauthorized", "protocol", "rate_limited", "internal"]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const HelloMessageSchema = z.object({
  type: z.literal("hello"),
  protocol: z.literal(PROTOCOL_VERSION),
  // An empty token is structurally valid: the hub answers it with an
  // "unauthorized" error, which is far clearer than a schema violation when the
  // user simply forgot to save the module setting.
  token: z.string().max(512),
  client: ClientInfoSchema,
});

export const PingMessageSchema = z.object({
  type: z.literal("ping"),
  at: z.number().int().nonnegative(),
});

/**
 * The module sends the normalised sheet (for prompts) plus the raw actor object
 * (for re-imports and later server-side feature extraction).
 */
export const ActorImportMessageSchema = z.object({
  type: z.literal("actorImport"),
  actorId: idString,
  sheet: PcSheetSchema,
  raw: z.record(z.string(), z.unknown()).optional(),
});

/**
 * A free-form player action from the panel. The server treats the text as
 * untrusted user content and never puts it into the system prompt.
 */
export const PlayerActionMessageSchema = z.object({
  type: z.literal("playerAction"),
  text: z.string().trim().min(1).max(2000),
});

/**
 * Panel command: open the current scene. The server asks the model for an
 * opening narration and posts it like any other turn.
 */
export const StartSceneMessageSchema = z.object({
  type: z.literal("startScene"),
});

/**
 * Development trigger kept for the M2 check spike: the panel asks the server
 * to run a check. The server clamps the DC and answers with `rollCheck`.
 */
export const RequestCheckMessageSchema = z
  .object({
    type: z.literal("requestCheck"),
    kind: CheckKindSchema.default("skill"),
    skill: SkillKeySchema.optional(),
    ability: AbilityKeySchema.optional(),
    dc: z.number().int().optional(),
    reason: z.string().max(200).optional(),
  })
  .refine(
    (value) => (value.kind === "skill" ? value.skill !== undefined : value.ability !== undefined),
    {
      message: "requestCheck needs a skill for kind=skill or an ability for kind=ability",
      path: ["skill"],
    },
  );

/**
 * The player picked a roll mode (or cancelled) from the check offer the server
 * posted. The server owns the pending offer and rolls only after this message.
 */
export const CheckDecisionMessageSchema = z.object({
  type: z.literal("checkDecision"),
  requestId: idString,
  choice: CheckDecisionChoiceSchema,
});

/** The module reports what Foundry actually rolled. It never reports success. */
export const CheckResultMessageSchema = z.object({
  type: z.literal("checkResult"),
  requestId: idString,
  mode: RollModeSchema,
  total: z.number().int(),
  die: z.number().int().nullable(),
  /** All d20 faces; two entries for advantage/disadvantage. */
  dice: z.array(z.number().int()).max(5),
  modifier: z.number().int().nullable(),
  formula: z.string().max(200),
  messageId: z.string().max(64).nullable(),
});

/** The module could not perform or read the roll; the server aborts the check. */
export const CheckErrorMessageSchema = z.object({
  type: z.literal("checkError"),
  requestId: idString,
  message: z.string().min(1).max(500),
});

/** Player edits their own private note for a known NPC (never in prompts). */
export const UpdateNpcNoteMessageSchema = z.object({
  type: z.literal("updateNpcNote"),
  npcId: idString,
  note: z.string().max(4000),
});

/**
 * Player edits their own public journal entries for an NPC. Only `player`-source
 * entries are replaced; adventure/system/DM entries keep their provenance. The
 * server validates all ids and lengths and never accepts a `source` field.
 */
export const UpdateNpcJournalMessageSchema = z.object({
  type: z.literal("updateNpcJournal"),
  npcId: idString,
  relations: z
    .array(
      z.object({
        targetNpcId: idString,
        label: z.string().min(1).max(200),
        attitude: PublicRelationAttitudeSchema.default("unknown"),
      }),
    )
    .max(50)
    .optional(),
  knowledge: z.array(z.string().min(1).max(1000)).max(50).optional(),
  questIds: z.array(idString).max(50).optional(),
});

export const CombatActionMessageSchema = z.object({
  type: z.literal("combatAction"),
  encounterId: DomainIdSchema,
  action: CombatActionKindSchema,
  attackId: DomainIdSchema.optional(),
  targetId: DomainIdSchema.optional(),
});

export type CombatActionMessage = z.infer<typeof CombatActionMessageSchema>;

export const ClientMessageSchema = z.discriminatedUnion("type", [
  HelloMessageSchema,
  PingMessageSchema,
  ActorImportMessageSchema,
  PlayerActionMessageSchema,
  StartSceneMessageSchema,
  RequestCheckMessageSchema,
  CheckDecisionMessageSchema,
  CheckResultMessageSchema,
  CheckErrorMessageSchema,
  UpdateNpcNoteMessageSchema,
  UpdateNpcJournalMessageSchema,
  CombatActionMessageSchema,
]);

export type ClientMessage = z.infer<typeof ClientMessageSchema>;
export type ActorImportMessage = z.infer<typeof ActorImportMessageSchema>;
export type PlayerActionMessage = z.infer<typeof PlayerActionMessageSchema>;
export type StartSceneMessage = z.infer<typeof StartSceneMessageSchema>;
export type RequestCheckMessage = z.infer<typeof RequestCheckMessageSchema>;
export type CheckDecisionMessage = z.infer<typeof CheckDecisionMessageSchema>;
export type CheckDecisionChoice = z.infer<typeof CheckDecisionChoiceSchema>;
export type CheckResultMessage = z.infer<typeof CheckResultMessageSchema>;
export type CheckErrorMessage = z.infer<typeof CheckErrorMessageSchema>;

/* ------------------------------------------------------------------ */
/* Server -> client                                                    */
/* ------------------------------------------------------------------ */

export const WelcomeMessageSchema = z.object({
  type: z.literal("welcome"),
  protocol: z.literal(PROTOCOL_VERSION),
  serverVersion: versionString,
  campaignId: versionString.nullable(),
});

export const PongMessageSchema = z.object({
  type: z.literal("pong"),
  at: z.number().int().nonnegative(),
});

export const ErrorMessageSchema = z.object({
  type: z.literal("error"),
  code: ErrorCodeSchema,
  message: z.string().min(1).max(2000),
});

export const RollCheckMessageSchema = z.object({
  type: z.literal("rollCheck"),
  requestId: idString,
  actorId: idString,
  kind: CheckKindSchema,
  skill: SkillKeySchema.nullable(),
  ability: AbilityKeySchema.nullable(),
  dc: z.number().int(),
  reason: z.string().max(200),
  mode: RollModeSchema,
});

/**
 * A check the model proposed. The server fixes `mode` (DM adjudication); the
 * panel only offers "roll" and "cancel". The offer lives until decision,
 * cancellation, a new action, scene start or disconnect.
 */
export const CheckOfferMessageSchema = z.object({
  type: z.literal("checkOffer"),
  requestId: idString,
  kind: CheckKindSchema,
  skill: SkillKeySchema.nullable(),
  ability: AbilityKeySchema.nullable(),
  dc: z.number().int(),
  label: labelString,
  reason: z.string().max(200),
  /** Server-determined roll mode; the player cannot override it. */
  mode: RollModeSchema,
});

export const ChatSpeakerSchema = z.object({
  alias: z.string().min(1).max(100),
  actorId: idString.nullable(),
  img: z.string().max(1000).nullable(),
});

export const ChatDeliverySchema = z.object({
  speaker: ChatSpeakerSchema,
  content: z.string().min(1).max(8000),
});

/** Chat lines the module should post to Foundry chat (and show in the panel). */
export const PostChatMessageSchema = z.object({
  type: z.literal("postChat"),
  messages: z.array(ChatDeliverySchema).min(1).max(40),
});

/** Panel-only system line (connection events, import confirmations, errors). */
export const NoticeMessageSchema = z.object({
  type: z.literal("notice"),
  text: z.string().min(1).max(2000),
});

/**
 * The current scene and the NPCs the panel may offer in the `@` dropdown.
 * Sent after a successful hello and whenever the scene becomes known.
 */
export const SceneNpcSchema = z.object({
  id: idString,
  name: labelString,
  occupation: z.string().max(200),
  img: z.string().max(1000).nullable(),
});

export const SceneStateMessageSchema = z.object({
  type: z.literal("sceneState"),
  sceneId: idString.nullable(),
  title: labelString.nullable(),
  /** Public exploration location name for the current scene (§16 Stufe 2). */
  locationName: labelString.nullable().optional(),
  /** Public fact texts already discovered by this PC (no internal ids or secrets). */
  discoveries: z.array(z.string().max(4000)).max(100).optional(),
  presentNpcs: z.array(SceneNpcSchema).max(50),
});

/** A plain-text out-of-character answer. The panel shows it, Foundry chat does not. */
export const DmAnswerMessageSchema = z.object({
  type: z.literal("dmAnswer"),
  text: z.string().trim().min(1).max(8000),
});

/**
 * Offline narration audio generated by the server's Piper adapter.
 *
 * The module only plays this when read-aloud is enabled. Audio is chunked and
 * sent in order, so the panel can append each part to one playback queue.
 */
export const TtsAudioMessageSchema = z.object({
  type: z.literal("ttsAudio"),
  id: idString,
  /** Alias the line was spoken by; used only for logging/debugging. */
  speaker: z.string().min(1).max(100),
  mimeType: z.literal("audio/wav"),
  /** Base64-encoded WAV bytes (kept below the hub's WebSocket payload cap). */
  audio: z.string().base64().min(1).max(1_500_000),
});

/** Public journal knowledge as shown in the panel's "Bekannte NPCs" register. */
export const KnownNpcKnowledgeSchema = z.object({
  text: z.string().min(1).max(1000),
  sceneId: idString.nullable(),
  at: z.iso.datetime(),
  turnId: idString.nullable(),
  source: JournalSourceSchema.default("dm"),
});

export const KnownQuestLinkSchema = z.object({
  id: idString,
  title: labelString,
  status: z.enum(["open", "active", "completed", "failed"]),
  source: JournalSourceSchema.default("dm"),
});

export const KnownNpcRelationSchema = z.object({
  targetNpcId: idString,
  targetName: labelString,
  label: z.string().min(1).max(200),
  attitude: PublicRelationAttitudeSchema,
  source: JournalSourceSchema.default("dm"),
});

export const KnownNpcSchema = z.object({
  id: idString,
  name: labelString,
  img: z.string().max(1000).nullable(),
  /** Public occupation/role (may be empty for stubs). */
  occupation: z.string().max(200),
  appearance: z.string().max(2000),
  aliases: z.array(z.string().min(1).max(200)).max(20),
  firstSeenAt: z.iso.datetime().nullable(),
  firstSeenScene: labelString.nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
  lastSeenScene: labelString.nullable(),
  knowledge: z.array(KnownNpcKnowledgeSchema).max(50),
  quests: z.array(KnownQuestLinkSchema).max(50),
  relations: z.array(KnownNpcRelationSchema).max(50),
  /** Private note for the receiving client only; empty in public broadcasts. */
  playerNote: z.string().max(4000).default(""),
  /** True when NPC is only known by mention/relation, not met in scene. */
  isStub: z.boolean(),
});

/** Sent on connect and after each turn/aftermath; public fields only. */
export const KnownNpcsMessageSchema = z.object({
  type: z.literal("knownNpcs"),
  npcs: z.array(KnownNpcSchema).max(100),
  /** All public quests the player may link to an NPC in the journal. */
  questCatalog: z.array(KnownQuestLinkSchema).max(100).default([]),
});

/** Server-resolved combat result; never generated by the LLM. */
export const CombatDecisionMessageSchema = z.object({
  type: z.literal("combatDecision"),
  encounterId: DomainIdSchema,
  actorId: DomainIdSchema,
  action: CombatActionKindSchema,
  targetId: DomainIdSchema.nullable(),
  hit: z.boolean().nullable(),
  attackRoll: z.number().int().nullable(),
  damage: z.number().int().nullable(),
  text: z.string().min(1).max(1000),
});

export const CombatStateMessageSchema = z.object({
  type: z.literal("combatState"),
  encounter: CombatEncounterSchema,
});

export const CombatEndMessageSchema = z.object({
  type: z.literal("combatEnd"),
  encounterId: DomainIdSchema,
  outcome: EncounterStatusSchema.exclude(["active"]),
});

export const ServerMessageSchema = z.discriminatedUnion("type", [
  WelcomeMessageSchema,
  PongMessageSchema,
  ErrorMessageSchema,
  RollCheckMessageSchema,
  PostChatMessageSchema,
  NoticeMessageSchema,
  SceneStateMessageSchema,
  DmAnswerMessageSchema,
  TtsAudioMessageSchema,
  CheckOfferMessageSchema,
  KnownNpcsMessageSchema,
  CombatStateMessageSchema,
  CombatDecisionMessageSchema,
  CombatEndMessageSchema,
]);

export type WelcomeMessage = z.infer<typeof WelcomeMessageSchema>;
export type PongMessage = z.infer<typeof PongMessageSchema>;
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;
export type RollCheckMessage = z.infer<typeof RollCheckMessageSchema>;
export type ChatSpeaker = z.infer<typeof ChatSpeakerSchema>;
export type ChatDelivery = z.infer<typeof ChatDeliverySchema>;
export type PostChatMessage = z.infer<typeof PostChatMessageSchema>;
export type NoticeMessage = z.infer<typeof NoticeMessageSchema>;
export type SceneNpc = z.infer<typeof SceneNpcSchema>;
export type SceneStateMessage = z.infer<typeof SceneStateMessageSchema>;
export type DmAnswerMessage = z.infer<typeof DmAnswerMessageSchema>;
export type TtsAudioMessage = z.infer<typeof TtsAudioMessageSchema>;
export type CheckOfferMessage = z.infer<typeof CheckOfferMessageSchema>;
export type KnownNpcKnowledge = z.infer<typeof KnownNpcKnowledgeSchema>;
export type KnownQuestLink = z.infer<typeof KnownQuestLinkSchema>;
export type KnownNpcRelation = z.infer<typeof KnownNpcRelationSchema>;
export type KnownNpc = z.infer<typeof KnownNpcSchema>;
export type KnownNpcsMessage = z.infer<typeof KnownNpcsMessageSchema>;
export type UpdateNpcNoteMessage = z.infer<typeof UpdateNpcNoteMessageSchema>;
export type CombatStateMessage = z.infer<typeof CombatStateMessageSchema>;
export type CombatDecisionMessage = z.infer<typeof CombatDecisionMessageSchema>;
export type CombatEndMessage = z.infer<typeof CombatEndMessageSchema>;
export type UpdateNpcJournalMessage = z.infer<typeof UpdateNpcJournalMessageSchema>;
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
