import type { Campaign, Fact, Npc, Scene, SceneBeatProgress } from "@virtual-dm/shared";

export interface BeatStatus {
  id: string;
  summary: string;
  required: boolean;
  reached: boolean;
  triggerLabel: string;
  unlockFactIds: string[];
}

export interface SceneBeatState {
  progress: SceneBeatProgress;
  statuses: BeatStatus[];
  activeBeat: BeatStatus | null;
  stall: {
    beatId: string;
    summary: string;
    turnsSinceProgress: number;
    stallTurns: number;
    npcAction: string;
    npcId: string | null;
  } | null;
  gatedFactIds: Set<string>;
  protectedFacts: Fact[];
}

/**
 * Server-owned signals that may establish a beat. Hidden NPC knowledge is
 * deliberately absent: static DM-side knowledge must never unlock a gate.
 */
export interface BeatEvaluationSignals {
  /** Campaign facts, used only to report which texts are gated. */
  facts?: readonly Fact[];
  /** Normal player action text (not the model's narration). */
  playerAction?: string | null;
  /** Public narration/dialogue of the accepted turn, used for authored phrases. */
  publicText?: string | null;
  /** Model proposals, accepted only for `manual` beats. */
  proposedBeatIds?: Iterable<string>;
  /** Facts already publicly established in the scene. */
  establishedFactIds?: Iterable<string>;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const STOP_WORDS = new Set([
  "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einer", "und", "oder",
  "ist", "sind", "war", "waren", "wurde", "wurden", "hat", "haben", "hatte", "vom", "von",
  "mit", "auf", "im", "in", "am", "an", "zu", "zum", "zur", "für", "nicht", "sich", "auch",
  "the", "a", "an", "and", "or", "was", "were", "has", "have", "had", "from", "with", "that",
]);

function contentTokens(value: string): Set<string> {
  return new Set(
    normalize(value)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length >= 4 && !STOP_WORDS.has(token)),
  );
}

/** Distinctive text pieces whose early appearance would spoil a protected fact. */
export function protectedFactSegments(facts: readonly Fact[]): string[] {
  return protectedTextSegments(facts.map((fact) => fact.text));
}

export function protectedTextSegments(texts: readonly string[]): string[] {
  const segments = new Set<string>();
  for (const text of texts) {
    for (const piece of text.split(/[.;!?]+/)) {
      const clean = normalize(piece);
      if (clean.length >= 12) segments.add(clean);
    }
  }
  return [...segments];
}

/** Exact phrases or strong content-word overlap with a protected fact. */
export function containsProtectedTexts(value: string, protectedTexts: readonly string[]): boolean {
  const text = normalize(value);
  if (text.length === 0) return false;
  const segments = protectedTextSegments(protectedTexts);
  if (segments.some((segment) => text.includes(segment))) return true;

  const tokens = contentTokens(text);
  if (tokens.size < 2) return false;
  return segments.some((segment) => {
    const protectedTokens = contentTokens(segment);
    if (protectedTokens.size < 2) return false;
    const shared = [...tokens].filter((token) => protectedTokens.has(token)).length;
    return shared >= 2 && shared / Math.min(tokens.size, protectedTokens.size) >= 0.5;
  });
}

export function containsProtectedText(value: string, protectedFacts: readonly Fact[]): boolean {
  return containsProtectedTexts(value, protectedFacts.map((fact) => fact.text));
}

/** Remove protected fact phrases from model output before it becomes public. */
export function redactProtectedText(value: string, protectedFacts: readonly Fact[]): string {
  const protectedTexts = protectedFacts.map((fact) => fact.text);
  let result = value;
  for (const segment of protectedTextSegments(protectedTexts)) {
    const pattern = new RegExp(escapeRegExp(segment).replace(/ /g, "\\s+"), "gi");
    result = result.replace(pattern, "[…]");
  }
  return result
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) => (containsProtectedTexts(sentence, protectedTexts) ? "[…]" : sentence))
    .join(" ");
}

export function redactProtectedTurnText<T extends { narration: string; dialogue: Array<{ text: string }> }>(
  turn: T,
  protectedFacts: readonly Fact[],
): T {
  return {
    ...turn,
    narration: redactProtectedText(turn.narration, protectedFacts),
    dialogue: turn.dialogue.map((line) => ({ ...line, text: redactProtectedText(line.text, protectedFacts) })),
  } as T;
}

/** Facts whose exact text was publicly narrated in this turn. */
export function publicFactIdsFromText(facts: readonly Fact[], publicText: string): string[] {
  const text = normalize(publicText);
  if (text.length === 0) return [];
  return facts.filter((fact) => text.includes(normalize(fact.text))).map((fact) => fact.id);
}

function triggerLabel(beat: Scene["beats"][number]): string {
  switch (beat.trigger.type) {
    case "scene_entered":
      return "scene entered";
    case "fact_known":
      return `fact publicly established: ${beat.trigger.factId}`;
    case "player_action":
      return `player action: ${beat.trigger.phrases.join(" | ")}`;
    case "manual":
      return "manual/story trigger";
  }
}

