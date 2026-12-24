import {
  ABILITY_KEYS,
  ABILITY_LABELS_DE,
  SKILL_LABELS_DE,
  type AdventureLocation,
  type Fact,
  type KnownNpc,
  type Npc,
  type NpcProfile,
  type PcSheet,
  type Quest,
  type RollMode,
  type Scene,
} from "@virtual-dm/shared";

/** One completed turn, kept only for the prompt window (not an archive). */
export interface TurnHistoryEntry {
  kind: "action" | "speech" | "opening" | "aftermath";
  /** Action text, spoken words, or "(opening)". */
  action: string;
  /** NPC names for an addressed statement. */
  targets?: string[];
  narration: string;
  dialogue: Array<{ name: string; text: string }>;
  /** Human-readable check result, when the turn had one. */
  outcome: string | null;
}

/** A statement the player addressed to one or more present NPCs. */
export interface TurnSpeech {
  targetNames: string[];
  text: string;
}

export interface BeatBriefing {
  id: string;
  summary: string;
  required: boolean;
  reached: boolean;
  triggerLabel: string;
  unlockFactIds: string[];
}

export interface StallBriefing {
  beatId: string;
  summary: string;
  turnsSinceProgress: number;
  stallTurns: number;
  npcAction: string;
  npcName: string | null;
}

export interface ExplorationBriefing {
  location: AdventureLocation;
  /** Only currently available exits (labels and destination names, no DCs). */
  exits: Array<{ name: string; label?: string }>;
  /** Facts already discovered (public text, never gated). */
  discoveredFacts: string[];
  /** Investigation clock progress (0..3) from failed searches at this location. */
  searchProgress?: number;
  /** Aftermath only: destination reached after a successful move. */
  arrivedAt: string | null;
  /** Aftermath only: hidden facts revealed by a successful search. */
  revealedFacts: string[];
}

export interface TurnBriefing {
  campaignTitle: string;
  scene: Scene;
  /** Present NPCs, already resolved against the imported PC. */
  npcs: Npc[];
  /** Facts referenced by at least one present NPC. */
  facts: Fact[];
  pcId: string;
  pc: PcSheet;
  history: TurnHistoryEntry[];
  /** Player action, or null for the opening turn or an addressed statement. */
  action: string | null;
  /** Addressed statement, or null for a normal action. */
  speech?: TurnSpeech | null;
  opening: boolean;
  /** Public NPC journal; never DM-only state. */
  profiles?: NpcProfile[];
  quests?: Quest[];
  /** Scene progress beats (DM planning aid; never reveal protected outcomes). */
  beats?: BeatBriefing[];
  activeBeat?: BeatBriefing | null;
  stall?: StallBriefing | null;
  gatedFactIds?: string[];
  exploration?: ExplorationBriefing | null;
}

/** The public, player-scoped slice used for an out-of-character answer. */
export interface OocBriefing {
  campaignTitle: string | null;
  sceneName: string | null;
  sceneLocation: string | null;
  /** Only the public panel profiles relevant to this question (owner-scoped). */
  npcs: KnownNpc[];
  pc: PcSheet | null;
  /** Full persisted public history; only targeted snippets are selected. */
  fullHistory: TurnHistoryEntry[];
  question: string;
}

/** The rolled check the second pass has to narrate. */
export interface AftermathCheck {
  label: string;
  reason: string;
  dc: number;
  success: boolean;
  mode: RollMode;
  dice: number[];
  total: number;
  modifier: number | null;
}

/** Everything the second pass needs: the setup turn plus the final dice. */
export interface AftermathBriefing {
  campaignTitle: string;
  scene: Scene;
  npcs: Npc[];
  facts: Fact[];
  pcId: string;
  pc: PcSheet;
  /** The turn whose check was just resolved; its narration is the setup. */
  setup: TurnHistoryEntry;
  check: AftermathCheck;
  /** Public NPC journal; never DM-only state. */
  profiles?: NpcProfile[];
  quests?: Quest[];
  beats?: BeatBriefing[];
  activeBeat?: BeatBriefing | null;
  stall?: StallBriefing | null;
  gatedFactIds?: string[];
  exploration?: ExplorationBriefing | null;
}

const HISTORY_WINDOW = 6;
const HISTORY_TEXT_LIMIT = 500;

/**
 * Select only facts a present NPC has a stance on. Facts gated by unreached plot
 * beats are excluded so protected reveals cannot leak early.
 */
