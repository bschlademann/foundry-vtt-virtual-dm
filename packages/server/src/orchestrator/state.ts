import {
  AFFINITY_MAX,
  AFFINITY_MIN,
  clampAffinity,
  type AffinityChange,
  type Fact,
  type KnowledgeChange,
  type Npc,
  type NpcProfile,
  type Quest,
  type RelationshipChange,
  type Scene,
  type TurnStateInput,
} from "@virtual-dm/shared";

import { applyJournal, type JournalContext, type JournalResult } from "./journal";

export interface AppliedState {
  affinity: AffinityChange[];
  knowledge: KnowledgeChange[];
  relationships: RelationshipChange[];
}

export interface ApplyStateResult {
  /** NPCs that were mutated in place (same objects) and should be persisted. */
  changedNpcIds: string[];
  applied: AppliedState;
  /** PC-visible journal changes (M9), already applied in place. */
  journal: JournalResult;
  warnings: string[];
}

export interface ApplyStateContext {
  npcs: Npc[];
  facts: Fact[];
  /** Resolved PC domain id (e.g. "pc-ActorX"); used to validate `toId`. */
  pcId: string;
  scene: Scene;
  /** Public journal state and the public text a proposal may draw from. */
  profiles?: NpcProfile[];
  quests?: Quest[];
  publicText?: string;
  /** Facts actually narrated this turn; only these may become new NPC knowledge. */
  publicFactIds?: ReadonlySet<string>;
  /** Texts gated by unreached beats; journal proposals must not include them. */
  protectedFactTexts?: string[];
  turnId?: string;
  now?: () => Date;
}

interface NpcIndex {
  byId: Map<string, Npc>;
  presentIds: Set<string>;
}

/**
 * Apply validated model-proposed state changes to in-memory NPCs.
 *
 * This is deterministic and defensive: unknown ids, absent NPCs and invalid
 * references are skipped with warnings (never thrown) so a bad proposal cannot
 * break the turn or corrupt state. Values are clamped to schema/domain ranges.
 */
export function applyTurnState(
  proposed: TurnStateInput | null | undefined,
  context: ApplyStateContext,
): ApplyStateResult {
  const journalContext: JournalContext = {
    npcs: context.npcs,
    profiles: context.profiles ?? [],
    quests: context.quests ?? [],
    scene: context.scene,
    publicText: context.publicText ?? "",
    protectedFactTexts: context.protectedFactTexts ?? [],
    turnId: context.turnId ?? "turn-test",
    now: context.now ?? (() => new Date()),
  };

  const result: ApplyStateResult = {
    changedNpcIds: [],
    applied: { affinity: [], knowledge: [], relationships: [] },
    journal: applyJournal(proposed, journalContext),
    warnings: [],
  };
  if (proposed == null) {
    return result;
  }

  const index: NpcIndex = {
    byId: new Map(context.npcs.map((npc) => [npc.id, npc])),
    presentIds: new Set(context.scene.presentNpcIds),
  };
  const factIds = new Set(context.facts.map((fact) => fact.id));
  const publicFactIds = context.publicFactIds ?? new Set<string>();
  const changed = new Set<string>();

  for (const change of proposed.affinity ?? []) {
    const applied = applyAffinityChange(change, context, index, result.warnings);
    if (applied) {
      result.applied.affinity.push(applied);
      changed.add(change.fromId);
    }
  }

  for (const change of proposed.knowledge ?? []) {
    const applied = applyKnowledgeChange(change, context, index, factIds, publicFactIds, result.warnings);
    if (applied) {
      result.applied.knowledge.push(applied);
      changed.add(change.npcId);
    }
  }

  for (const change of proposed.relationships ?? []) {
    const applied = applyRelationshipChange(change, context, index, result.warnings);
    if (applied) {
      result.applied.relationships.push(applied);
      changed.add(change.fromId);
    }
  }

  result.changedNpcIds = [...changed];
  result.warnings.push(...result.journal.warnings);
  return result;
}

function ensurePcRelationship(
  npc: Npc,
  pcId: string,
): Npc["relationships"][number] {
  let edge = npc.relationships.find((rel) => rel.fromId === npc.id && rel.toId === pcId);
  if (!edge) {
    edge = {
      fromId: npc.id,
      toId: pcId,
      disposition: "indifferent",
      affinity: 0,
      kind: "other",
      label: "",
      notes: "",
      history: [],
    };
    npc.relationships.push(edge);
  }
  return edge;
}