function isBeatReached(
  beat: Scene["beats"][number],
  reached: ReadonlySet<string>,
  proposed: ReadonlySet<string>,
  establishedFactIds: ReadonlySet<string>,
  playerAction: string,
  publicText: string,
): boolean {
  if (reached.has(beat.id)) return true;
  switch (beat.trigger.type) {
    case "scene_entered":
      return true;
    case "fact_known":
      return establishedFactIds.has(beat.trigger.factId);
    case "player_action": {
      const action = normalize(playerAction);
      const spoken = normalize(publicText);
      return beat.trigger.phrases.some((phrase) => {
        const needle = normalize(phrase);
        return needle.length > 0 && (action.includes(needle) || spoken.includes(needle));
      });
    }
    case "manual":
      return proposed.has(beat.id);
  }
}

export function evaluateSceneBeats(
  scene: Scene,
  _npcs: Npc[],
  campaign: Campaign | null,
  signals: BeatEvaluationSignals = {},
): SceneBeatState {
  const existing = campaign?.beatProgress.find((entry) => entry.sceneId === scene.id);
  const reached = new Set(existing?.reachedBeatIds ?? []);
  const established = new Set(signals.establishedFactIds ?? existing?.establishedFactIds ?? []);
  const proposed = new Set(signals.proposedBeatIds ?? []);
  const playerAction = signals.playerAction ?? "";
  const publicText = signals.publicText ?? "";
  let turnsSinceProgress = existing?.turnsSinceProgress ?? 0;

  const newlyReached: string[] = [];
  for (const beat of scene.beats) {
    const nowReached = isBeatReached(beat, reached, proposed, established, playerAction, publicText);
    if (nowReached && !reached.has(beat.id)) {
      reached.add(beat.id);
      newlyReached.push(beat.id);
    }
  }

  const statuses: BeatStatus[] = scene.beats.map((beat) => ({
    id: beat.id,
    summary: beat.summary,
    required: beat.required,
    reached: reached.has(beat.id),
    triggerLabel: triggerLabel(beat),
    unlockFactIds: [...beat.unlockFactIds],
  }));

  const activeBeat = statuses.find((beat) => beat.required && !beat.reached) ?? statuses.find((beat) => !beat.reached) ?? null;

  const reachedRequiredNew = newlyReached.some((id) => scene.beats.find((b) => b.id === id)?.required);
  if (newlyReached.length > 0 && (reachedRequiredNew || activeBeat === null)) {
    turnsSinceProgress = 0;
  }

  const activeDef = activeBeat ? scene.beats.find((beat) => beat.id === activeBeat.id) : undefined;
  const stall = activeDef && activeDef.required && !activeBeat?.reached && activeDef.stallTurns !== null && turnsSinceProgress >= activeDef.stallTurns && activeDef.stallNpcAction.trim().length > 0
    ? {
        beatId: activeDef.id,
        summary: activeDef.summary,
        turnsSinceProgress,
        stallTurns: activeDef.stallTurns,
        npcAction: activeDef.stallNpcAction,
        npcId: activeDef.stallNpcId ?? null,
      }
    : null;

  // Facts gated by unreached beats are hidden from prompt/fact exposure.
  const gatedFactIds = new Set<string>();
  for (const beat of scene.beats) {
    if (reached.has(beat.id)) continue;
    for (const factId of beat.unlockFactIds) gatedFactIds.add(factId);
  }

  return {
    progress: {
      sceneId: scene.id,
      reachedBeatIds: scene.beats.filter((beat) => reached.has(beat.id)).map((beat) => beat.id),
      establishedFactIds: [...established],
      turnsSinceProgress,
    },
    statuses,
    activeBeat,
    stall,
    gatedFactIds,
    protectedFacts: (signals.facts ?? []).filter((fact) => gatedFactIds.has(fact.id)),
  };
}

export function advanceBeatProgressAfterTurn(progress: SceneBeatProgress, hadNewRequiredProgress: boolean): SceneBeatProgress {
  return {
    ...progress,
    turnsSinceProgress: hadNewRequiredProgress ? 0 : progress.turnsSinceProgress + 1,
  };
}

export function mergeBeatProgress(campaign: Campaign, next: SceneBeatProgress): Campaign {
  const others = campaign.beatProgress.filter((entry) => entry.sceneId !== next.sceneId);
  return { ...campaign, beatProgress: [...others, next] };
}

export function publicFactsForScene(scene: Scene, npcs: Npc[], facts: Fact[], campaign: Campaign | null): { facts: Fact[]; protectedFacts: Fact[]; beatState: SceneBeatState } {
  const beatState = evaluateSceneBeats(scene, npcs, campaign, { facts });
  const referenced = new Set<string>();
  for (const npc of npcs) {
    for (const entry of npc.knowledge) referenced.add(entry.factId);
  }
  const unlocked = new Set<string>();
  for (const beat of scene.beats) {
    if (!beatState.progress.reachedBeatIds.includes(beat.id)) continue;
    for (const factId of beat.unlockFactIds) unlocked.add(factId);
  }
  const established = new Set(beatState.progress.establishedFactIds);
  const visible = facts.filter(
    (fact) =>
      !beatState.gatedFactIds.has(fact.id) &&
      (referenced.has(fact.id) || unlocked.has(fact.id) || established.has(fact.id)),
  );
  const protectedFacts = facts.filter((fact) => beatState.gatedFactIds.has(fact.id));
  return { facts: visible, protectedFacts, beatState };
}
