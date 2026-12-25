import { randomUUID } from "node:crypto";

import {
  parseComposerInput,
  resolveComposerTargets,
  SKILL_LABELS_DE,
  type AdventureLocation,
  type Campaign,
  type CheckDecisionMessage,
  type ChatDelivery,
  type CombatActionMessage,
  type CombatDecisionMessage,
  type CombatEncounter,
  type DiscoveryLedger,
  type Fact,
  type Npc,
  type NpcProfile,
  NpcProfileSchema,
  type PlayerNoteRecord,
  type PlayerNotesFile,
  type Quest,
  type RollMode,
  type Scene,
  type SceneNpc,
  type SceneStateMessage,
  type ServerMessage,
  type UpdateNpcJournalMessage,
} from "@virtual-dm/shared";

import {
  AdventureParseError,
  parseAdventure,
  resolvePcReferences,
  type ParsedAdventure,
} from "../adventure/parser";
import { RollError, type ImportedPc, type RollOutcome, type RollRequest } from "../bridge";
import {
  activeCombatant,
  createEncounter,
  pcCombatantId,
  resolveCombatAction,
} from "../combat/encounter";
import { LlmError } from "../llm/errors";
import { extractJsonObject } from "../llm/json";
import { buildAftermathSystemPrompt, buildOocPrompt, buildSystemPrompt } from "../llm/prompt";
import { generateAftermath, generateTurn, type TurnGeneration } from "../llm/turn";
import type { LlmAdapter, LlmMessage } from "../llm/types";
import { silentLogger, type Logger } from "../logger";
import { buildCheckDelivery, formatCheckOutcome } from "../roll-format";
import {
  buildAftermathBriefing,
  buildOocBriefing,
  selectRelevantOocNpcs,
  buildTurnBriefing,
  type ExplorationBriefing,
  type TurnHistoryEntry,
} from "./context";
import {
  applyExplorationSuccess,
  availableExits,
  clockProgress,
  detectExplorationIntent,
  type ExplorationIntent,
} from "./exploration";
import {
  advanceBeatProgressAfterTurn,
  containsProtectedText,
  evaluateSceneBeats,
  mergeBeatProgress,
  publicFactIdsFromText,
  publicFactsForScene,
  redactProtectedTurnText,
} from "./beats";
import {
  acceptTurn,
  buildSpeechDelivery,
  buildTurnDeliveries,
  type AcceptedCheck,
  type AcceptedTurn,
} from "./turn";
import { applyTurnState } from "./state";
import {
  applyPlayerJournalEdit,
  buildKnownNpcs,
  completeQuestsFromKnownFacts,
  seedAdventureRelations,
  touchEncounters,
} from "./journal";

const HISTORY_WINDOW = 6;
const HISTORY_PERSIST_LIMIT = 20;
const CHAT_BATCH_SIZE = 10;

export interface OrchestratorTransport {
  sendTo(clientId: string, message: ServerMessage): boolean;
  broadcast(message: ServerMessage): number;
  /** Connected hub client ids, used to send private payloads selectively. */
  listClientIds?(): string[];
}

export interface OrchestratorOptions {
  adapter: LlmAdapter;
  transport: OrchestratorTransport;
  /** The imported PC, if any. Read lazily so re-imports are picked up. */
  getPc(): ImportedPc | null;
  /** Ask Foundry to roll. The bridge owns dice and success. */
  requestRoll(clientId: string, request: RollRequest): Promise<RollOutcome>;
  /** Read the campaign's adventure.md. */
  readAdventure(): Promise<string | null>;
  /** Optional JSONL sink for actions and turns. */
  appendLog?(entry: Record<string, unknown>): Promise<unknown>;
  /** Persist NPC state changes (M7). */
  saveNpc?(npc: Npc): Promise<unknown>;
  /** Load persisted NPCs/facts to overlay on the parsed adventure (M7). */
  listNpcs?(): Promise<Npc[]>;
  listFacts?(): Promise<Fact[]>;
  /** PC-visible NPC journal and quests (M9). */
  listProfiles?(): Promise<NpcProfile[]>;
  saveProfile?(profile: NpcProfile): Promise<unknown>;
  /** Player-private NPC notes (never part of profiles or prompts). */
  getPlayerNotes?(): Promise<PlayerNotesFile>;
  savePlayerNotes?(notes: PlayerNotesFile): Promise<unknown>;
  /** Stable note owner for a hub client (Foundry player id when available). */
  noteOwnerForClient?(clientId: string): string;
  listQuests?(): Promise<Quest[]>;
  saveQuest?(quest: Quest): Promise<unknown>;
  /** Persist/load campaign meta (current scene / beat progress). */
  getCampaign?(): Promise<Campaign | null>;
  saveCampaign?(campaign: Campaign): Promise<unknown>;
  saveCurrentSceneId?(sceneId: string): Promise<unknown>;
  /** Exploration location state (§16 Stufe 1). */
  listLocations?(): Promise<AdventureLocation[]>;
  saveLocation?(location: AdventureLocation): Promise<unknown>;
  saveCurrentLocationId?(locationId: string | null): Promise<unknown>;
  /** Per-PC discovery ledger and investigation clock (§16 Stufe 2). */
  getDiscoveryLedger?(pcId: string): Promise<DiscoveryLedger | null>;
  saveDiscoveryLedger?(ledger: DiscoveryLedger): Promise<unknown>;
  /** Server-owned combat encounter (§16 Stufe 3). */
  getEncounter?(): Promise<CombatEncounter | null>;
  saveEncounter?(encounter: CombatEncounter | null): Promise<unknown>;
  /** Persist/load compact public turn history (ring buffer). */
  readHistory?(): Promise<unknown>;
  saveHistory?(entries: unknown[]): Promise<unknown>;
  logger?: Logger;
  language?: string;
}

export interface Orchestrator {
  /** Parse the adventure. Never throws; failures become notices on the next turn. */
  load(): Promise<void>;
  startScene(clientId: string): void;
  handleAction(clientId: string, text: string): void;
  /** Apply the player's choice from a `checkOffer`. */
  handleCheckDecision(clientId: string, message: CheckDecisionMessage): void;
  /** Drop pending check offers for a disconnected client. */
  cancelOffersForClient(clientId: string): number;
  /** Send the current scene + present NPCs to one client or to everyone. */
  sendSceneState(clientId?: string): Promise<void>;
  /** Update player-owned private NPC note (no LLM, no DM truth). */
  updateNpcNote(clientId: string, npcId: string, note: string): Promise<void>;
  /** Edit player-source public journal entries for an NPC (no LLM). */
  updateNpcJournal(clientId: string, edit: UpdateNpcJournalMessage): Promise<void>;
  /** Resolve a structured action in the active server-owned encounter. */
  handleCombatAction(clientId: string, message: CombatActionMessage): Promise<void>;
  /** Wait for in-flight turns (tests and graceful shutdown). */
  idle(): Promise<void>;
  readonly loaded: boolean;
}

interface ReadyState {
  status: "ready";
  adventure: ParsedAdventure;
  sceneId: string;
}

interface FailedState {
  status: "missing" | "error";
  detail: string;
}

type LoadState = ReadyState | FailedState;

/** A check the model proposed and the player has not decided on yet. */
interface PendingCheckOffer {
  requestId: string;
  clientId: string;
  check: AcceptedCheck;
  historyEntry: TurnHistoryEntry;
  sceneId: string;
  /** Server-owned exploration intent, resolved from the location graph. */
  exploration?: ExplorationIntent;
}

/**
 * The turn loop: player action -> context -> model -> validate -> chat.
 *
 * A turn that proposes a check is split into two passes: the setup narration is
 * posted first, the player chooses a roll mode, Foundry rolls, and a second,
 * narrower model call narrates the consequences of the final result. The dice
 * stay server/Foundry-owned; the model only ever sees the verdict.
 */