function resolveChangeEdge(
  change: { fromId: string; toId: string },
  context: ApplyStateContext,
  index: NpcIndex,
  warnings: string[],
  label: string,
): { from: Npc; edge: Npc["relationships"][number]; targetId: string } | null {
  const from = index.byId.get(change.fromId);
  if (!from || !index.presentIds.has(change.fromId)) {
    warnings.push(`Dropped ${label}: unknown/absent NPC "${change.fromId}".`);
    return null;
  }

  if (change.toId === "pc" || change.toId === context.pcId) {
    return { from, edge: ensurePcRelationship(from, context.pcId), targetId: context.pcId };
  }

  const target = index.byId.get(change.toId);
  if (!target) {
    warnings.push(`Dropped ${label}: unknown target "${change.toId}".`);
    return null;
  }
  if (!index.presentIds.has(change.toId)) {
    warnings.push(`Dropped ${label}: target NPC "${change.toId}" is not present in the scene.`);
    return null;
  }
  const edge = from.relationships.find((relationship) => relationship.toId === change.toId);
  if (!edge) {
    warnings.push(
      `Dropped ${label}: no established relation from "${change.fromId}" to "${change.toId}".`,
    );
    return null;
  }
  return { from, edge, targetId: change.toId };
}

function applyAffinityChange(
  change: AffinityChange,
  context: ApplyStateContext,
  index: NpcIndex,
  warnings: string[],
): AffinityChange | null {
  const resolved = resolveChangeEdge(change, context, index, warnings, "affinity change");
  if (!resolved) return null;

  if (!Number.isFinite(change.delta) || !Number.isInteger(change.delta)) {
    warnings.push(`Dropped affinity change: delta must be an integer.`);
    return null;
  }
  // Guardrail: model may propose at most +/-3 per turn (plan allows small deltas).
  const delta = Math.max(-3, Math.min(3, change.delta));
  if (delta !== change.delta) {
    warnings.push(`Clamped affinity delta ${change.delta} to ${delta} for "${change.fromId}".`);
  }
  if (delta === 0) {
    return null;
  }

  const edge = resolved.edge;
  const before = edge.affinity;
  const after = clampAffinity(before + delta);
  if (after === before) {
    warnings.push(
      `Affinity for "${change.fromId}" already at boundary (${before}); delta ${delta} had no effect.`,
    );
    return null;
  }
  edge.affinity = after;
  edge.history.push({ delta: after - before, reason: change.reason ?? "", at: new Date().toISOString() });
  return { ...change, delta: after - before, toId: resolved.targetId };
}

function applyKnowledgeChange(
  change: KnowledgeChange,
  context: ApplyStateContext,
  index: NpcIndex,
  factIds: Set<string>,
  publicFactIds: ReadonlySet<string>,
  warnings: string[],
): KnowledgeChange | null {
  const npc = index.byId.get(change.npcId);
  if (!npc || !index.presentIds.has(change.npcId)) {
    warnings.push(`Dropped knowledge change: unknown/absent NPC "${change.npcId}".`);
    return null;
  }

  if (!factIds.has(change.factId)) {
    warnings.push(`Dropped knowledge change: unknown fact "${change.factId}".`);
    return null;
  }

  // World facts and DM-side NPC knowledge must not turn into public knowledge.
  // Only a fact actually narrated this turn may update an NPC's knowledge.
  if (!publicFactIds.has(change.factId)) {
    warnings.push(`Dropped knowledge change: fact "${change.factId}" was not publicly established.`);
    return null;
  }

  const existing = npc.knowledge.find((entry) => entry.factId === change.factId);
  if (existing) {
    if (existing.state === change.state) {
      return null;
    }
    existing.state = change.state;
    return change;
  }

  npc.knowledge.push({
    npcId: npc.id,
    factId: change.factId,
    state: change.state,
  });
  return change;
}

function applyRelationshipChange(
  change: RelationshipChange,
  context: ApplyStateContext,
  index: NpcIndex,
  warnings: string[],
): RelationshipChange | null {
  const resolved = resolveChangeEdge(change, context, index, warnings, "relationship change");
  if (!resolved) return null;

  const edge = resolved.edge;
  let changed = false;
  const applied: RelationshipChange = { fromId: resolved.from.id, toId: resolved.targetId };

  if (change.disposition !== undefined && change.disposition !== edge.disposition) {
    edge.disposition = change.disposition;
    applied.disposition = change.disposition;
    changed = true;
  }
  if (typeof change.label === "string") {
    const label = change.label.trim().slice(0, 200);
    if (label !== edge.label) {
      edge.label = label;
      applied.label = label;
      changed = true;
    }
  }
  if (typeof change.notes === "string") {
    const notes = change.notes.trim().slice(0, 2000);
    if (notes !== edge.notes) {
      edge.notes = notes;
      applied.notes = notes;
      changed = true;
    }
  }
  if (!changed) return null;

  const reason = (change.reason ?? "").trim().slice(0, 200);
  if (reason) applied.reason = reason;
  edge.history.push({
    disposition: edge.disposition,
    reason,
    at: new Date().toISOString(),
  });
  return applied;
}
