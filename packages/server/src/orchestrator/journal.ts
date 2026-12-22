import {
  NpcProfileSchema,
  QuestSchema,
  type AdventurePublicRelationInput,
  type JournalSource,
  type KnownNpc,
  type KnownNpcsMessage,
  type KnownQuestLink,
  type Npc,
  type NpcProfile,
  type Quest,
  type Scene,
  type TurnStateInput,
  type UpdateNpcJournalMessage,
} from "@virtual-dm/shared";

import { containsProtectedTexts } from "./beats";

/**
 * Server-owned, PC-visible journal (M9).
 *
 * The model may *propose* profile and quest fields, but only text that actually
 * appeared in the public turn narration/dialogue is accepted. NPC secrets, DM
 * goals and hidden knowledge states therefore cannot leak into the panel.
 */

export interface JournalContext {
  npcs: Npc[];
  profiles: NpcProfile[];
  quests: Quest[];
  scene: Scene;
  /** Narration plus spoken lines of the accepted turn. */
  publicText: string;
  /** Texts whose facts are gated by an unreached beat; never journal these. */
  protectedFactTexts?: string[];
  turnId: string;
  now: () => Date;
}

export interface JournalChange {
  kind: "profile" | "quest";
  id: string;
  fields: string[];
}

export interface JournalResult {
  changedProfileIds: string[];
  changedQuestIds: string[];
  changes: JournalChange[];
  warnings: string[];
}

const emptyResult = (): JournalResult => ({
  changedProfileIds: [],
  changedQuestIds: [],
  changes: [],
  warnings: [],
});

/** Apply validated journal proposals in place, like the NPC state changes. */
export function applyJournal(
  proposed: TurnStateInput | null | undefined,
  context: JournalContext,
): JournalResult {
  const result = emptyResult();
  if (proposed == null) {
    return result;
  }
  const protectedTexts = context.protectedFactTexts ?? [];

  const presentIds = new Set(
    context.scene.presentNpcIds.filter((id) => context.npcs.some((npc) => npc.id === id)),
  );

  // Quests first: a profile may link a quest created in this very turn.
  applyQuestProposals(proposed.quests ?? [], context, presentIds, protectedTexts, result);
  applyProfileProposals(proposed.profiles ?? [], context, presentIds, protectedTexts, result);
  return result;
}

/**
 * Record that present NPCs were met in this scene. This is server-owned: the
 * model cannot decide when the PC first saw an NPC.
 */
export function touchEncounters(
  present: Npc[],
  profiles: NpcProfile[],
  scene: Scene,
  turnId: string,
  now: () => Date,
): string[] {
  const changed: string[] = [];
  const at = now().toISOString();
  const encounter = { sceneId: scene.id, at, turnId };

  for (const npc of present) {
    let profile = profiles.find((candidate) => candidate.npcId === npc.id);
    if (profile === undefined) {
      profile = NpcProfileSchema.parse({ npcId: npc.id });
      profiles.push(profile);
    }
    if (profile.firstSeen === null) {
      profile.firstSeen = { ...encounter };
    }
    profile.lastSeen = { ...encounter };
    changed.push(npc.id);
  }

  return changed;
}

/** Mark quests completed when their target fact is publicly established. */
export function completeQuestsFromKnownFacts(
  quests: Quest[],
  _npcs: Npc[],
  publicFactIds: ReadonlySet<string> = new Set(),
): string[] {
  const knownFactIds = new Set(publicFactIds);
  const changed: string[] = [];
  for (const quest of quests) {
    if (quest.status === "completed" || quest.status === "failed") continue;
    if (quest.targetFactId && knownFactIds.has(quest.targetFactId)) {
      quest.status = "completed";
      changed.push(quest.id);
    }
  }
  return changed;
}

function displayNameForProfile(profile: NpcProfile, npc: Npc | undefined): string {
  const name = (npc?.name ?? profile.name ?? profile.npcId).trim();
  return name.length > 0 ? name.slice(0, 200) : profile.npcId;
}

/**
 * Seed explicitly public starting relations from adventure.md into profiles.
 * Idempotent: deduplicates on target + normalized label. Never derives public
 * relations from hidden DM `Npc.relationships` or secrets.
 */