export function collectSceneFacts(
  npcs: Npc[],
  facts: Fact[],
  gatedFactIds: ReadonlySet<string> = new Set<string>(),
): Fact[] {
  const referenced = new Set<string>();
  for (const npc of npcs) {
    for (const entry of npc.knowledge) referenced.add(entry.factId);
  }
  return facts.filter((fact) => referenced.has(fact.id) && !gatedFactIds.has(fact.id));
}

/**
 * Build the user-role message for one turn.
 *
 * The system prompt carries the rules and the JSON contract; this text carries
 * the scene-sized slice of the campaign. Player input stays at the bottom and is
 * never promoted into the system prompt.
 */
export function buildTurnBriefing(briefing: TurnBriefing): string {
  const { campaignTitle, scene, npcs, facts, pcId, pc, history, action, speech, opening } =
    briefing;
  const lines: string[] = [];

  lines.push("# Campaign", campaignTitle, "");

  lines.push("# Scene");
  lines.push(`Name: ${scene.name}`);
  if (scene.location.length > 0) {
    lines.push(`Location: ${scene.location}`);
  }
  if (scene.objective.length > 0) {
    lines.push(`Objective (internal, do not spoil): ${scene.objective}`);
  }
  if (scene.mood.length > 0) {
    lines.push(`Mood: ${scene.mood}`);
  }
  if (scene.description.length > 0) {
    lines.push("", scene.description);
  }
  lines.push("");
  appendBeatSection(lines, briefing.beats ?? [], briefing.activeBeat ?? null, briefing.stall ?? null);
  appendExplorationSection(lines, briefing.exploration ?? null);
  appendFactSection(lines, facts);

  lines.push("# Present NPCs");
  if (npcs.length === 0) {
    lines.push("(none)");
  }
  const gated = new Set(briefing.gatedFactIds ?? []);
  for (const npc of npcs) {
    lines.push(...describeNpc(npc, pc.name, pcId, facts, gated, npcs));
  }
  lines.push("");

  appendPublicJournal(lines, briefing.profiles ?? [], briefing.quests ?? []);

  lines.push("# Player character");
  appendPc(lines, pc, pcId);
  lines.push("");

  if (history.length > 0) {
    lines.push("# Recent turns");
    appendHistory(lines, history);
    lines.push("");
  }

  if (opening) {
    lines.push("# Opening");
    lines.push(
      "Start the scene. Describe the location and let the present NPCs react to the PC's arrival.",
    );
    lines.push("Do not propose a check during the opening unless the fiction clearly demands it.");
  } else if (speech != null) {
    lines.push("# Player speech");
    lines.push(`Targets: ${speech.targetNames.join(", ")}`);
    lines.push("Exact words:");
    lines.push(speech.text);
    lines.push("");
    lines.push("For harmless addressed speech, only the addressed NPCs may speak in dialogue. If the speech is a threat/violent escalation, other present NPCs may react briefly.");
  } else {
    lines.push("# Player action");
    lines.push(action ?? "");
    lines.push("");
    lines.push("If this action is violent, threatening, or publicly escalates the scene, all present NPCs may react plausibly (dialogue or nonverbal in narration). No fixed NPC limit; keep reactions short and in-character.");
    if (briefing.exploration != null) {
      lines.push(
        "Movement to an exit and searching this location are server-owned checks. Describe only the attempt and the tension; never invent a DC, a target fact, or an outcome.",
      );
    }
  }

  return lines.join("\n").trim();
}

/**
 * Build the user-role message for the second pass after a check.
 *
 * The model already narrated the attempt; this briefing adds the final dice and
 * asks only for the immediate consequence. The same scene-sized slice is used so
 * the aftermath cannot invent NPCs or facts that were not present.
 */
