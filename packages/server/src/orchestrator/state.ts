import {
  AFFINITY_MAX,
  AFFINITY_MIN,
  clampAffinity,
  type AffinityChange,
  type Fact,
  type KnowledgeChange,
  type Npc,
  type Scene,
  type TurnState,
} from "@virtual-dm/shared";

export interface AppliedState {
  affinity: AffinityChange[];
  knowledge: KnowledgeChange[];
}

export interface ApplyStateResult {
  /** NPCs that were mutated in place (same objects) and should be persisted. */
  changedNpcIds: string[];
  applied: AppliedState;
  warnings: string[];
}

export interface ApplyStateContext {
  npcs: Npc[];
  facts: Fact[];
  /** Resolved PC domain id (e.g. "pc-ActorX"); used to validate `toId`. */
  pcId: string;
  scene: Scene;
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
  proposed: TurnState | null | undefined,
  context: ApplyStateContext,
): ApplyStateResult {
  const result: ApplyStateResult = {
    changedNpcIds: [],
    applied: { affinity: [], knowledge: [] },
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
  const changed = new Set<string>();

  for (const change of proposed.affinity ?? []) {
    const applied = applyAffinityChange(change, context, index, result.warnings);
    if (applied) {
      result.applied.affinity.push(applied);
      changed.add(change.fromId);
    }
  }

  for (const change of proposed.knowledge ?? []) {
    const applied = applyKnowledgeChange(change, context, index, factIds, result.warnings);
    if (applied) {
      result.applied.knowledge.push(applied);
      changed.add(change.npcId);
    }
  }

  result.changedNpcIds = [...changed];
  return result;
}

function applyAffinityChange(
  change: AffinityChange,
  context: ApplyStateContext,
  index: NpcIndex,
  warnings: string[],
): AffinityChange | null {
  const from = index.byId.get(change.fromId);
  if (!from || !index.presentIds.has(change.fromId)) {
    warnings.push(`Dropped affinity change: unknown/absent NPC "${change.fromId}".`);
    return null;
  }

  const toId = change.toId === "pc" ? context.pcId : change.toId;
  if (toId !== context.pcId) {
    // MVP only tracks NPC->PC affinity; other edges are ignored safely.
    if (index.byId.has(toId) || toId.startsWith("pc-")) {
      warnings.push(
        `Dropped affinity change: only NPC->active PC affinity is supported ("${change.fromId}" -> "${change.toId}").`,
      );
    } else {
      warnings.push(`Dropped affinity change: unknown target "${change.toId}".`);
    }
    return null;
  }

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

  const edge = from.relationships.find((rel) => rel.fromId === from.id && rel.toId === context.pcId);
  if (!edge) {
    // No relationship edge exists; create a neutral one so state can evolve.
    from.relationships.push({
      fromId: from.id,
      toId: context.pcId,
      affinity: clampAffinity(delta),
      kind: "other",
      label: "",
      notes: "",
      history: [],
    });
    return { ...change, delta, toId: context.pcId };
  }

  const before = edge.affinity;
  const after = clampAffinity(before + delta);
  if (after === before) {
    warnings.push(
      `Affinity for "${change.fromId}" already at boundary (${before}); delta ${delta} had no effect.`,
    );
    return null;
  }
  edge.affinity = after;
  return { ...change, delta: after - before, toId: context.pcId };
}

function applyKnowledgeChange(
  change: KnowledgeChange,
  context: ApplyStateContext,
  index: NpcIndex,
  factIds: Set<string>,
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

  // Only allow facts the NPC already references or that are known in campaign facts.
  // (Campaign facts are already filtered by collectSceneFacts; this keeps it safe.)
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