export function seedAdventureRelations(
  relations: readonly AdventurePublicRelationInput[],
  npcs: readonly Npc[],
  profiles: NpcProfile[],
  pc: { id: string; name: string } | null,
  now: () => Date,
): string[] {
  const npcById = new Map(npcs.map((npc) => [npc.id, npc]));
  const at = now().toISOString();
  const changed = new Set<string>();

  const ensureProfile = (npcId: string): NpcProfile => {
    let profile = profiles.find((candidate) => candidate.npcId === npcId);
    if (profile === undefined) {
      profile = NpcProfileSchema.parse({ npcId, name: npcById.get(npcId)?.name ?? "" });
      profiles.push(profile);
    } else if (!profile.name && npcById.get(npcId)?.name) {
      profile.name = npcById.get(npcId)!.name;
    }
    return profile;
  };

  for (const relation of relations) {
    if (relation.public === false || !npcById.has(relation.from)) continue;
    if (relation.to !== "pc" && !npcById.has(relation.to)) continue;
    const targetId = relation.to === "pc" ? pc?.id ?? null : relation.to;
    if (targetId === null) continue;

    const sourceProfile = ensureProfile(relation.from);
    if (relation.to !== "pc") {
      ensureProfile(relation.to);
    }
    const exists = sourceProfile.relations.some(
      (entry) => entry.targetNpcId === targetId && normalize(entry.label) === normalize(relation.label),
    );
    if (exists) continue;
    if (sourceProfile.relations.length >= 50) continue;
    sourceProfile.relations.push({
      targetNpcId: targetId,
      label: relation.label,
      attitude: relation.attitude ?? "unknown",
      sceneId: null,
      at,
      turnId: null,
      source: "adventure",
    });
    changed.add(sourceProfile.npcId);
    if (relation.to !== "pc") changed.add(relation.to);
  }
  return [...changed];
}

/**
 * Apply a player's explicit journal edit. Only `player`-source entries are
 * replaced; adventure/system/DM provenance stays intact. All ids, lengths and
 * targets are validated so edits cannot unlock secrets or invent NPCs/quests.
 */