export function buildAftermathBriefing(briefing: AftermathBriefing): string {
  const { campaignTitle, scene, npcs, facts, pcId, pc, setup, check } = briefing;
  const lines: string[] = [];

  lines.push("# Campaign", campaignTitle, "");

  lines.push("# Scene");
  lines.push(`Name: ${scene.name}`);
  if (scene.location.length > 0) {
    lines.push(`Location: ${scene.location}`);
  }
  if (scene.objective.length > 0) {
    lines.push(`Objective (internal, do not spoil): ${scene.objective}`);
  }
  if (scene.mood.length > 0) {
    lines.push(`Mood: ${scene.mood}`);
  }
  if (scene.description.length > 0) {
    lines.push("", scene.description);
  }
  lines.push("");
  appendBeatSection(lines, briefing.beats ?? [], briefing.activeBeat ?? null, briefing.stall ?? null);
  appendExplorationSection(lines, briefing.exploration ?? null);
  appendFactSection(lines, facts);

  lines.push("# Present NPCs");
  if (npcs.length === 0) {
    lines.push("(none)");
  }
  const gated = new Set(briefing.gatedFactIds ?? []);
  for (const npc of npcs) {
    lines.push(...describeNpc(npc, pc.name, pcId, facts, gated, npcs));
  }
  lines.push("");

  appendPublicJournal(lines, briefing.profiles ?? [], briefing.quests ?? []);

  lines.push("# Player character");
  appendPc(lines, pc, pcId);
  lines.push("");

  lines.push("# The attempt");
  if (setup.kind === "speech") {
    lines.push(`Player to ${setup.targets?.join(", ") || "someone"}: ${clip(setup.action)}`);
  } else {
    lines.push(`Player: ${clip(setup.action)}`);
  }
  lines.push(`DM setup: ${clip(setup.narration)}`);
  for (const line of setup.dialogue) {
    lines.push(`${line.name}: ${clip(line.text)}`);
  }
  lines.push("");

  lines.push("# Final check result");
  const reason = check.reason.trim().length > 0 ? ` (${check.reason.trim()})` : "";
  lines.push(`${check.label} against DC ${check.dc}${reason}`);
  lines.push(describeCheckMath(check));
  lines.push(check.success ? "Verdict: SUCCESS" : "Verdict: FAILURE");
  lines.push("");

  lines.push("# Continuation");
  lines.push(
    "Narrate the immediate consequence of this exact result, starting from the moment of the roll.",
  );
  if (briefing.exploration?.arrivedAt != null) {
    lines.push(`The PC arrived at ${briefing.exploration.arrivedAt}. Describe the arrival concretely.`);
  }
  if (briefing.exploration != null && briefing.exploration.revealedFacts.length > 0) {
    lines.push(
      "The search succeeded; weave the newly discovered fact below into the narration without mentioning internal ids, DCs or hidden-fact lists.",
    );
  }
  lines.push("Do not restate the setup and do not propose or roll another check.");
  lines.push("Present NPCs may speak/react; keep reactions short and in-character. No fixed NPC limit.");

  return lines.join("\n").trim();
}

function describeCheckMath(check: AftermathCheck): string {
  const faces = check.dice.length > 0 ? check.dice.join(", ") : "unknown";
  const mode =
    check.mode === "advantage" ? "Vorteil" : check.mode === "disadvantage" ? "Nachteil" : null;
  const modeText = mode === null ? "" : ` (${mode})`;
  const modifierText = check.modifier === null ? "" : `, modifier ${signed(check.modifier)}`;
  return `d20: ${faces}${modeText}, total ${check.total}${modifierText}`;
}

/**
 * Build the user-role message for an OOC question.
 *
 * Public, asking-player-scoped material only: scene name/location, the relevant
 * NPC's public panel profile plus that player's own private note, and targeted
 * snippets from the public turn history. No DM scene/NPC descriptions, no
 * secrets, no goals/stakes and no other players' notes.
 */