export function createOrchestrator(options: OrchestratorOptions): Orchestrator {
  const { adapter, transport } = options;
  const logger = options.logger ?? silentLogger;
  const language = options.language ?? "de";

  let state: LoadState = {
    status: "missing",
    detail: "Kein Abenteuer geladen. Lege adventure.md in der Kampagne an.",
  };
  let loadPromise: Promise<void> | null = null;
  let history: TurnHistoryEntry[] = [];
  let historyPcId: string | null = null;
  let locations: AdventureLocation[] = [];
  let encounter: CombatEncounter | null = null;

  const running = new Set<Promise<void>>();
  const busy = new Set<string>();
  const offers = new Map<string, PendingCheckOffer>();
  const pendingOpenings = new Set<string>();

  const notice = (text: string, clientId?: string): void => {
    if (clientId !== undefined) {
      transport.sendTo(clientId, { type: "notice", text });
      return;
    }
    transport.broadcast({ type: "notice", text });
  };

  /** Escape hatch around control-flow narrowing after `load()` mutates state. */
  const readState = (): LoadState => state;

  const postDeliveries = (deliveries: ChatDelivery[]): void => {
    for (let index = 0; index < deliveries.length; index += CHAT_BATCH_SIZE) {
      transport.broadcast({
        type: "postChat",
        messages: deliveries.slice(index, index + CHAT_BATCH_SIZE),
      });
    }
  };

  const appendLog = async (entry: Record<string, unknown>): Promise<void> => {
    if (options.appendLog === undefined) {
      return;
    }
    try {
      await options.appendLog(entry);
    } catch (error) {
      logger.warn("Could not append the campaign log", error);
    }
  };

  const persistHistory = async (): Promise<void> => {
    if (options.saveHistory === undefined) return;
    try {
      await options.saveHistory(history.slice(-HISTORY_PERSIST_LIMIT));
    } catch (error) {
      logger.warn("Could not persist public turn history", error);
    }
  };

  const loadHistory = async (): Promise<TurnHistoryEntry[]> => {
    if (options.readHistory === undefined) return [];
    try {
      const raw = await options.readHistory();
      if (!Array.isArray(raw)) return [];
      // Trust-but-bound: keep only well-shaped public entries.
      const entries = raw.filter((e): e is TurnHistoryEntry => {
        if (!e || typeof e !== "object") return false;
        const r = e as Record<string, unknown>;
        return typeof r.kind === "string" && typeof r.action === "string" && typeof r.narration === "string";
      });
      return entries.slice(-HISTORY_PERSIST_LIMIT);
    } catch (error) {
      logger.warn("Could not load public turn history; starting fresh", error);
      return [];
    }
  };

  const loadJournal = async (): Promise<{ profiles: NpcProfile[]; quests: Quest[] }> => {
    const [profiles, quests] = await Promise.all([
      options.listProfiles?.().catch((error) => {
        logger.warn("Could not load NPC profiles; starting fresh", error);
        return [] as NpcProfile[];
      }) ?? Promise.resolve([]),
      options.listQuests?.().catch((error) => {
        logger.warn("Could not load quests; starting fresh", error);
        return [] as Quest[];
      }) ?? Promise.resolve([]),
    ]);
    return { profiles, quests };
  };

  /** Resolve the active location from campaign state, falling back to the scene. */
  const resolveLocation = (
    scene: Scene,
    campaign: Campaign | null,
  ): AdventureLocation | null => {
    for (const id of [campaign?.currentLocationId, scene.locationId]) {
      const match = locations.find((candidate) => candidate.id === id);
      if (match !== undefined) return match;
    }
    return null;
  };

  /** Public facts established so far (beat progress + location/PC exploration discoveries). */
  const establishedFactIds = (
    campaign: Campaign | null,
    ledger: DiscoveryLedger | null = null,
  ): Set<string> => {
    const ids = new Set<string>();
    for (const progress of campaign?.beatProgress ?? []) {
      for (const id of progress.establishedFactIds) ids.add(id);
    }
    for (const location of locations) {
      for (const id of location.discovered) ids.add(id);
    }
    for (const id of ledger?.discoveredFactIds ?? []) ids.add(id);
    return ids;
  };

  const buildExplorationBriefing = (
    adventure: ParsedAdventure,
    location: AdventureLocation | null,
    established: ReadonlySet<string>,
    gated: ReadonlySet<string>,
    extras: {
      arrivedAt?: string | null;
      revealedFacts?: string[];
      failedSearches?: number;
    } = {},
  ): ExplorationBriefing | null => {
    if (location === null) return null;
    const nameById = new Map(locations.map((candidate) => [candidate.id, candidate.name]));
    return {
      location,
      exits: availableExits(location, established).map((exit) => {
        const name = nameById.get(exit.to) ?? exit.to;
        return exit.label === undefined ? { name } : { name, label: exit.label };
      }),
      discoveredFacts: [...established]
        .filter((id) => !gated.has(id))
        .map((id) => adventure.facts.find((fact) => fact.id === id)?.text)
        .filter((text): text is string => text !== undefined),
      searchProgress: clockProgress(extras.failedSearches ?? 0),
      arrivedAt: extras.arrivedAt ?? null,
      revealedFacts: extras.revealedFacts ?? [],
    };
  };

  const persistLocations = async (changed: readonly AdventureLocation[]): Promise<void> => {
    for (const location of changed) {
      try {
        await options.saveLocation?.(location);
      } catch (error) {
        logger.warn(`Could not persist location "${location.id}"`, error);
      }
    }
  };

  const persistCurrentLocationId = async (locationId: string | null): Promise<void> => {
    try {
      await options.saveCurrentLocationId?.(locationId);
    } catch (error) {
      logger.warn(`Could not persist current location "${locationId}"`, error);
    }
  };

  /** Start a server-owned encounter when a scene authors enemies (§16 Stufe 3). */
  type CombatDecisionPayload = Omit<CombatDecisionMessage, "type" | "encounterId">;

  /** Resolve enemy turns until the PC is active or the encounter is over. */
  const advanceEnemyTurns = (
    start: CombatEncounter,
  ): { encounter: CombatEncounter; decisions: CombatDecisionPayload[] } => {
    let current = start;
    const decisions: CombatDecisionPayload[] = [];
    for (let step = 0; step < 12 && current.status === "active"; step += 1) {
      const next = activeCombatant(current);
      if (next === null || next.side !== "enemy") break;
      const target = current.combatants
        .filter((candidate) => candidate.side === "pc" && candidate.hp > 0)
        .sort((a, b) => a.hp - b.hp || a.id.localeCompare(b.id))[0];
      const attack = next.attacks[0];
      const result = resolveCombatAction(
        current,
        target === undefined || attack === undefined
          ? { action: "endTurn" }
          : { action: "attack", attackId: attack.id, targetId: target.id },
      );
      current = result.encounter;
      decisions.push(result.decision);
    }
    return { encounter: current, decisions };
  };

  const beginSceneEncounter = async (
    clientId: string,
    adventure: ParsedAdventure,
    scene: Scene,
  ): Promise<void> => {
    if (encounter !== null && encounter.status === "active") return;
    const enemyIds = scene.presentEnemyIds ?? [];
    if (enemyIds.length === 0) return;
    const pc = options.getPc();
    if (pc === null) return;

    const enemyNames = enemyIds
      .map((id) => adventure.statblocks.find((statblock) => statblock.id === id)?.name ?? id)
      .join(", ");
    const started = createEncounter({
      encounterId: `enc_${randomUUID()}`,
      sceneId: scene.id,
      pc: pc.sheet,
      foundryActorId: pc.foundryActorId,
      statblocks: adventure.statblocks,
      enemyIds,
    });
    const after = advanceEnemyTurns(started);
    for (const decision of after.decisions) {
      transport.broadcast({ type: "combatDecision", encounterId: started.id, ...decision });
    }
    if (after.encounter.status !== "active") {
      await clearEncounter(after.encounter.status);
    } else {
      encounter = after.encounter;
      try {
        await options.saveEncounter?.(encounter);
      } catch (error) {
        logger.warn("Could not persist combat encounter", error);
      }
      transport.broadcast({ type: "combatState", encounter });
      notice(`Kampf beginnt: ${enemyNames} greift an! Wähle eine Aktion im Panel.`, clientId);
    }
    await appendLog({
      type: "combatStart",
      clientId,
      sceneId: scene.id,
      encounterId: started.id,
      enemyIds,
      outcome: after.encounter.status,
    });
  };

  const clearEncounter = async (outcome: "victory" | "defeat" | "fled"): Promise<void> => {
    const ended = encounter;
    encounter = null;
    try {
      await options.saveEncounter?.(null);
    } catch (error) {
      logger.warn("Could not clear combat encounter", error);
    }
    if (ended !== null) {
      transport.broadcast({ type: "combatEnd", encounterId: ended.id, outcome });
    }
  };

  const persistNpcs = async (npcs: Npc[]): Promise<void> => {
    if (options.saveNpc === undefined || npcs.length === 0) {
      return;
    }
    for (const npc of npcs) {
      try {
        await options.saveNpc(npc);
      } catch (error) {
        logger.warn(`Could not persist NPC "${npc.id}"`, error);
      }
    }
  };

  const persistJournal = async (profiles: NpcProfile[], profileIds: string[], quests: Quest[], questIds: string[]): Promise<void> => {
    if (options.saveProfile) {
      for (const id of profileIds) {
        const profile = profiles.find((candidate) => candidate.npcId === id);
        if (!profile) continue;
        try {
          await options.saveProfile(profile);
        } catch (error) {
          logger.warn(`Could not persist NPC profile "${id}"`, error);
        }
      }
    }
    if (options.saveQuest) {
      for (const id of questIds) {
        const quest = quests.find((candidate) => candidate.id === id);
        if (!quest) continue;
        try {
          await options.saveQuest(quest);
        } catch (error) {
          logger.warn(`Could not persist quest "${id}"`, error);
        }
      }
    }
  };

  const removeOffer = (requestId: string): PendingCheckOffer | null => {
    const offer = offers.get(requestId);
    if (offer === undefined) {
      return null;
    }
    offers.delete(requestId);
    return offer;
  };

  const cancelOffers = (clientId: string, reason: string | null): number => {
    let cancelled = 0;
    for (const [requestId, offer] of offers) {
      if (offer.clientId !== clientId) {
        continue;
      }
      removeOffer(requestId);
      cancelled += 1;
    }
    if (cancelled > 0 && reason !== null) {
      notice(reason, clientId);
    }
    return cancelled;
  };

  const emptySceneState = (): SceneStateMessage => ({
    type: "sceneState",
    sceneId: null,
    title: null,
    presentNpcs: [],
  });

  const loadDiscoveryLedger = async (pcId: string): Promise<DiscoveryLedger | null> => {
    try {
      return (await options.getDiscoveryLedger?.(pcId)) ?? null;
    } catch (error) {
      logger.warn(`Could not load discovery ledger for "${pcId}"`, error);
      return null;
    }
  };

  const saveDiscoveryLedger = async (ledger: DiscoveryLedger): Promise<void> => {
    try {
      await options.saveDiscoveryLedger?.(ledger);
    } catch (error) {
      logger.warn(`Could not persist discovery ledger for "${ledger.pcId}"`, error);
    }
  };

  const buildSceneState = (
    ledger: DiscoveryLedger | null = null,
    campaign: Campaign | null = null,
  ): SceneStateMessage => {
    const current = state;
    if (current.status !== "ready") {
      return emptySceneState();
    }

    const pc = options.getPc();
    const pcId = pc === null ? "pc-unimported" : pcDomainId(pc.foundryActorId);
    const adventure = resolvePcReferences(current.adventure, pcId);
    const scene = adventure.scenes.find((candidate) => candidate.id === current.sceneId);
    if (scene === undefined) {
      return emptySceneState();
    }

    const npcs: SceneNpc[] = presentNpcs(scene, adventure).map((npc) => ({
      id: npc.id,
      name: npc.name,
      occupation: npc.ogas.occupation,
      img: npc.img,
    }));
    const factTextById = new Map(adventure.facts.map((fact) => [fact.id, fact.text]));
    const discoveredIds = new Set(ledger?.discoveredFactIds ?? []);
    for (const location of locations) {
      for (const id of location.discovered) discoveredIds.add(id);
    }
    const discoveries = [...discoveredIds]
      .map((id) => factTextById.get(id))
      .filter((text): text is string => text !== undefined)
      .slice(0, 100);
    const currentLocation = resolveLocation(scene, campaign);
    return {
      type: "sceneState",
      sceneId: scene.id,
      title: scene.name,
      ...(currentLocation !== null ? { locationName: currentLocation.name } : {}),
      discoveries,
      presentNpcs: npcs,
    };
  };

  const sendSceneState = async (clientId?: string): Promise<void> => {
    const pc = options.getPc();
    const campaign = (await options.getCampaign?.()) ?? null;
    if (clientId === undefined) {
      // Broadcast only public state; a per-PC discovery ledger must never leak
      // to another player's panel.
      transport.broadcast(buildSceneState(null, campaign));
      if (encounter !== null && encounter.status === "active") {
        transport.broadcast({ type: "combatState", encounter });
      }
      await sendKnownNpcs();
      return;
    }
    const ledger = pc === null ? null : await loadDiscoveryLedger(pcDomainId(pc.foundryActorId));
    transport.sendTo(clientId, buildSceneState(ledger, campaign));
    if (encounter !== null && encounter.status === "active") {
      transport.sendTo(clientId, { type: "combatState", encounter });
    }
    await sendKnownNpcs(clientId);
  };

  let journalProfiles: NpcProfile[] = [];
  let journalQuests: Quest[] = [];
  let playerNotes: PlayerNoteRecord[] = [];

  const pcInfo = (): { id: string; name: string } | null => {
    const pc = options.getPc();
    return pc === null ? null : { id: pcDomainId(pc.foundryActorId), name: pc.sheet.name };
  };

  const ensureAdventureRelations = async (): Promise<void> => {
    const current = state;
    if (current.status !== "ready" || current.adventure.knownRelations.length === 0) {
      return;
    }
    const changed = seedAdventureRelations(
      current.adventure.knownRelations,
      current.adventure.npcs,
      journalProfiles,
      pcInfo(),
      () => new Date(),
    );
    if (changed.length > 0) {
      await persistJournal(journalProfiles, changed, journalQuests, []);
    }
  };

  const noteOwner = (clientId: string): string =>
    options.noteOwnerForClient?.(clientId) ?? clientId;

  const notesForOwner = (owner: string): Map<string, string> =>
    new Map(
      playerNotes
        .filter((entry) => entry.ownerId === owner && entry.note.length > 0)
        .map((entry) => [entry.npcId, entry.note]),
    );

  const personalizedKnownNpcs = (owner: string) => {
    const current = state;
    if (current.status !== "ready") return null;
    return buildKnownNpcs(
      current.adventure.npcs,
      journalProfiles,
      journalQuests,
      current.adventure.scenes,
      notesForOwner(owner),
      pcInfo(),
    );
  };

  const sendKnownNpcs = async (clientId?: string): Promise<void> => {
    await ensureAdventureRelations();
    const current = state;
    if (current.status !== "ready") return;
    if (clientId !== undefined) {
      const message = personalizedKnownNpcs(noteOwner(clientId));
      if (message !== null) transport.sendTo(clientId, message);
      return;
    }

    // The common message contains no private notes at all. Each connected
    // client then gets a personalised follow-up with only its owner's notes.
    transport.broadcast(
      buildKnownNpcs(
        current.adventure.npcs,
        journalProfiles,
        journalQuests,
        current.adventure.scenes,
        undefined,
        pcInfo(),
      ),
    );
    const ownersWithNotes = new Set(
      playerNotes.filter((entry) => entry.note.length > 0).map((entry) => entry.ownerId),
    );
    if (ownersWithNotes.size === 0) return;
    for (const connectedId of transport.listClientIds?.() ?? []) {
      const owner = noteOwner(connectedId);
      if (!ownersWithNotes.has(owner)) continue;
      const message = personalizedKnownNpcs(owner);
      if (message !== null) transport.sendTo(connectedId, message);
    }
  };

  const updateNpcNote = async (clientId: string, npcId: string, note: string): Promise<void> => {
    const cleanNote = String(note ?? "").slice(0, 4000);
    const owner = noteOwner(clientId);
    const current = state;
    const knownNpc =
      journalProfiles.some((candidate) => candidate.npcId === npcId) ||
      (current.status === "ready" && current.adventure.npcs.some((candidate) => candidate.id === npcId));
    if (!knownNpc) {
      notice("NPC nicht gefunden.", clientId);
      return;
    }

    // A note needs a public profile entry to show up in the panel, but the note
    // itself stays out of that profile.
    if (!journalProfiles.some((candidate) => candidate.npcId === npcId)) {
      const npc = current.status === "ready" ? current.adventure.npcs.find((candidate) => candidate.id === npcId) : undefined;
      const profile = NpcProfileSchema.parse({
        npcId,
        name: npc?.name ?? "",
        occupation: npc?.ogas.occupation ?? "",
      });
      journalProfiles = [...journalProfiles, profile];
      if (options.saveProfile) {
        try {
          await options.saveProfile(profile);
        } catch (error) {
          logger.warn(`Could not persist NPC profile "${npcId}"`, error);
        }
      }
    }

    playerNotes = playerNotes.filter(
      (entry) => !(entry.ownerId === owner && entry.npcId === npcId),
    );
    if (cleanNote.length > 0) {
      playerNotes.push({
        ownerId: owner,
        npcId,
        note: cleanNote,
        updatedAt: new Date().toISOString(),
      });
    }

    if (options.savePlayerNotes) {
      try {
        await options.savePlayerNotes({ schemaVersion: 1, records: playerNotes });
      } catch (error) {
        logger.warn("Could not persist player notes", error);
      }
    }
    await sendKnownNpcs(clientId);
  };

  const updateNpcJournal = async (
    clientId: string,
    edit: UpdateNpcJournalMessage,
  ): Promise<void> => {
    const current = state;
    const knownNpc =
      journalProfiles.some((candidate) => candidate.npcId === edit.npcId) ||
      (current.status === "ready" && current.adventure.npcs.some((candidate) => candidate.id === edit.npcId));
    if (!knownNpc) {
      notice("NPC nicht gefunden.", clientId);
      return;
    }
    if (!journalProfiles.some((candidate) => candidate.npcId === edit.npcId)) {
      const npc = current.status === "ready" ? current.adventure.npcs.find((candidate) => candidate.id === edit.npcId) : undefined;
      const profile = NpcProfileSchema.parse({
        npcId: edit.npcId,
        name: npc?.name ?? "",
        occupation: npc?.ogas.occupation ?? "",
      });
      journalProfiles = [...journalProfiles, profile];
      await persistJournal(journalProfiles, [edit.npcId], journalQuests, []);
    }

    const changed = applyPlayerJournalEdit(edit, {
      npcs: current.status === "ready" ? current.adventure.npcs : [],
      profiles: journalProfiles,
      quests: journalQuests,
      pcId: pcInfo()?.id ?? null,
    });
    if (changed.length > 0) {
      await persistJournal(journalProfiles, changed, journalQuests, []);
      await appendLog({ type: "playerJournalEdit", clientId, npcId: edit.npcId, fields: Object.keys(edit).filter((key) => key !== "type" && key !== "npcId") });
    }
    await sendKnownNpcs(clientId);
  };

  const advanceScene = async (
    clientId: string,
    loaded: ReadyState,
    endedSceneId: string,
  ): Promise<void> => {
    if (encounter !== null && encounter.status === "active") {
      await clearEncounter("fled");
    }
    const index = loaded.adventure.scenes.findIndex((scene) => scene.id === endedSceneId);
    const nextScene = index >= 0 ? loaded.adventure.scenes[index + 1] : undefined;
    if (!nextScene) {
      notice("Die Szene ist beendet. Es gibt keine nächste Szene.", clientId);
      await appendLog({ type: "sceneEnded", clientId, sceneId: endedSceneId, nextSceneId: null });
      return;
    }

    state = { ...loaded, sceneId: nextScene.id };
    try {
      await options.saveCurrentSceneId?.(nextScene.id);
    } catch (error) {
      logger.warn(`Could not persist current scene "${nextScene.id}"`, error);
    }
    await persistCurrentLocationId(nextScene.locationId ?? null);
    await appendLog({
      type: "sceneTransition",
      clientId,
      fromSceneId: endedSceneId,
      toSceneId: nextScene.id,
      locationId: nextScene.locationId ?? null,
    });
    notice(`Szene beendet. Nächste Szene: ${nextScene.name}.`, clientId);
    await sendSceneState();
    // Opening the next scene must actually happen (reveal/beat moment), not just
    // a notice. Queue it after the current task releases `busy`.
    pendingOpenings.add(clientId);
  };

  const load = async (): Promise<void> => {
    let markdown: string | null;
    try {
      markdown = await options.readAdventure();
    } catch (error) {
      state = {
        status: "error",
        detail: `adventure.md konnte nicht gelesen werden: ${messageOf(error)}`,
      };
      logger.error(state.detail);
      return;
    }

    if (markdown === null) {
      state = {
        status: "missing",
        detail:
          "Kein Abenteuer geladen. Lege adventure.md in der Kampagne an " +
          "(z. B. campaigns/fluesterwald/adventure.md).",
      };
      logger.warn(state.detail);
      return;
    }

    try {
      const adventure = parseAdventure(markdown);
      if (!adventure.scenes.some((scene) => scene.id === adventure.meta.start)) {
        state = {
          status: "error",
          detail: `Die Startszene "${adventure.meta.start}" fehlt im Abenteuer.`,
        };
        logger.error(state.detail);
        return;
      }

      for (const warning of adventure.warnings) {
        logger.warn(`adventure.md line ${warning.line}: ${warning.message}`);
      }

      let merged = adventure;
      try {
        const [storedNpcs, storedFacts] = await Promise.all([
          options.listNpcs?.() ?? Promise.resolve([]),
          options.listFacts?.() ?? Promise.resolve([]),
        ]);
        merged = overlayPersistedState(adventure, storedNpcs, storedFacts);
        if (storedNpcs.length > 0 || storedFacts.length > 0) {
          logger.info(
            `Overlayed persisted state (${storedNpcs.length} NPCs, ${storedFacts.length} facts)`,
          );
        }
      } catch (error) {
        logger.warn("Could not load persisted NPC/fact state; using adventure.md defaults", error);
      }

      let sceneId = merged.meta.start;
      try {
        const campaign = await options.getCampaign?.();
        const persisted = campaign?.currentSceneId ?? null;
        if (persisted && merged.scenes.some((scene) => scene.id === persisted)) {
          sceneId = persisted;
        } else if (persisted) {
          logger.warn(`Persisted currentSceneId "${persisted}" is unknown; falling back to start scene.`);
        }
      } catch (error) {
        logger.warn("Could not load campaign scene state; falling back to start scene", error);
      }

      try {
        const storedLocations = (await options.listLocations?.()) ?? [];
        const byId = new Map(storedLocations.map((location) => [location.id, location]));
        locations = merged.locations.map((location) => byId.get(location.id) ?? location);
      } catch (error) {
        logger.warn("Could not load persisted locations; using adventure.md defaults", error);
        locations = merged.locations;
      }

      state = { status: "ready", adventure: merged, sceneId };
      try {
        const storedEncounter = (await options.getEncounter?.()) ?? null;
        encounter =
          storedEncounter !== null && storedEncounter.sceneId === sceneId && storedEncounter.status === "active"
            ? storedEncounter
            : null;
      } catch (error) {
        logger.warn("Could not load combat encounter; starting without one", error);
        encounter = null;
      }
      history = await loadHistory();
      historyPcId = null;
      const journal = await loadJournal();
      journalProfiles = journal.profiles;
      journalQuests = journal.quests;
      try {
        const notes = await options.getPlayerNotes?.();
        playerNotes = notes?.records ?? [];
      } catch (error) {
        logger.warn("Could not load player notes; starting fresh", error);
        playerNotes = [];
      }
      await ensureAdventureRelations();
      logger.info(
        `Loaded adventure "${merged.meta.title}" ` +
          `(${merged.scenes.length} scenes, ${merged.npcs.length} NPCs, ` +
          `${merged.facts.length} facts, ${merged.warnings.length} warnings, ${history.length} history entries, ${journalProfiles.length} profiles, ${journalQuests.length} quests)`,
      );
    } catch (error) {
      state = {
        status: "error",
        detail:
          error instanceof AdventureParseError
            ? `Abenteuer ungültig: ${error.message}`
            : `Abenteuer konnte nicht gelesen werden: ${messageOf(error)}`,
      };
      logger.error(state.detail);
    }
  };

  const ensureLoaded = async (clientId: string): Promise<ReadyState | null> => {
    if (state.status === "ready") {
      return state;
    }

    loadPromise ??= load().finally(() => {
      loadPromise = null;
    });
    await loadPromise;

    // `load()` mutates `state`; read it through the helper so the compiler does
    // not keep the narrow type from before the await.
    const current = readState();
    if (current.status !== "ready") {
      notice(current.detail, clientId);
      return null;
    }
    return current;
  };

  type TurnIntent =
    { kind: "action"; text: string } | { kind: "speech"; text: string; targetLabels: string[] };

  /**
   * Publish a proposed check and wait for the player's roll-mode choice.
   *
   * The model only proposes; nothing is rolled here. A second proposal replaces
   * the first so the panel never shows two competing offers.
   */
  const offerCheck = (
    clientId: string,
    check: AcceptedCheck,
    historyEntry: TurnHistoryEntry,
    sceneId: string,
    exploration?: ExplorationIntent,
  ): void => {
    cancelOffers(clientId, "Das vorherige Check-Angebot wurde verworfen.");

    const requestId = `offer_${randomUUID()}`;
    offers.set(requestId, { requestId, clientId, check, historyEntry, sceneId, exploration });

    const delivered = transport.sendTo(clientId, {
      type: "checkOffer",
      requestId,
      kind: check.kind,
      skill: check.skill,
      ability: check.ability,
      dc: check.dc,
      label: check.label,
      reason: check.reason,
      mode: check.mode,
    });

    if (!delivered) {
      removeOffer(requestId);
      notice("Foundry ist nicht mehr verbunden, Check-Angebot verworfen.", clientId);
      return;
    }

    logger.info(`Offered ${check.label} check (DC ${check.dc}) to ${clientId}`);
  };

  const turn = async (
    clientId: string,
    intent: TurnIntent | null,
    opening: boolean,
  ): Promise<void> => {
    const pc = options.getPc();
    if (pc === null) {
      notice("Kein Charakter importiert. Bitte zuerst den PC importieren.", clientId);
      return;
    }

    const loaded = await ensureLoaded(clientId);
    if (loaded === null) {
      return;
    }

    const pcId = pcDomainId(pc.foundryActorId);
    // Persisted history survives restarts; only clear it when a different live
    // PC takes over (a null id means no PC has acted since load).
    if (historyPcId !== null && historyPcId !== pcId) {
      history = [];
    }
    historyPcId = pcId;

    const adventure = resolvePcReferences(loaded.adventure, pcId);
    const scene = adventure.scenes.find((candidate) => candidate.id === loaded.sceneId);
    if (scene === undefined) {
      notice(`Szene "${loaded.sceneId}" wurde nicht gefunden.`, clientId);
      return;
    }

    const npcs = presentNpcs(scene, adventure);
    if (opening) {
      await sendSceneState();
      await beginSceneEncounter(clientId, adventure, scene);
    }

    let speech: { targets: Npc[]; text: string } | null = null;
    if (!opening && intent !== null && intent.kind === "speech") {
      const resolved = resolveComposerTargets(
        intent.targetLabels,
        npcs.map((npc) => ({ id: npc.id, name: npc.name })),
      );
      if (resolved.kind === "invalid") {
        notice(resolved.message, clientId);
        return;
      }

      const byId = new Map(npcs.map((npc) => [npc.id, npc]));
      const targets = resolved.targets
        .map((target) => byId.get(target.id))
        .filter((npc): npc is Npc => npc !== undefined);
      if (targets.length !== resolved.targets.length) {
        notice("Mindestens ein Adressat ist nicht mehr anwesend.", clientId);
        return;
      }
      speech = { targets, text: intent.text };
    }

    const actionText = opening ? null : (intent?.text ?? null);
    const campaign = (await options.getCampaign?.()) ?? null;
    const ledger = await loadDiscoveryLedger(pcId);
    const { facts, beatState } = publicFactsForScene(scene, npcs, adventure.facts, campaign);
    const established = establishedFactIds(campaign, ledger);
    const currentLocation = resolveLocation(scene, campaign);
    const failedSearches = currentLocation === null ? 0 : (ledger?.failedSearches[currentLocation.id] ?? 0);
    const explorationIntent =
      !opening && speech === null && actionText !== null
        ? detectExplorationIntent(
            actionText,
            locations,
            currentLocation?.id,
            established,
            beatState.gatedFactIds,
            npcs.map((npc) => npc.name),
            failedSearches,
          )
        : null;
    const explorationBriefing = buildExplorationBriefing(
      adventure,
      currentLocation,
      established,
      beatState.gatedFactIds,
      { failedSearches },
    );
    const stallNpc = beatState.stall?.npcId ? npcs.find((npc) => npc.id === beatState.stall?.npcId)?.name ?? beatState.stall.npcId : null;
    const turnId = `turn_${randomUUID()}`;

    const briefing = buildTurnBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts,
      pcId,
      pc: pc.sheet,
      history,
      action: actionText,
      speech:
        speech === null
          ? null
          : { targetNames: speech.targets.map((npc) => npc.name), text: speech.text },
      opening,
      profiles: journalProfiles,
      quests: journalQuests,
      beats: beatState.statuses,
      activeBeat: beatState.activeBeat,
      stall: beatState.stall ? { ...beatState.stall, npcName: stallNpc } : null,
      gatedFactIds: [...beatState.gatedFactIds],
      exploration: explorationBriefing,
    });

    if (opening) {
      await appendLog({ type: "sceneStart", clientId, sceneId: scene.id });
      notice("Der DM eröffnet die Szene …", clientId);
    } else if (speech !== null) {
      await appendLog({
        type: "speech",
        clientId,
        text: speech.text,
        targetNpcIds: speech.targets.map((npc) => npc.id),
      });
      postDeliveries([buildSpeechDelivery(pc.sheet, pc.foundryActorId, speech.text)]);
      notice("Der DM überlegt …", clientId);
    } else {
      await appendLog({ type: "playerAction", clientId, text: actionText ?? "" });
      notice("Der DM überlegt …", clientId);
    }

    const messages: LlmMessage[] = [{ role: "user", content: briefing }];
    const generation = await generateTurn(
      adapter,
      { system: buildSystemPrompt({ language }), messages, temperature: 0.7 },
      { logger },
    );

    if (generation.fallback) {
      logger.warn(`Turn fell back after ${generation.attempts} attempts`);
    }
    for (const error of generation.errors) {
      logger.warn(`Invalid model answer: ${error}`);
    }

    const protectedFacts = beatState.protectedFacts;
    const rawAccepted = acceptTurn(generation.turn, scene, npcs, pcId, actionText ?? speech?.text ?? null);
    const accepted = redactProtectedTurnText(rawAccepted, protectedFacts);
    if (
      containsProtectedText(rawAccepted.narration, protectedFacts) ||
      rawAccepted.dialogue.some((line) => containsProtectedText(line.text, protectedFacts))
    ) {
      logger.warn("Redacted a premature protected-fact reveal from a turn.");
    }
    for (const warning of accepted.warnings) {
      logger.warn(warning);
    }
    if (explorationIntent !== null) {
      // Exploration checks are server-owned: authored skill/DC/reason, default roll mode.
      accepted.check = {
        kind: "skill",
        skill: explorationIntent.skill,
        ability: null,
        dc: explorationIntent.dc,
        reason: explorationIntent.reason,
        label: SKILL_LABELS_DE[explorationIntent.skill],
        mode: "normal",
      };
      accepted.influence = null;
    }
    if (accepted.influence !== null && accepted.influence.feasibility !== "hesitant") {
      const verb = accepted.influence.feasibility === "willing" ? "geht darauf ein" : "weist das zurück";
      notice(`${accepted.influence.npc.name} ${verb} (ohne Check).`, clientId);
    }
    const publicText = [accepted.narration, ...accepted.dialogue.map((line) => line.text)].join(" ");
    // Only facts that are already public or were actually narrated in this turn
    // may become NPC knowledge or complete a quest. Hidden world facts stay DM-side.
    let publicFactIds = new Set<string>([
      ...beatState.progress.establishedFactIds,
      ...publicFactIdsFromText(adventure.facts, publicText),
    ]);
    const stateResult = applyTurnState(generation.turn.state, {
      npcs,
      facts,
      pcId,
      scene,
      profiles: journalProfiles,
      quests: journalQuests,
      publicText,
      publicFactIds,
      protectedFactTexts: protectedFacts.map((fact) => fact.text),
      turnId,
      now: () => new Date(),
    });
    for (const warning of stateResult.warnings) {
      logger.warn(warning);
    }
    if (stateResult.changedNpcIds.length > 0) {
      const changed = new Set(stateResult.changedNpcIds);
      const updatedNpcs = npcs.filter((npc) => changed.has(npc.id));
      await persistNpcs(updatedNpcs);
      // Keep in-memory adventure aligned so the next turn sees the new state.
      const updatedById = new Map(updatedNpcs.map((npc) => [npc.id, npc]));
      loaded.adventure = {
        ...loaded.adventure,
        npcs: loaded.adventure.npcs.map((npc) => updatedById.get(npc.id) ?? npc),
      };
      await appendLog({
        type: "stateApplied",
        clientId,
        sceneId: scene.id,
        affinity: stateResult.applied.affinity,
        knowledge: stateResult.applied.knowledge,
        relationships: stateResult.applied.relationships,
        npcIds: stateResult.changedNpcIds,
      });
    }

    const touchedProfileIds = touchEncounters(
      npcs,
      journalProfiles,
      scene,
      turnId,
      () => new Date(),
    );
    const journal = stateResult.journal;
    await persistJournal(
      journalProfiles,
      [...new Set([...touchedProfileIds, ...journal.changedProfileIds])],
      journalQuests,
      journal.changedQuestIds,
    );
    if (journal.changes.length > 0) {
      await appendLog({
        type: "journalApplied",
        clientId,
        sceneId: scene.id,
        turnId,
        changes: journal.changes,
      });
    }
    postDeliveries(buildTurnDeliveries(accepted));

    const historyKind: TurnHistoryEntry["kind"] = opening
      ? "opening"
      : speech !== null
        ? "speech"
        : "action";
    const historyEntry: TurnHistoryEntry = {
      kind: historyKind,
      action: speech?.text ?? actionText ?? "(opening)",
      ...(speech === null ? {} : { targets: speech.targets.map((npc) => npc.name) }),
      narration: accepted.narration,
      dialogue: accepted.dialogue.map((line) => ({ name: line.npc.name, text: line.text })),
      outcome: null,
    };
    history = [...history, historyEntry].slice(-HISTORY_WINDOW);
    await persistHistory();

    // Beat progress: deterministic trigger evaluation + stall counter. Hidden
    // NPC knowledge never reaches this step; only public signals do.
    try {
      const campaignNow = (await options.getCampaign?.()) ?? null;
      if (campaignNow) {
        const existing = campaignNow.beatProgress.find((entry) => entry.sceneId === scene.id);
        const established = new Set(existing?.establishedFactIds ?? beatState.progress.establishedFactIds);
        for (const factId of publicFactIds) established.add(factId);
        const proposedBeatIds = generation.turn.state?.beats?.map((beat) => beat.id) ?? [];
        const after = evaluateSceneBeats(scene, npcs, campaignNow, {
          playerAction: speech?.text ?? actionText ?? null,
          publicText,
          proposedBeatIds,
          establishedFactIds: established,
        });
        const beforeIds = new Set(beatState.progress.reachedBeatIds);
        const hadNewRequiredProgress = after.statuses.some((b) => b.required && b.reached && !beforeIds.has(b.id));
        const nextProgress = advanceBeatProgressAfterTurn(after.progress, hadNewRequiredProgress);
        await options.saveCampaign?.(mergeBeatProgress(campaignNow, nextProgress));
        publicFactIds = new Set(nextProgress.establishedFactIds);
      }
    } catch (error) {
      logger.warn("Could not persist beat progress", error);
    }

    const completedQuestIds = completeQuestsFromKnownFacts(journalQuests, npcs, publicFactIds);
    if (completedQuestIds.length > 0) {
      await persistJournal(journalProfiles, [], journalQuests, completedQuestIds);
      await appendLog({
        type: "questsCompleted",
        clientId,
        sceneId: scene.id,
        questIds: completedQuestIds,
      });
    }

    await sendKnownNpcs();

    if (accepted.check !== null) {
      offerCheck(clientId, accepted.check, historyEntry, scene.id, explorationIntent ?? undefined);
    } else if (generation.turn.scene?.ended === true) {
      await advanceScene(clientId, loaded, scene.id);
    }

    await appendLog({
      type: "turn",
      clientId,
      sceneId: scene.id,
      mode: opening ? "opening" : speech !== null ? "speech" : "action",
      action: actionText,
      speech:
        speech === null
          ? null
          : { text: speech.text, targetNpcIds: speech.targets.map((npc) => npc.id) },
      fallback: generation.fallback,
      attempts: generation.attempts,
      narration: accepted.narration,
      dialogue: accepted.dialogue.map((line) => ({ npcId: line.npc.id, text: line.text })),
      check: accepted.check,
      exploration: explorationIntent,
      outcome: null,
      usage: generation.completion.usage,
    });
  };

  /**
   * Out-of-character question: plain text, no turn JSON, no checks, no state,
   * no turn history and no DM-only material in the prompt.
   */
  const answerOoc = async (clientId: string, question: string): Promise<void> => {
    await appendLog({ type: "dmQuestion", clientId, text: question });
    notice("Der DM überlegt …", clientId);

    const pc = options.getPc();
    const current = state;
    let campaignTitle: string | null = null;
    let sceneName: string | null = null;
    let sceneLocation: string | null = null;

    if (current.status === "ready") {
      campaignTitle = current.adventure.meta.title;
      const scene = current.adventure.scenes.find((candidate) => candidate.id === current.sceneId);
      sceneName = scene?.name ?? null;
      sceneLocation = scene?.location ?? null;
    }

    await ensureAdventureRelations();
    const ownerProfiles = personalizedKnownNpcs(noteOwner(clientId));
    const briefing = buildOocBriefing({
      campaignTitle,
      sceneName,
      sceneLocation,
      npcs: selectRelevantOocNpcs(ownerProfiles?.npcs ?? [], question),
      pc: pc?.sheet ?? null,
      fullHistory: history,
      question,
    });

    const completion = await adapter.complete({
      system: buildOocPrompt({ language }),
      messages: [{ role: "user", content: briefing }],
      temperature: 0.5,
    });

    const answer = unwrapOocAnswer(completion.text).trim();
    const text =
      answer.length === 0 ? "Der Spielleiter hat gerade keine Antwort." : answer.slice(0, 8000);
    transport.sendTo(clientId, { type: "dmAnswer", text });
    await appendLog({ type: "dmAnswer", clientId, text, usage: completion.usage });
  };

  const start = (clientId: string, task: () => Promise<void>): void => {
    if (busy.has(clientId)) {
      notice("Der DM denkt noch über die letzte Aktion nach.", clientId);
      return;
    }

    busy.add(clientId);
    const runningTask = task()
      .catch((error) => {
        logger.error("Turn failed", error);
        notice(modelFailureMessage(error), clientId);
        void appendLog({ type: "error", clientId, message: messageOf(error) });
      })
      .finally(() => {
        busy.delete(clientId);
        running.delete(runningTask);
        if (pendingOpenings.delete(clientId)) {
          start(clientId, () => turn(clientId, null, true));
        }
      });

    running.add(runningTask);
  };

  /**
   * Second pass: after the dice are final, ask the model only for the immediate
   * consequence. Failures leave the posted dice result untouched; no invented
   * outcome is ever shown.
   */
  const narrateAftermath = async (
    clientId: string,
    offer: PendingCheckOffer,
    outcome: RollOutcome,
  ): Promise<void> => {
    notice("Der DM überlegt …", clientId);

    const current = state;
    const pc = options.getPc();
    if (current.status !== "ready" || pc === null) {
      logger.warn("Skipping aftermath: adventure or PC is no longer available");
      return;
    }

    const pcId = pcDomainId(pc.foundryActorId);
    const adventure = resolvePcReferences(current.adventure, pcId);
    const scene = adventure.scenes.find((candidate) => candidate.id === offer.sceneId);
    if (scene === undefined) {
      logger.warn(`Skipping aftermath: scene "${offer.sceneId}" is missing`);
      return;
    }

    const npcs = presentNpcs(scene, adventure);
    const campaign = (await options.getCampaign?.()) ?? null;
    const ledger = await loadDiscoveryLedger(pcId);
    const { facts, beatState } = publicFactsForScene(scene, npcs, adventure.facts, campaign);
    const established = establishedFactIds(campaign, ledger);
    let currentLocation = resolveLocation(scene, campaign);
    let arrivedAt: string | null = null;
    let revealedFacts: Fact[] = [];

    if (offer.exploration !== undefined && !outcome.success && offer.exploration.type === "search") {
      const locationId = offer.exploration.locationId;
      const before = ledger?.failedSearches[locationId] ?? 0;
      const next: DiscoveryLedger = {
        schemaVersion: 1,
        pcId,
        discoveredFactIds: [...(ledger?.discoveredFactIds ?? [])],
        failedSearches: { ...(ledger?.failedSearches ?? {}), [locationId]: Math.min(100, before + 1) },
        updatedAt: new Date().toISOString(),
      };
      await saveDiscoveryLedger(next);
      if (ledger !== null) {
        ledger.discoveredFactIds = next.discoveredFactIds;
        ledger.failedSearches = next.failedSearches;
      }
      await appendLog({
        type: "investigationClock",
        clientId,
        requestId: offer.requestId,
        sceneId: scene.id,
        locationId,
        progress: clockProgress(next.failedSearches[locationId] ?? 0),
      });
    }

    if (offer.exploration !== undefined && outcome.success) {
      const explorationOutcome = applyExplorationSuccess(
        offer.exploration,
        locations,
        adventure.facts,
        {
          establishedFactIds: established,
          gatedFactIds: beatState.gatedFactIds,
        },
      );
      const changed = explorationOutcome.changedLocationIds
        .map((id) => locations.find((candidate) => candidate.id === id))
        .filter((location): location is AdventureLocation => location !== undefined);
      await persistLocations(changed);

      if (explorationOutcome.movedTo !== null) {
        arrivedAt =
          locations.find((candidate) => candidate.id === explorationOutcome.movedTo)?.name ??
          explorationOutcome.movedTo;
        currentLocation =
          locations.find((candidate) => candidate.id === explorationOutcome.movedTo) ?? null;
        await persistCurrentLocationId(explorationOutcome.movedTo);
        await appendLog({
          type: "explorationMove",
          clientId,
          requestId: offer.requestId,
          sceneId: scene.id,
          toLocationId: explorationOutcome.movedTo,
        });
      }

      revealedFacts = explorationOutcome.revealedFacts;
      for (const fact of revealedFacts) established.add(fact.id);
      if (revealedFacts.length > 0) {
        const discoveredFactIds = [...new Set([
          ...(ledger?.discoveredFactIds ?? []),
          ...explorationOutcome.discoveredFactIds,
        ])];
        const failedSearches = { ...(ledger?.failedSearches ?? {}) };
        delete failedSearches[offer.exploration.locationId];
        await saveDiscoveryLedger({
          schemaVersion: 1,
          pcId,
          discoveredFactIds,
          failedSearches,
          updatedAt: new Date().toISOString(),
        });
        if (ledger !== null) {
          ledger.discoveredFactIds = discoveredFactIds;
          ledger.failedSearches = failedSearches;
        }
        await appendLog({
          type: "explorationDiscovery",
          clientId,
          requestId: offer.requestId,
          sceneId: scene.id,
          locationId: offer.exploration.locationId,
          factIds: explorationOutcome.discoveredFactIds,
        });
      }
    }

    const failedSearches =
      currentLocation === null ? 0 : (ledger?.failedSearches[currentLocation.id] ?? 0);
    const explorationBriefing = buildExplorationBriefing(
      adventure,
      currentLocation,
      established,
      beatState.gatedFactIds,
      { arrivedAt, revealedFacts: revealedFacts.map((fact) => fact.text), failedSearches },
    );
    const stallNpc = beatState.stall?.npcId ? npcs.find((npc) => npc.id === beatState.stall?.npcId)?.name ?? beatState.stall.npcId : null;

    const briefing = buildAftermathBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts,
      pcId,
      pc: pc.sheet,
      setup: offer.historyEntry,
      check: {
        label: outcome.label,
        reason: offer.check.reason,
        dc: outcome.dc,
        success: outcome.success,
        mode: outcome.mode,
        dice: outcome.dice,
        total: outcome.total,
        modifier: outcome.modifier,
      },
      profiles: journalProfiles,
      quests: journalQuests,
      beats: beatState.statuses,
      activeBeat: beatState.activeBeat,
      stall: beatState.stall ? { ...beatState.stall, npcName: stallNpc } : null,
      gatedFactIds: [...beatState.gatedFactIds],
      exploration: explorationBriefing,
    });

    let generation;
    try {
      generation = await generateAftermath(
        adapter,
        {
          system: buildAftermathSystemPrompt({ language }),
          messages: [{ role: "user", content: briefing }],
          temperature: 0.7,
        },
        { logger },
      );
    } catch (error) {
      logger.warn("Aftermath model call failed", error);
      notice(
        "Das Würfelergebnis steht. Der DM konnte die unmittelbare Konsequenz nicht erzählen.",
        clientId,
      );
      await appendLog({
        type: "aftermathFailed",
        clientId,
        requestId: offer.requestId,
        sceneId: offer.sceneId,
        message: messageOf(error),
      });
      return;
    }

    if (generation.fallback) {
      notice("Das Würfelergebnis steht. Der DM konnte keine Konsequenz formulieren.", clientId);
      await appendLog({
        type: "aftermathFailed",
        clientId,
        requestId: offer.requestId,
        sceneId: offer.sceneId,
        errors: generation.errors,
      });
      return;
    }

    const accepted = redactProtectedTurnText(
      acceptTurn(generation.aftermath, scene, npcs, pcId),
      beatState.protectedFacts,
    );
    postDeliveries(buildTurnDeliveries(accepted));

    const aftermathEntry: TurnHistoryEntry = {
      kind: "aftermath",
      action: "(aftermath)",
      narration: accepted.narration,
      dialogue: accepted.dialogue.map((line) => ({ name: line.npc.name, text: line.text })),
      outcome: null,
    };
    history = [...history, aftermathEntry].slice(-HISTORY_WINDOW);
    await persistHistory();

    const publicText = [accepted.narration, ...accepted.dialogue.map((line) => line.text)].join(" ");
    const publicFactIds = new Set<string>([
      ...beatState.progress.establishedFactIds,
      ...publicFactIdsFromText(adventure.facts, publicText),
      ...revealedFacts.map((fact) => fact.id),
    ]);
    try {
      const campaignNow = (await options.getCampaign?.()) ?? null;
      if (campaignNow) {
        const existing = campaignNow.beatProgress.find((entry) => entry.sceneId === scene.id);
        const nextEstablished = new Set(
          existing?.establishedFactIds ?? beatState.progress.establishedFactIds,
        );
        for (const id of publicFactIds) nextEstablished.add(id);
        const after = evaluateSceneBeats(scene, npcs, campaignNow, {
          playerAction: offer.exploration !== undefined ? offer.historyEntry.action : null,
          publicText,
          establishedFactIds: nextEstablished,
        });
        const beforeIds = new Set(beatState.progress.reachedBeatIds);
        const hadNewRequiredProgress = after.statuses.some(
          (beat) => beat.required && beat.reached && !beforeIds.has(beat.id),
        );
        const nextProgress = advanceBeatProgressAfterTurn(after.progress, hadNewRequiredProgress);
        await options.saveCampaign?.(mergeBeatProgress(campaignNow, nextProgress));
        publicFactIds.clear();
        for (const id of nextProgress.establishedFactIds) publicFactIds.add(id);
      }
    } catch (error) {
      logger.warn("Could not persist aftermath beat progress", error);
    }

    const completedQuestIds = completeQuestsFromKnownFacts(journalQuests, npcs, publicFactIds);
    if (completedQuestIds.length > 0) {
      await persistJournal(journalProfiles, [], journalQuests, completedQuestIds);
      await appendLog({
        type: "questsCompleted",
        clientId,
        sceneId: scene.id,
        questIds: completedQuestIds,
      });
    }

    await sendKnownNpcs();
    if (offer.exploration !== undefined) {
      await sendSceneState(clientId);
    }

    await appendLog({
      type: "aftermath",
      clientId,
      requestId: offer.requestId,
      sceneId: offer.sceneId,
      narration: accepted.narration,
      dialogue: accepted.dialogue.map((line) => ({ npcId: line.npc.id, text: line.text })),
      usage: generation.completion.usage,
    });
  };

  const resolveOffer = async (
    clientId: string,
    offer: PendingCheckOffer,
    mode: RollMode,
  ): Promise<void> => {
    notice(`Würfle ${offer.check.label} (${rollModeLabel(mode)}) …`, clientId);

    let outcome: RollOutcome;
    try {
      outcome = await options.requestRoll(clientId, {
        kind: offer.check.kind,
        skill: offer.check.skill,
        ability: offer.check.ability,
        dc: offer.check.dc,
        reason: offer.check.reason,
        mode,
      });

      offer.historyEntry.outcome = formatCheckOutcome(outcome);
      postDeliveries([buildCheckDelivery(outcome, offer.check.reason)]);
      await appendLog({
        type: "checkOutcome",
        clientId,
        requestId: offer.requestId,
        sceneId: offer.sceneId,
        check: offer.check,
        mode,
        total: outcome.total,
        dice: outcome.dice,
        success: outcome.success,
        outcome: formatCheckOutcome(outcome),
      });
    } catch (error) {
      logger.warn(`Roll for "${offer.check.label}" failed`, error);
      notice(rollFailureMessage(error), clientId);
      await appendLog({
        type: "checkFailed",
        clientId,
        requestId: offer.requestId,
        mode,
        message: messageOf(error),
      });
      return;
    }

    await narrateAftermath(clientId, offer, outcome);
  };

  const handleCheckDecision = (clientId: string, message: CheckDecisionMessage): void => {
    const offer = offers.get(message.requestId);
    if (offer === undefined) {
      notice("Dieses Check-Angebot ist nicht mehr gültig.", clientId);
      return;
    }
    if (offer.clientId !== clientId) {
      logger.warn(`Ignoring check decision for ${message.requestId} from the wrong client`);
      return;
    }
    if (busy.has(clientId)) {
      notice("Der DM denkt noch über die letzte Aktion nach.", clientId);
      return;
    }

    removeOffer(message.requestId);

    if (message.choice === "cancel") {
      notice("Check abgebrochen.", clientId);
      void appendLog({
        type: "checkCancelled",
        clientId,
        requestId: offer.requestId,
        check: offer.check,
      });
      return;
    }

    start(clientId, () => resolveOffer(clientId, offer, offer.check.mode));
  };

  /** Resolve one structured PC action plus any immediate enemy replies (§16 Stufe 3). */
  const handleCombatAction = async (
    clientId: string,
    message: CombatActionMessage,
  ): Promise<void> => {
    if (state.status !== "ready" || encounter === null || encounter.status !== "active") {
      notice("Aktuell findet kein Kampf statt.", clientId);
      return;
    }
    if (message.encounterId !== encounter.id) {
      notice("Dieses Kampf-Angebot ist nicht mehr aktuell.", clientId);
      return;
    }
    const pc = options.getPc();
    if (pc === null) {
      notice("Kein Charakter importiert.", clientId);
      return;
    }
    const pcId = pcCombatantId(pc.foundryActorId);
    const active = activeCombatant(encounter);
    if (active === null || active.id !== pcId || active.side !== "pc") {
      notice("Du bist nicht am Zug.", clientId);
      return;
    }

    let current = encounter;
    const decisions: CombatDecisionPayload[] = [];
    const playerResult = resolveCombatAction(current, {
      action: message.action,
      attackId: message.attackId,
      targetId: message.targetId,
    });
    current = playerResult.encounter;
    decisions.push(playerResult.decision);

    // The server also resolves enemy turns deterministically so the PC is next.
    const after = advanceEnemyTurns(current);
    current = after.encounter;
    decisions.push(...after.decisions);

    if (current.status !== "active") {
      await clearEncounter(current.status);
    } else {
      encounter = current;
      try {
        await options.saveEncounter?.(encounter);
      } catch (error) {
        logger.warn("Could not persist combat encounter", error);
      }
      transport.broadcast({ type: "combatState", encounter });
    }

    for (const decision of decisions) {
      transport.broadcast({ type: "combatDecision", encounterId: message.encounterId, ...decision });
    }
    if (encounter === null) {
      const label =
        current.status === "victory" ? "Sieg" : current.status === "defeat" ? "Niederlage" : "Flucht";
      notice(`Kampf beendet: ${label}.`, clientId);
    }
    await appendLog({
      type: "combatAction",
      clientId,
      encounterId: message.encounterId,
      action: message.action,
      outcome: current.status,
      decisions: decisions.map((decision) => decision.text),
    });
  };

  return {
    load,

    get loaded() {
      return state.status === "ready";
    },

    startScene(clientId) {
      cancelOffers(clientId, "Szene wird neu eröffnet – Check-Angebot verworfen.");
      start(clientId, () => turn(clientId, null, true));
    },

    sendSceneState,

    handleAction(clientId, text) {
      const input = text.trim();
      if (input.length === 0) {
        return;
      }

      const parsed = parseComposerInput(input);
      if (parsed.kind === "invalid") {
        notice(parsed.message, clientId);
        return;
      }

      if (parsed.kind === "dm") {
        start(clientId, () => answerOoc(clientId, parsed.text));
        return;
      }

      if (encounter !== null && encounter.status === "active") {
        notice("Kampf aktiv: wähle eine Aktion im Kampf-Panel (oder @DM für OOC).", clientId);
        return;
      }

      cancelOffers(clientId, "Neue Eingabe – offenes Check-Angebot verworfen.");

      if (parsed.kind === "speech") {
        start(clientId, () =>
          turn(
            clientId,
            { kind: "speech", text: parsed.text, targetLabels: parsed.targets },
            false,
          ),
        );
        return;
      }
      start(clientId, () => turn(clientId, { kind: "action", text: parsed.text }, false));
    },

    handleCheckDecision,

    handleCombatAction,

    cancelOffersForClient(clientId) {
      return cancelOffers(clientId, null);
    },

    updateNpcNote,

    updateNpcJournal,

    async idle() {
      // Tasks queued from a `.finally` (e.g. the opening of the next scene)
      // are created after the snapshot of `running` resolves; drain them too.
      while (running.size > 0) {
        await Promise.allSettled([...running]);
      }
    },
  };
}

