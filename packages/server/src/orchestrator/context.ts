import {
  ABILITY_KEYS,
  ABILITY_LABELS_DE,
  SKILL_LABELS_DE,
  type Fact,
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
}

/** The public slice used for an out-of-character answer. */
export interface OocBriefing {
  campaignTitle: string | null;
  scene: Scene | null;
  npcs: Npc[];
  pc: PcSheet | null;
  /** Public recent turns (narration/dialogue/outcomes) for context; no secrets. */
  history: TurnHistoryEntry[];
  question: string;
  /** Public NPC journal; never DM-only state. */
  profiles?: NpcProfile[];
  quests?: Quest[];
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
}

const HISTORY_WINDOW = 6;
const HISTORY_TEXT_LIMIT = 500;

/**
 * Select only the facts a present NPC has a stance on. Campaign facts that no
 * one in the scene knows stay out of the prompt.
 */
export function collectSceneFacts(npcs: Npc[], facts: Fact[]): Fact[] {
  const referenced = new Set<string>();
  for (const npc of npcs) {
    for (const entry of npc.knowledge) {
      referenced.add(entry.factId);
    }
  }
  return facts.filter((fact) => referenced.has(fact.id));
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
    lines.push(`Objective: ${scene.objective}`);
  }
  if (scene.mood.length > 0) {
    lines.push(`Mood: ${scene.mood}`);
  }
  if (scene.description.length > 0) {
    lines.push("", scene.description);
  }
  lines.push("");

  lines.push("# Present NPCs");
  if (npcs.length === 0) {
    lines.push("(none)");
  }
  for (const npc of npcs) {
    lines.push(...describeNpc(npc, pc.name, pcId, facts));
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
    lines.push("Only the addressed NPCs may speak in dialogue.");
  } else {
    lines.push("# Player action");
    lines.push(action ?? "");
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
    lines.push(`Objective: ${scene.objective}`);
  }
  if (scene.mood.length > 0) {
    lines.push(`Mood: ${scene.mood}`);
  }
  if (scene.description.length > 0) {
    lines.push("", scene.description);
  }
  lines.push("");

  lines.push("# Present NPCs");
  if (npcs.length === 0) {
    lines.push("(none)");
  }
  for (const npc of npcs) {
    lines.push(...describeNpc(npc, pc.name, pcId, facts));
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
  lines.push("Do not restate the setup and do not propose or roll another check.");
  lines.push("Only the present NPCs may speak in dialogue.");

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
 * Deliberately limited to public material: no secret facts, no NPC knowledge
 * states, no goals/stakes and no DM-only secrets. It *does* include recent
 * public turns (what was said/done at the table) so clarifying OOC questions can
 * refer to the conversation.
 */
export function buildOocBriefing(briefing: OocBriefing): string {
  const { campaignTitle, scene, npcs, pc, history, question } = briefing;
  const lines: string[] = [];

  if (campaignTitle !== null) {
    lines.push("# Campaign", campaignTitle, "");
  }

  if (scene !== null) {
    lines.push("# Public scene");
    lines.push(`Name: ${scene.name}`);
    if (scene.location.length > 0) {
      lines.push(`Location: ${scene.location}`);
    }
    if (scene.description.length > 0) {
      lines.push("", scene.description);
    }
    lines.push("");
  }

  if (npcs.length > 0) {
    lines.push("# NPCs present");
    for (const npc of npcs) {
      lines.push(`## ${npc.name}`);
      if (npc.ogas.occupation.length > 0) {
        lines.push(`Occupation: ${npc.ogas.occupation}`);
      }
      if (npc.description.length > 0) {
        lines.push(`Description: ${npc.description}`);
      }
      lines.push("");
    }
  }

  appendPublicJournal(lines, briefing.profiles ?? [], briefing.quests ?? []);

  if (pc !== null) {
    lines.push("# Player character");
    appendPc(lines, pc, null);
    lines.push("");
  }

  if (history.length > 0) {
    lines.push("# Recent public turns");
    appendHistory(lines, history);
    lines.push("");
  }

  lines.push("# Out-of-character question");
  lines.push(question);

  return lines.join("\n").trim();
}

/** Public-only PC notes. Never include DM-only NPC state or secrets here. */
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

function describeNpc(npc: Npc, pcName: string, pcId: string, facts: Fact[]): string[] {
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

  if (npc.knowledge.length > 0) {
    lines.push("Knowledge:");
    for (const entry of npc.knowledge) {
      const fact = facts.find((candidate) => candidate.id === entry.factId);
      const text = fact === undefined ? "(unknown fact)" : fact.text;
      const secret = fact?.secret === true ? " [secret]" : "";
      const source = entry.source === undefined ? "" : ` (source: ${entry.source})`;
      lines.push(`- ${entry.factId}${secret}: ${entry.state} — ${text}${source}`);
    }
  }

  if (npc.secrets.length > 0) {
    lines.push("DM-only secrets (do not reveal unless the fiction earns it):");
    for (const secret of npc.secrets) {
      lines.push(`- ${secret}`);
    }
  }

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