export function buildOocBriefing(briefing: OocBriefing): string {
  const { campaignTitle, sceneName, sceneLocation, npcs, pc, fullHistory, question } = briefing;
  const lines: string[] = [];

  if (campaignTitle !== null) {
    lines.push("# Campaign", campaignTitle, "");
  }

  if (sceneName !== null) {
    lines.push("# Public scene");
    lines.push(`Name: ${sceneName}`);
    if (sceneLocation !== null && sceneLocation.length > 0) {
      lines.push(`Location: ${sceneLocation}`);
    }
    lines.push("");
  }

  if (npcs.length > 0) {
    lines.push("# Known NPCs relevant to this question");
    for (const npc of npcs.slice(0, 8)) {
      lines.push(`## ${npc.name}${npc.isStub ? " (only mentioned, not yet met)" : ""}`);
      if (npc.occupation.length > 0) {
        lines.push(`Occupation: ${clip(npc.occupation, 200)}`);
      }
      if (npc.appearance.length > 0) {
        lines.push(`Appearance: ${clip(npc.appearance, 300)}`);
      }
      for (const entry of npc.knowledge.slice(-10)) {
        lines.push(`- [${entry.source}] ${clip(entry.text, 300)}`);
      }
      if (npc.relations.length > 0) {
        lines.push(
          `Known relations: ${npc.relations
            .slice(0, 10)
            .map((rel) => `${rel.targetName}: ${clip(rel.label, 200)} [${rel.source}]`)
            .join(" · ")}`,
        );
      }
      if (npc.quests.length > 0) {
        lines.push(
          `Linked quests: ${npc.quests
            .slice(0, 10)
            .map((quest) => `${quest.title} (${quest.status}) [${quest.source}]`)
            .join(" · ")}`,
        );
      }
      if (npc.playerNote.length > 0) {
        lines.push(`Player's own private note (only for this player): ${clip(npc.playerNote, 1000)}`);
      }
      lines.push("");
    }
  }

  if (pc !== null) {
    lines.push("# Player character");
    appendPc(lines, pc, null);
    lines.push("");
  }

  const relevant = selectRelevantHistory(question, fullHistory);
  if (relevant.length > 0) {
    lines.push("# Relevant public history snippets");
    appendHistory(lines, relevant);
    lines.push("");
  }

  lines.push("# Out-of-character question");
  lines.push(question);

  return lines.join("\n").trim();
}

/** Pick the public profiles actually named in an OOC question (never all). */
export function selectRelevantOocNpcs(npcs: readonly KnownNpc[], question: string): KnownNpc[] {
  const needle = question.toLocaleLowerCase("de");
  return npcs
    .filter(
      (npc) =>
        npc.name.toLocaleLowerCase("de").includes(needle) ||
        (needle.length >= 3 && needle.includes(npc.name.toLocaleLowerCase("de"))) ||
        npc.aliases.some((alias) => {
          const lower = alias.toLocaleLowerCase("de");
          return lower.length >= 3 && needle.includes(lower);
        }),
    )
    .slice(0, 8);
}

/** Public location context only; hidden facts and DCs stay server-side. */
function appendExplorationSection(lines: string[], exploration: ExplorationBriefing | null): void {
  if (exploration === null) return;
  lines.push("# Current location");
  lines.push(`Name: ${exploration.location.name}`);
  if (exploration.location.description.trim().length > 0) {
    lines.push(clip(exploration.location.description, 1500));
  }
  if (exploration.exits.length > 0) {
    lines.push(
      `Available exits: ${exploration.exits
        .map((exit) => (exit.label === undefined ? exit.name : `${exit.label} (${exit.name})`))
        .join(" · ")}`,
    );
  }
  if ((exploration.searchProgress ?? 0) > 0) {
    lines.push(
      `Investigation clock: ${exploration.searchProgress}/3 prior searches at this location narrowed the search; the next search DC is lower. Do not mention this mechanic in narration.`,
    );
  }
  if (exploration.discoveredFacts.length > 0) {
    lines.push("Already discovered (public):");
    for (const fact of exploration.discoveredFacts) {
      lines.push(`- ${clip(fact, 300)}`);
    }
  }
  if (exploration.revealedFacts.length > 0) {
    lines.push("Newly discovered (now public, narrate in-world):");
    for (const fact of exploration.revealedFacts) {
      lines.push(`- ${clip(fact, 500)}`);
    }
  }
  lines.push("");
}

/** Facts that are available in the current beat slice, never gated ones. */
function appendFactSection(lines: string[], facts: Fact[]): void {
  if (facts.length === 0) return;
  lines.push("# Available facts (already established or reachable in this beat)");
  for (const fact of facts.slice(0, 50)) {
    lines.push(`- ${fact.id}${fact.secret ? " [secret]" : ""}: ${clip(fact.text, 500)}`);
  }
  lines.push("");
}