function presentNpcs(scene: Scene, adventure: ParsedAdventure): Npc[] {
  return scene.presentNpcIds
    .map((id) => adventure.npcs.find((npc) => npc.id === id))
    .filter((npc): npc is Npc => npc !== undefined);
}

/** Stable campaign id for the imported character, used in relationship edges. */
export function pcDomainId(foundryActorId: string): string {
  const safe = foundryActorId.replace(/[^A-Za-z0-9._-]/g, "-");
  return `pc-${safe}`.slice(0, 128);
}

function rollModeLabel(mode: RollMode): string {
  if (mode === "advantage") {
    return "Vorteil";
  }
  if (mode === "disadvantage") {
    return "Nachteil";
  }
  return "normal";
}

function rollFailureMessage(error: unknown): string {
  if (error instanceof RollError) {
    if (error.kind === "timeout") {
      return "Der Wurf kam nicht rechtzeitig zurück. Bitte erneut versuchen.";
    }
    if (error.kind === "disconnected") {
      return "Foundry hat die Verbindung getrennt, der Wurf wurde abgebrochen.";
    }
    return `Wurf fehlgeschlagen: ${error.message}`;
  }
  return `Wurf fehlgeschlagen: ${messageOf(error)}`;
}

function modelFailureMessage(error: unknown): string {
  if (error instanceof LlmError) {
    switch (error.kind) {
      case "rate_limit":
        return "Das Modell ist gerade ausgelastet. Bitte kurz warten und erneut versuchen.";
      case "auth":
        return "Das Modell verweigert die Anmeldung. Prüfe die OpenCode-Konfiguration.";
      case "model_not_found":
        return `Das Modell ist nicht verfügbar: ${error.message}`;
      case "cancelled":
        return "Die Anfrage an das Modell wurde abgebrochen.";
      default:
        return `Der DM konnte nicht antworten: ${error.message}`;
    }
  }
  return `Der DM konnte nicht antworten: ${messageOf(error)}`;
}

