import type { AdventureLocation, AdventureLocationExit, Fact, SkillKey } from "@virtual-dm/shared";

/**
 * Server-owned Exploration Light (§16 Stufe 1).
 *
 * The model never decides DCs, exits or hidden facts; it only narrates an
 * attempt. The server resolves movement/search against the authored location
 * graph and only reveals hidden facts after a successful Foundry roll.
 */

export interface ExplorationIntent {
  type: "move" | "search";
  locationId: string;
  /** Destination for `move`. */
  targetLocationId?: string;
  /** Hidden fact id for `search`; never sent to the player before success. */
  factId?: string;
  skill: SkillKey;
  dc: number;
  reason: string;
}

export interface ExplorationOutcome {
  movedTo: string | null;
  discoveredFactIds: string[];
  revealedFacts: Fact[];
  changedLocationIds: string[];
}

/** Each failed search lowers the next search DC by 2, up to 6 (§16 Stufe 2). */
export const CLOCK_DC_STEP = 2;
export const CLOCK_MAX_PROGRESS = 3;
export const CLOCK_MIN_DC = 5;

/** Spoiler-safe investigation-clock progress for a location (0..3). */
export function clockProgress(failures: number): number {
  return Math.min(Math.max(failures, 0), CLOCK_MAX_PROGRESS);
}

/** Investigation clock turns repeated failed searches into progress, not a dead end. */
export function clockAdjustedDc(baseDc: number, failures: number): number {
  return Math.max(CLOCK_MIN_DC, baseDc - clockProgress(failures) * CLOCK_DC_STEP);
}

const STRONG_SEARCH_VERBS =
  /(durchsuch|durchsuche|untersuch|untersuche|umsehen|umseh|umschau|umschauen|späh|spähe|stöber|stöbere)/i;
const WEAK_SEARCH_VERBS = /(?:^|\s)(such|suche|nachsehen|nachschauen)(?:\s|$)/i;
const MOVEMENT_VERBS =
  /(geh|gehe|geht|betret|betrete|lauf|laufe|folg|folge|überquer|überquere|steig|steige|zum|zur|nach\s)/i;

/** Exits currently available to the player (no unreached fact requirements). */
export function availableExits(
  location: AdventureLocation,
  establishedFactIds: ReadonlySet<string>,
): AdventureLocationExit[] {
  return location.exits.filter(
    (exit) => exit.requiresFactId === undefined || establishedFactIds.has(exit.requiresFactId),
  );
}

/** Hidden facts that are neither discovered nor protected by an unreached beat. */
export function availableHiddenFacts(
  location: AdventureLocation,
  gatedFactIds: ReadonlySet<string> = new Set(),
): AdventureLocation["hiddenFacts"] {
  const discovered = new Set(location.discovered);
  return location.hiddenFacts.filter(
    (entry) => !discovered.has(entry.factId) && !gatedFactIds.has(entry.factId),
  );
}

/**
 * Resolve a player action to a deterministic exploration check.
 * Returns null when the action is not a movement/search at the current location.
 */
export function detectExplorationIntent(
  actionText: string,
  locations: readonly AdventureLocation[],
  currentLocationId: string | null | undefined,
  establishedFactIds: ReadonlySet<string>,
  gatedFactIds: ReadonlySet<string> = new Set(),
  presentNpcNames: readonly string[] = [],
  failedSearches: number = 0,
): ExplorationIntent | null {
  if (currentLocationId == null) return null;
  const location = locations.find((candidate) => candidate.id === currentLocationId);
  if (location === undefined) return null;

  const needle = actionText.toLocaleLowerCase("de");
  const byId = new Map(locations.map((candidate) => [candidate.id, candidate]));
  const hidden = availableHiddenFacts(location, gatedFactIds);
  const mentionsPresentNpc = presentNpcNames.some(
    (name) => name.length >= 3 && needle.includes(name.toLocaleLowerCase("de")),
  );
  const isSearch =
    STRONG_SEARCH_VERBS.test(needle) ||
    (WEAK_SEARCH_VERBS.test(needle) && !mentionsPresentNpc);

  // Search takes precedence unless the action explicitly moves to an exit.
  const candidates: Array<{ exit: AdventureLocationExit; phrase: string }> = [];
  for (const exit of availableExits(location, establishedFactIds)) {
    const target = byId.get(exit.to);
    if (exit.label !== undefined) candidates.push({ exit, phrase: exit.label });
    if (target !== undefined) candidates.push({ exit, phrase: target.name });
  }
  candidates.sort((a, b) => b.phrase.length - a.phrase.length);
  const matchedExit = candidates.find(
    (candidate) =>
      candidate.phrase.length >= 3 && needle.includes(candidate.phrase.toLocaleLowerCase("de")),
  );
  const explicitMove = matchedExit !== undefined && MOVEMENT_VERBS.test(needle);

  if (matchedExit !== undefined && (!isSearch || explicitMove)) {
    const exit = matchedExit.exit;
    return {
      type: "move",
      locationId: location.id,
      targetLocationId: exit.to,
      skill: "per",
      dc: exit.dc ?? location.searchDc ?? 10,
      reason: `Weg zu ${byId.get(exit.to)?.name ?? exit.to} finden`,
    };
  }

  // Never mention hidden fact ids or texts in the check reason.
  if (isSearch && hidden.length > 0) {
    const pick = hidden[0]!;
    return {
      type: "search",
      locationId: location.id,
      factId: pick.factId,
      skill: pick.skill,
      dc: clockAdjustedDc(pick.searchDc, failedSearches),
      reason: `Nach Hinweisen in ${location.name} suchen`,
    };
  }
  return null;
}

/**
 * Apply a successful exploration check. Only called after a real Foundry roll.
 */
export function applyExplorationSuccess(
  intent: ExplorationIntent,
  locations: AdventureLocation[],
  facts: readonly Fact[],
  context: {
    establishedFactIds?: ReadonlySet<string>;
    gatedFactIds?: ReadonlySet<string>;
  } = {},
): ExplorationOutcome {
  const result: ExplorationOutcome = {
    movedTo: null,
    discoveredFactIds: [],
    revealedFacts: [],
    changedLocationIds: [],
  };
  const location = locations.find((candidate) => candidate.id === intent.locationId);
  if (location === undefined) return result;

  if (intent.type === "move") {
    const exit = availableExits(location, context.establishedFactIds ?? new Set()).find(
      (candidate) => candidate.to === intent.targetLocationId,
    );
    if (exit === undefined || !locations.some((candidate) => candidate.id === exit.to)) {
      return result;
    }
    result.movedTo = exit.to;
    return result;
  }

  if (intent.factId === undefined || context.gatedFactIds?.has(intent.factId)) return result;
  if (location.discovered.includes(intent.factId)) return result;
  const hidden = location.hiddenFacts.find((entry) => entry.factId === intent.factId);
  if (hidden === undefined) return result;
  const fact = facts.find((candidate) => candidate.id === hidden.factId);
  if (fact === undefined) return result;

  location.discovered = [...location.discovered, intent.factId];
  result.discoveredFactIds = [intent.factId];
  result.revealedFacts = [fact];
  result.changedLocationIds = [location.id];
  return result;
}
