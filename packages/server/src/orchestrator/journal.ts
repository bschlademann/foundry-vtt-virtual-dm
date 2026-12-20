import {
  NpcProfileSchema,
  QuestSchema,
  type KnownNpc,
  type KnownNpcsMessage,
  type Npc,
  type NpcProfile,
  type Quest,
  type Scene,
  type TurnStateInput,
} from "@virtual-dm/shared";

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

  const presentIds = new Set(
    context.scene.presentNpcIds.filter((id) => context.npcs.some((npc) => npc.id === id)),
  );

  // Quests first: a profile may link a quest created in this very turn.
  applyQuestProposals(proposed.quests ?? [], context, presentIds, result);
  applyProfileProposals(proposed.profiles ?? [], context, presentIds, result);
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

/** Mark quests completed when their target fact is publicly known by a present NPC. */
export function completeQuestsFromKnownFacts(quests: Quest[], npcs: Npc[]): string[] {
  const knownFactIds = new Set(
    npcs.flatMap((npc) =>
      npc.knowledge.filter((entry) => entry.state === "knows").map((entry) => entry.factId),
    ),
  );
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

/** Build the panel message from public profiles only. */
export function buildKnownNpcs(
  npcs: Npc[],
  profiles: NpcProfile[],
  quests: Quest[],
  scenes: Scene[],
): KnownNpcsMessage {
  const profileById = new Map(profiles.map((profile) => [profile.npcId, profile]));
  const questById = new Map(quests.map((quest) => [quest.id, quest]));
  const sceneNames = new Map(scenes.map((scene) => [scene.id, scene.name.slice(0, 200)]));

  const known: KnownNpc[] = [];
  for (const npc of npcs) {
    const profile = profileById.get(npc.id);
    if (profile === undefined) {
      continue;
    }
    known.push({
      id: npc.id,
      name: npc.name,
      img: npc.img,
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
      })),
      quests: profile.questIds
        .map((id) => questById.get(id))
        .filter((quest): quest is Quest => quest !== undefined)
        .slice(0, 50)
        .map((quest) => ({ id: quest.id, title: quest.title, status: quest.status })),
    });
    if (known.length === 100) {
      break;
    }
  }

  return { type: "knownNpcs", npcs: known };
}

function applyQuestProposals(
  proposals: NonNullable<TurnStateInput["quests"]>,
  context: JournalContext,
  presentIds: Set<string>,
  result: JournalResult,
): void {
  for (const proposal of proposals) {
    const title = publicTextValue(proposal.title, context.publicText, 200, result.warnings, "quest title");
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
          : (publicTextValue(proposal.summary, context.publicText, 2000, result.warnings, "quest summary") ??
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
        context.publicText,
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

function applyProfileProposals(
  proposals: NonNullable<TurnStateInput["profiles"]>,
  context: JournalContext,
  presentIds: Set<string>,
  result: JournalResult,
): void {
  const npcById = new Map(context.npcs.map((npc) => [npc.id, npc]));
  const questIds = new Set(context.quests.map((quest) => quest.id));

  for (const proposal of proposals) {
    const npc = npcById.get(proposal.npcId);
    if (npc === undefined || !presentIds.has(proposal.npcId)) {
      result.warnings.push(
        `Dropped profile proposal: unknown/absent NPC "${proposal.npcId}".`,
      );
      continue;
    }

    let profile = context.profiles.find((candidate) => candidate.npcId === proposal.npcId);
    if (profile === undefined) {
      profile = NpcProfileSchema.parse({ npcId: proposal.npcId });
      context.profiles.push(profile);
    }

    const fields: string[] = [];
    if (proposal.appearance !== undefined) {
      if (profile.appearance.length > 0) {
        result.warnings.push(
          `Kept existing appearance for "${proposal.npcId}"; first description wins.`,
        );
      } else {
        const appearance = publicTextValue(
          proposal.appearance,
          context.publicText,
          2000,
          result.warnings,
          "appearance",
        );
        if (appearance !== null) {
          profile.appearance = appearance;
          fields.push("appearance");
        }
      }
    }

    if (proposal.aliases !== undefined) {
      const aliases = [...profile.aliases];
      for (const raw of proposal.aliases) {
        const alias = publicTextValue(raw, context.publicText, 200, result.warnings, "alias");
        if (alias === null || aliases.some((entry) => normalize(entry) === normalize(alias))) {
          continue;
        }
        if (aliases.length === 20) {
          result.warnings.push(`Dropped extra alias for "${proposal.npcId}" (limit 20).`);
          break;
        }
        aliases.push(alias);
      }
      if (!sameValues(profile.aliases, aliases)) {
        profile.aliases = aliases;
        fields.push("aliases");
      }
    }

    if (proposal.knowledge !== undefined) {
      const knowledge = [...profile.knowledge];
      const seen = new Set(knowledge.map((entry) => normalize(entry.text)));
      const at = context.now().toISOString();
      for (const raw of proposal.knowledge) {
        const text = publicTextValue(raw, context.publicText, 1000, result.warnings, "knowledge");
        if (text === null || seen.has(normalize(text))) {
          continue;
        }
        if (knowledge.length === 50) {
          result.warnings.push(`Dropped extra knowledge for "${proposal.npcId}" (limit 50).`);
          break;
        }
        seen.add(normalize(text));
        knowledge.push({
          text,
          sceneId: context.scene.id,
          at,
          turnId: context.turnId,
        });
      }
      if (knowledge.length !== profile.knowledge.length) {
        profile.knowledge = knowledge;
        fields.push("knowledge");
      }
    }

    if (proposal.questIds !== undefined) {
      const questIdsForProfile = unique(
        [...profile.questIds, ...proposal.questIds.filter((id) => questIds.has(id))],
        50,
      );
      if (!sameValues(profile.questIds, questIdsForProfile)) {
        profile.questIds = questIdsForProfile;
        fields.push("questIds");
      }
    }

    if (fields.length > 0) {
      result.changedProfileIds.push(proposal.npcId);
      result.changes.push({ kind: "profile", id: proposal.npcId, fields });
    }
  }
}

/** Accept a proposal string only when it was actually spoken/narrated. */
function publicTextValue(
  value: string,
  publicText: string,
  maxLength: number,
  warnings: string[],
  label: string,
): string | null {
  const clean = value.trim().slice(0, maxLength);
  if (clean.length === 0) {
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