function unwrapOocAnswer(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }

  const looksLikeJson = trimmed.startsWith("{") || trimmed.startsWith("```");
  if (!looksLikeJson) {
    return trimmed;
  }

  const json = extractJsonObject(trimmed);
  if (json === null) {
    return trimmed;
  }

  try {
    const value = JSON.parse(json) as unknown;
    const answer = extractAnswerText(value);
    return answer ?? trimmed;
  } catch {
    return trimmed;
  }
}

function extractAnswerText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  for (const key of ["answer", "text", "response", "message", "content"]) {
    const candidate = record[key];
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }

  return null;
}

function overlayPersistedState(
  adventure: ParsedAdventure,
  storedNpcs: Npc[],
  storedFacts: Fact[],
): ParsedAdventure {
  if (storedNpcs.length === 0 && storedFacts.length === 0) {
    return adventure;
  }

  const npcById = new Map(adventure.npcs.map((npc) => [npc.id, npc]));
  for (const stored of storedNpcs) {
    if (npcById.has(stored.id)) {
      // Persisted state wins over adventure defaults (M7).
      npcById.set(stored.id, stored);
    }
  }

  const factById = new Map(adventure.facts.map((fact) => [fact.id, fact]));
  for (const stored of storedFacts) {
    if (factById.has(stored.id)) {
      factById.set(stored.id, stored);
    }
  }

  return {
    ...adventure,
    npcs: adventure.npcs.map((npc) => npcById.get(npc.id) ?? npc),
    facts: adventure.facts.map((fact) => factById.get(fact.id) ?? fact),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Re-exported so tests and the server wiring can build the same summary.
export type { TurnGeneration, AcceptedTurn };
