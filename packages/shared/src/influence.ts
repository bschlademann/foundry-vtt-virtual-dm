import { z } from "zod";

import { DispositionSchema, type Disposition } from "./domain";

/**
 * Deterministic 5e-style social influence classification (MVP).
 *
 * The model may propose a classification, but the server recomputes it from
 * the NPC's persistent disposition and the risk of the request. No dice and no
 * extra LLM call happen here; only `hesitant` leads to a check offer.
 */

export const InfluenceFeasibilitySchema = z.enum(["willing", "hesitant", "unwilling"]);
export type InfluenceFeasibility = z.infer<typeof InfluenceFeasibilitySchema>;

export const InfluenceRiskSchema = z.enum(["none", "minor", "significant"]);
export type InfluenceRisk = z.infer<typeof InfluenceRiskSchema>;

/** Social skill keys from the wire protocol that can back an influence check. */
export const InfluenceInteractionSchema = z.enum(["per", "dec", "itm", "prf", "ani"]);
export type InfluenceInteraction = z.infer<typeof InfluenceInteractionSchema>;

export const InfluenceProposalSchema = z.object({
  npcId: z.string().min(1).max(128),
  interaction: InfluenceInteractionSchema,
  feasibility: InfluenceFeasibilitySchema,
  risk: InfluenceRiskSchema,
  reason: z.string().max(200).optional(),
});
export type InfluenceProposal = z.infer<typeof InfluenceProposalSchema>;

export interface InfluenceResolution {
  feasibility: InfluenceFeasibility;
  /** Only set for `hesitant`: the canonical DC band for this request. */
  dc: number | null;
}

const MATRIX: Record<Disposition, Record<InfluenceRisk, InfluenceResolution>> = {
  friendly: {
    none: { feasibility: "willing", dc: null },
    minor: { feasibility: "hesitant", dc: 10 },
    significant: { feasibility: "hesitant", dc: 20 },
  },
  indifferent: {
    none: { feasibility: "hesitant", dc: 10 },
    minor: { feasibility: "hesitant", dc: 20 },
    significant: { feasibility: "unwilling", dc: null },
  },
  hostile: {
    none: { feasibility: "hesitant", dc: 10 },
    minor: { feasibility: "unwilling", dc: null },
    significant: { feasibility: "unwilling", dc: null },
  },
};

/** Resolve a social request using the canonical disposition/risk matrix. */
export function resolveInfluence(disposition: Disposition, risk: InfluenceRisk): InfluenceResolution {
  return MATRIX[DispositionSchema.parse(disposition)][risk];
}