export function applyPlayerJournalEdit(
  edit: UpdateNpcJournalMessage,
  context: {
    npcs: readonly Npc[];
    profiles: NpcProfile[];
    quests: readonly Quest[];
    pcId: string | null;
  },
): string[] {
  const profile = context.profiles.find((candidate) => candidate.npcId === edit.npcId);
  if (profile === undefined) return [];
  const npcIds = new Set(context.npcs.map((npc) => npc.id));
  if (context.pcId !== null) npcIds.add(context.pcId);
  const questIds = new Set(context.quests.map((quest) => quest.id));
  const at = new Date().toISOString();

  const keep = <T extends { source: JournalSource }>(entries: T[]): T[] =>
    entries.filter((entry) => entry.source !== "player");

  if (edit.relations !== undefined) {
    const existing = keep(profile.relations);
    const seen = new Set(existing.map((entry) => `${entry.targetNpcId}|${normalize(entry.label)}`));
    for (const rel of edit.relations) {
      const label = rel.label.trim().slice(0, 200);
      if (label.length === 0 || !npcIds.has(rel.targetNpcId)) continue;
      const key = `${rel.targetNpcId}|${normalize(label)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      existing.push({
        targetNpcId: rel.targetNpcId,
        label,
        attitude: rel.attitude,
        sceneId: null,
        at,
        turnId: null,
        source: "player",
      });
    }
    profile.relations = existing.slice(0, 50);
  }

  if (edit.knowledge !== undefined) {
    const existing = keep(profile.knowledge);
    const seen = new Set(existing.map((entry) => normalize(entry.text)));
    for (const raw of edit.knowledge) {
      const text = raw.trim().slice(0, 1000);
      if (text.length === 0) continue;
      const key = normalize(text);
      if (seen.has(key)) continue;
      seen.add(key);
      existing.push({ text, sceneId: null, at, turnId: null, source: "player" });
    }
    profile.knowledge = existing.slice(0, 50);
  }

  if (edit.questIds !== undefined) {
    const preserved = new Set(
      profile.questIds.filter((id) => (profile.questSources[id] ?? "dm") !== "player"),
    );
    const questSources = Object.fromEntries(
      Object.entries(profile.questSources).filter(([, source]) => source !== "player"),
    );
    for (const id of edit.questIds) {
      if (!questIds.has(id)) continue;
      preserved.add(id);
      if (questSources[id] === undefined) {
        questSources[id] = "player";
      }
    }
    profile.questIds = [...preserved].slice(0, 50);
    profile.questSources = questSources;
  }

  return [profile.npcId];
}

/** Build the panel message from public profiles only. */
export function buildKnownNpcs(
  npcs: Npc[],
  profiles: NpcProfile[],
  quests: Quest[],
  scenes: Scene[],
  playerNotes: ReadonlyMap<string, string> = new Map(),
  pc: { id: string; name: string } | null = null,
): KnownNpcsMessage {
  const npcById = new Map(npcs.map((npc) => [npc.id, npc]));
  const questById = new Map(quests.map((quest) => [quest.id, quest]));
  const sceneNames = new Map(scenes.map((scene) => [scene.id, scene.name.slice(0, 200)]));
  const questCatalog: KnownQuestLink[] = quests.slice(0, 100).map((quest) => ({
    id: quest.id,
    title: quest.title,
    status: quest.status,
    source: "dm",
  }));

  const known: KnownNpc[] = [];
  for (const profile of profiles) {
    const npc = npcById.get(profile.npcId);
    const isStub = profile.firstSeen === null;
    const relations = profile.relations.slice(0, 50).map((relation) => {
      const targetNpc = npcById.get(relation.targetNpcId);
      const targetProfile = profiles.find((candidate) => candidate.npcId === relation.targetNpcId);
      const pcMatch = pc?.id === relation.targetNpcId ? { name: pc.name } : undefined;
      return {
        targetNpcId: relation.targetNpcId,
        targetName: pcMatch?.name ?? displayNameForProfile(targetProfile ?? NpcProfileSchema.parse({ npcId: relation.targetNpcId, name: relation.targetNpcId }), targetNpc),
        label: relation.label,
        attitude: relation.attitude,
        source: relation.source,
      };
    });
    known.push({
      id: profile.npcId,
      name: displayNameForProfile(profile, npc),
      img: npc?.img ?? null,
      occupation: (npc?.ogas.occupation ?? profile.occupation ?? "").slice(0, 200),
      appearance: profile.appearance,
      aliases: profile.aliases.slice(0, 20),
      firstSeenAt: profile.firstSeen?.at ?? null,
      firstSeenScene:
        profile.firstSeen?.sceneId === null || profile.firstSeen === null
          ? null
          : (sceneNames.get(profile.firstSeen.sceneId) ?? profile.firstSeen.sceneId),
      lastSeenAt: profile.lastSeen?.at ?? null,
      lastSeenScene:
        profile.lastSeen?.sceneId === null || profile.lastSeen === null
          ? null
          : (sceneNames.get(profile.lastSeen.sceneId) ?? profile.lastSeen.sceneId),
      knowledge: profile.knowledge.slice(0, 50).map((entry) => ({
        text: entry.text,
        sceneId: entry.sceneId,
        at: entry.at,
        turnId: entry.turnId,
        source: entry.source,
      })),
      quests: profile.questIds
        .map((id) => questById.get(id))
        .filter((quest): quest is Quest => quest !== undefined)
        .slice(0, 50)
        .map((quest) => ({
          id: quest.id,
          title: quest.title,
          status: quest.status,
          source: profile.questSources[quest.id] ?? "dm",
        })),
      relations,
      playerNote: playerNotes.get(profile.npcId) ?? "",
      isStub,
    });
    if (known.length === 100) break;
  }

  // Keep stable-ish order: met NPCs first (most recent lastSeen), stubs after.
  known.sort((a, b) => {
    if (a.isStub !== b.isStub) return a.isStub ? 1 : -1;
    return (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
  });

  return { type: "knownNpcs", npcs: known, questCatalog };
}

function applyQuestProposals(
  proposals: NonNullable<TurnStateInput["quests"]>,
  context: JournalContext,
  presentIds: Set<string>,
  protectedTexts: string[],
  result: JournalResult,
): void {
  for (const proposal of proposals) {
    const title = publicTextValue(proposal.title, context.publicText, protectedTexts, 200, result.warnings, "quest title");
    if (title === null) {
      continue;
    }

    const npcIds = unique(
      (proposal.npcIds ?? []).filter((id) => presentIds.has(id)),
      50,
    );
    const sceneId = proposal.sceneId === context.scene.id ? context.scene.id : null;
    const existing = context.quests.find((quest) => quest.id === proposal.id);
    const status = proposal.status ?? existing?.status ?? "open";
    const targetFactId =
      proposal.targetFactId !== undefined ? proposal.targetFactId : (existing?.targetFactId ?? null);

    if (existing === undefined) {
      const summary =
        proposal.summary === undefined
          ? ""
          : (publicTextValue(proposal.summary, context.publicText, protectedTexts, 2000, result.warnings, "quest summary") ??
            "");
      const quest = QuestSchema.parse({
        id: proposal.id,
        title,
        status,
        summary,
        npcIds,
        sceneId,
        targetFactId,
      });
      context.quests.push(quest);
      result.changedQuestIds.push(quest.id);
      result.changes.push({ kind: "quest", id: quest.id, fields: ["created"] });
      continue;
    }

    const fields: string[] = [];
    if (existing.title !== title) {
      existing.title = title;
      fields.push("title");
    }
    if (existing.status !== status) {
      existing.status = status;
      fields.push("status");
    }
    if (proposal.summary !== undefined) {
      const summary = publicTextValue(
        proposal.summary,
        context.publicText, protectedTexts,
        2000,
        result.warnings,
        "quest summary",
      );
      if (summary !== null && existing.summary !== summary) {
        existing.summary = summary;
        fields.push("summary");
      }
    }
    if (sceneId !== null && existing.sceneId !== sceneId) {
      existing.sceneId = sceneId;
      fields.push("sceneId");
    }
    if (proposal.targetFactId !== undefined && existing.targetFactId !== targetFactId) {
      existing.targetFactId = targetFactId;
      fields.push("targetFactId");
    }
    const mergedNpcIds = unique([...existing.npcIds, ...npcIds], 50);
    if (!sameValues(existing.npcIds, mergedNpcIds)) {
      existing.npcIds = mergedNpcIds;
      fields.push("npcIds");
    }
    if (fields.length > 0) {
      result.changedQuestIds.push(existing.id);
      result.changes.push({ kind: "quest", id: existing.id, fields });
    }
  }
}

function ensureProfile(context: JournalContext, npcId: string, defaults?: { name?: string }): NpcProfile {
  let profile = context.profiles.find((candidate) => candidate.npcId === npcId);
  if (profile === undefined) {
    profile = NpcProfileSchema.parse({ npcId, name: defaults?.name ?? "" });
    context.profiles.push(profile);
  } else if (defaults?.name && !profile.name) {
    profile.name = defaults.name.slice(0, 200);
  }
  return profile;
}

function applyProfileProposals(
  proposals: NonNullable<TurnStateInput["profiles"]>,
  context: JournalContext,
  presentIds: Set<string>,
  protectedTexts: string[],
  result: JournalResult,
): void {
  const questIds = new Set(context.quests.map((quest) => quest.id));
  const knownNpcIds = new Set(context.npcs.map((npc) => npc.id));

  for (const proposal of proposals) {
    if (!presentIds.has(proposal.npcId)) {
      result.warnings.push(`Dropped profile for unknown/absent NPC "${proposal.npcId}".`);
      continue;
    }
    const npc = context.npcs.find((candidate) => candidate.id === proposal.npcId);
    if (npc === undefined) {
      result.warnings.push(`Dropped profile for unknown NPC "${proposal.npcId}".`);
      continue;
    }

    const profile = ensureProfile(context, proposal.npcId, { name: npc.name });
    if (!profile.name) profile.name = npc.name;

    const fields: string[] = [];
    const at = context.now().toISOString();

    if (proposal.name !== undefined) {
      const name = publicTextValue(proposal.name, context.publicText, protectedTexts, 200, result.warnings, npc.name + " name");
      if (name !== null && name !== profile.name) { profile.name = name; fields.push("name"); }
    }
    if (proposal.occupation !== undefined) {
      const occupation = publicTextValue(proposal.occupation, context.publicText, protectedTexts, 200, result.warnings, npc.name + " occupation");
      if (occupation !== null && occupation !== profile.occupation) { profile.occupation = occupation; fields.push("occupation"); }
    }
    if (proposal.appearance !== undefined) {
      const appearance = publicTextValue(proposal.appearance, context.publicText, protectedTexts, 2000, result.warnings, npc.name + " appearance");
      if (appearance !== null && !profile.appearance) {
        profile.appearance = appearance;
        fields.push("appearance");
      } else if (appearance !== null && profile.appearance && appearance !== profile.appearance) {
        result.warnings.push(`Dropped ${npc.name} appearance: profile already has a description.`);
      }
    }
    if (proposal.aliases !== undefined) {
      const aliases = unique([
        ...profile.aliases,
        ...proposal.aliases
          .map((alias) => publicTextValue(alias, context.publicText, protectedTexts, 200, result.warnings, npc.name + " alias"))
          .filter((alias) => alias !== null),
      ], 20);
      if (!sameValues(profile.aliases, aliases)) { profile.aliases = aliases; fields.push("aliases"); }
    }
    if (proposal.knowledge !== undefined) {
      const seen = new Set(profile.knowledge.map((entry) => normalize(entry.text)));
      const knowledge = [...profile.knowledge];
      for (const text of proposal.knowledge) {
        const clean = publicTextValue(text, context.publicText, protectedTexts, 1000, result.warnings, npc.name + " knowledge");
        if (clean === null) continue;
        const key = normalize(clean);
        if (seen.has(key)) continue;
        seen.add(key);
        knowledge.push({ text: clean, sceneId: context.scene.id, at, turnId: context.turnId, source: "dm" });
      }
      if (knowledge.length !== profile.knowledge.length) { profile.knowledge = knowledge; fields.push("knowledge"); }
    }
    if (proposal.questIds !== undefined) {
      const questIdsForProfile = unique([...profile.questIds, ...proposal.questIds.filter((id) => questIds.has(id))], 50);
      if (!sameValues(profile.questIds, questIdsForProfile)) { profile.questIds = questIdsForProfile; fields.push("questIds"); }
    }
    if (proposal.relations !== undefined) {
      for (const rel of proposal.relations) {
        const label = publicTextValue(rel.label, context.publicText, protectedTexts, 200, result.warnings, npc.name + " relation");
        if (label === null) continue;
        const targetNpc = context.npcs.find((candidate) => candidate.id === rel.targetNpcId);
        const targetProfileExisting = context.profiles.find((candidate) => candidate.npcId === rel.targetNpcId);
        if (!knownNpcIds.has(rel.targetNpcId)) {
          result.warnings.push(`Dropped ${npc.name} relation: target "${rel.targetNpcId}" is not an adventure NPC.`);
          continue;
        }
        const targetNameRaw = rel.targetName ?? targetNpc?.name ?? targetProfileExisting?.name ?? "";
        const targetName = targetNameRaw
          ? publicTextValue(targetNameRaw, context.publicText, protectedTexts, 200, result.warnings, npc.name + " relation target")
          : null;
        const targetProfile = ensureProfile(context, rel.targetNpcId, { name: targetNpc?.name ?? targetName ?? rel.targetNpcId });
        if (!targetProfile.name && (targetNpc?.name || targetName)) targetProfile.name = (targetNpc?.name ?? targetName ?? "").slice(0, 200);
        const exists = profile.relations.find((r) => r.targetNpcId === rel.targetNpcId && normalize(r.label) === normalize(label));
        if (!exists) {
          profile.relations.push({ targetNpcId: rel.targetNpcId, label, attitude: rel.attitude ?? "unknown", sceneId: context.scene.id, at, turnId: context.turnId, source: "dm" });
          if (profile.relations.length > 50) profile.relations = profile.relations.slice(-50);
          fields.push("relations");
          if (targetProfileExisting === undefined && !result.changedProfileIds.includes(targetProfile.npcId)) {
            result.changedProfileIds.push(targetProfile.npcId);
            result.changes.push({ kind: "profile", id: targetProfile.npcId, fields: ["stub"] });
          }
        }
      }
    }

    if (fields.length > 0) {
      result.changedProfileIds.push(proposal.npcId);
      result.changes.push({ kind: "profile", id: proposal.npcId, fields: unique(fields, 20) });
    }
  }
}

/** Accept a proposal string only when it was public and not beat-protected. */
function publicTextValue(
  value: string,
  publicText: string,
  protectedTexts: string[],
  maxLength: number,
  warnings: string[],
  label: string,
): string | null {
  const clean = value.trim().slice(0, maxLength);
  if (clean.length === 0) {
    return null;
  }
  if (containsProtectedTexts(clean, protectedTexts)) {
    warnings.push(`Dropped ${label}: protected by an unreached beat.`);
    return null;
  }
  if (!normalize(publicText).includes(normalize(clean))) {
    warnings.push(`Dropped ${label}: not present in public narration/dialogue.`);
    return null;
  }
  return clean;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function unique(values: string[], limit: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const key = normalize(value);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(value);
    if (result.length === limit) {
      break;
    }
  }
  return result;
}

function sameValues(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