/** Public-only PC notes. Never include DM-only NPC state or secrets here. */
function appendBeatSection(
  lines: string[],
  beats: BeatBriefing[],
  activeBeat: BeatBriefing | null,
  stall: StallBriefing | null,
): void {
  if (beats.length === 0) return;
  lines.push("# Plot beats (internal)");
  for (const beat of beats) {
    const status = beat.reached ? "reached" : "open";
    const req = beat.required ? "required" : "optional";
    lines.push(`- [${status}/${req}] ${beat.id}: ${beat.summary} (trigger: ${beat.triggerLabel})`);
    if (beat.unlockFactIds.length > 0) {
      lines.push(`  unlocks when reached: ${beat.unlockFactIds.join(", ")}`);
    }
  }
  if (activeBeat) {
    lines.push(`Active beat: ${activeBeat.id} - ${activeBeat.summary}`);
    lines.push("Never reveal or confirm gated/protected facts before their beat trigger is reached.");
  } else {
    lines.push("All defined beats are reached.");
  }
  if (stall) {
    const who = stall.npcName ? stall.npcName : "A present NPC";
    lines.push("");
    lines.push("# Stall nudge (use now, spoiler-safe)");
    lines.push(`No required beat progress for ${stall.turnsSinceProgress} turns (threshold ${stall.stallTurns}).`);
    lines.push(`Have ${who} do this now to move toward beat "${stall.beatId}" (no protected reveal): ${stall.npcAction}`);
  }
  lines.push("");
}

function appendPublicJournal(lines: string[], profiles: NpcProfile[], quests: Quest[]): void {
  const relevant = profiles.filter(
    (profile) =>
      profile.appearance.length > 0 ||
      profile.aliases.length > 0 ||
      profile.knowledge.length > 0 ||
      profile.questIds.length > 0,
  );
  if (relevant.length === 0) {
    return;
  }

  const questById = new Map(quests.map((quest) => [quest.id, quest]));
  lines.push("# What the PC already knows");
  for (const profile of relevant) {
    lines.push(`## NPC ${profile.npcId}`);
    if (profile.appearance.length > 0) {
      lines.push(`Appearance: ${clip(profile.appearance, 300)}`);
    }
    if (profile.aliases.length > 0) {
      lines.push(`Also called: ${profile.aliases.slice(0, 10).map((alias) => clip(alias, 100)).join(", ")}`);
    }
    for (const entry of profile.knowledge.slice(-10)) {
      lines.push(`- ${clip(entry.text, 300)}`);
    }
    const links = profile.questIds
      .slice(0, 10)
      .map((id) => questById.get(id))
      .filter((quest): quest is Quest => quest !== undefined)
      .map((quest) => `${quest.title} (${quest.status})`);
    if (links.length > 0) {
      lines.push(`Linked quests: ${links.join(" · ")}`);
    }
    lines.push("");
  }
}

function appendPc(lines: string[], pc: PcSheet, pcId: string | null): void {
  const id = pcId === null ? "" : ` (id: ${pcId})`;
  lines.push(
    `${pc.name}${id} — ${pc.species ?? "unknown species"}, ` +
      `${pc.classes.join(", ") || "no class"}, level ${pc.level}`,
  );
  lines.push(
    `HP ${pc.hp.value}/${pc.hp.max} (temp ${pc.hp.temp}), AC ${pc.ac}, prof +${pc.profBonus}`,
  );
  lines.push(
    `Abilities: ${ABILITY_KEYS.map((key) => {
      const value = pc.abilities[key];
      return value === undefined ? null : `${ABILITY_LABELS_DE[key]} ${value}`;
    })
      .filter((entry): entry is string => entry !== null)
      .join(", ")}`,
  );
  if (pc.skills.length > 0) {
    lines.push(
      `Skills: ${pc.skills
        .map((skill) => `${SKILL_LABELS_DE[skill.key]} ${signed(skill.total)}`)
        .join(", ")}`,
    );
  }
}

function appendHistory(lines: string[], history: TurnHistoryEntry[]): void {
  const recent = history.slice(-HISTORY_WINDOW);
  recent.forEach((entry, index) => {
    if (entry.kind === "aftermath") {
      lines.push(`${index + 1}. Consequence: ${clip(entry.narration)}`);
      for (const line of entry.dialogue) {
        lines.push(`   ${line.name}: ${clip(line.text)}`);
      }
      return;
    }

    const speaker =
      entry.kind === "speech" ? `Player to ${entry.targets?.join(", ") || "someone"}` : "Player";
    lines.push(`${index + 1}. ${speaker}: ${clip(entry.action)}`);
    lines.push(`   DM: ${clip(entry.narration)}`);
    for (const line of entry.dialogue) {
      lines.push(`   ${line.name}: ${clip(line.text)}`);
    }
    if (entry.outcome !== null) {
      lines.push(`   Check: ${entry.outcome}`);
    }
  });
}

/**
 * Wiki-like retrieval for OOC questions: score public history entries by shared
 * content words and keep only the best few. Older public events stay reachable
 * without sending the whole persisted history into the prompt.
 */
export function selectRelevantHistory(
  question: string,
  history: readonly TurnHistoryEntry[],
  limit = 4,
): TurnHistoryEntry[] {
  const wanted = new Set(
    question
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length >= 4),
  );
  if (wanted.size === 0) return history.slice(-limit);

  const scored = history.map((entry, index) => {
    const text = [
      entry.action,
      entry.narration,
      entry.outcome ?? "",
      ...entry.dialogue.map((line) => `${line.name} ${line.text}`),
    ]
      .join(" ")
      .toLowerCase();
    const tokens = new Set(text.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length >= 4));
    const score = [...wanted].filter((token) => tokens.has(token)).length;
    return { entry, index, score };
  });

  const best = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((item) => item.entry);
  if (best.length > 0) return best.sort((a, b) => history.indexOf(a) - history.indexOf(b));
  return history.slice(-limit);
}

function describeNpc(
  npc: Npc,
  pcName: string,
  pcId: string,
  facts: Fact[],
  gatedFactIds: ReadonlySet<string> = new Set<string>(),
  presentNpcs: readonly Npc[] = [],
): string[] {
  const lines: string[] = [`## ${npc.name} (id: ${npc.id})`];
  lines.push(`Occupation: ${npc.ogas.occupation || "(unspecified)"}`);
  lines.push(`Goal: ${npc.ogas.goal || "(unspecified)"}`);
  lines.push(`Attitude: ${npc.ogas.attitude || "(unspecified)"}`);
  lines.push(`Stake: ${npc.ogas.stake || "(unspecified)"}`);
  if (npc.description.length > 0) {
    lines.push(`Description: ${npc.description}`);
  }

  const edge = npc.relationships.find((relationship) => relationship.toId === pcId);
  if (edge === undefined) {
    lines.push(`Disposition to ${pcName}: indifferent; affinity 0, no established relationship`);
  } else {
    const label = edge.label.length > 0 ? ` — ${edge.label}` : "";
    lines.push(
      `Disposition to ${pcName} (${pcId}): ${edge.disposition}; affinity ${signed(edge.affinity)} (${edge.kind})${label}`,
    );
    if (edge.notes.length > 0) {
      lines.push(`Relationship notes: ${edge.notes}`);
    }
  }

  const presentById = new Map(presentNpcs.map((candidate) => [candidate.id, candidate]));
  const npcRelations = npc.relationships.filter(
    (relationship) => relationship.toId !== pcId && presentById.has(relationship.toId),
  );
  if (npcRelations.length > 0) {
    lines.push("Relations to other present NPCs:");
    for (const relation of npcRelations) {
      const target = presentById.get(relation.toId);
      const targetName = target?.name ?? relation.toId;
      const label = relation.label.length > 0 ? ` — ${relation.label}` : "";
      const notes = relation.notes.length > 0 ? ` (${relation.notes})` : "";
      lines.push(
        `- to ${targetName} (${relation.toId}): ${relation.disposition}; affinity ${signed(relation.affinity)} (${relation.kind})${label}${notes}`,
      );
    }
  }

  const visibleKnowledge = npc.knowledge.filter((entry) => !gatedFactIds.has(entry.factId));
  if (visibleKnowledge.length > 0) {
    lines.push("Knowledge:");
    for (const entry of visibleKnowledge) {
      const fact = facts.find((candidate) => candidate.id === entry.factId);
      const text = fact === undefined ? "(unknown/gated fact)" : fact.text;
      const secret = fact?.secret === true ? " [secret]" : "";
      const source = entry.source === undefined ? "" : ` (source: ${entry.source})`;
      lines.push(`- ${entry.factId}${secret}: ${entry.state} — ${text}${source}`);
    }
  }

  // NPC secrets stay on disk as DM authoring notes; protected world facts are
  // never given to the model before their beat/trigger is reached.

  lines.push("");
  return lines;
}

function signed(value: number): string {
  return value >= 0 ? `+${value}` : String(value);
}

function clip(value: string, limit = HISTORY_TEXT_LIMIT): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return singleLine.length > limit ? `${singleLine.slice(0, limit - 1)}…` : singleLine;
}
