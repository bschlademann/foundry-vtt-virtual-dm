import { describe, expect, it } from "vitest";

import { InfluenceProposalSchema, resolveInfluence } from "./influence";

describe("resolveInfluence", () => {
  it("makes low-risk requests to a friendly NPC automatic", () => {
    expect(resolveInfluence("friendly", "none")).toEqual({ feasibility: "willing", dc: null });
  });

  it("offers a check only for hesitant requests and uses the canonical DC band", () => {
    expect(resolveInfluence("friendly", "minor")).toEqual({ feasibility: "hesitant", dc: 15 });
    expect(resolveInfluence("friendly", "significant")).toEqual({ feasibility: "hesitant", dc: 20 });
    expect(resolveInfluence("indifferent", "none")).toEqual({ feasibility: "hesitant", dc: 15 });
    expect(resolveInfluence("indifferent", "minor")).toEqual({ feasibility: "hesitant", dc: 20 });
    expect(resolveInfluence("hostile", "none")).toEqual({ feasibility: "hesitant", dc: 20 });
  });

  it("refuses unreasonable requests without offering a forced roll", () => {
    expect(resolveInfluence("indifferent", "significant")).toEqual({
      feasibility: "unwilling",
      dc: null,
    });
    expect(resolveInfluence("hostile", "minor")).toEqual({ feasibility: "unwilling", dc: null });
    expect(resolveInfluence("hostile", "significant")).toEqual({
      feasibility: "unwilling",
      dc: null,
    });
  });
});

describe("InfluenceProposalSchema", () => {
  it("accepts a model proposal using wire-protocol skill keys", () => {
    const proposal = InfluenceProposalSchema.parse({
      npcId: "brok",
      interaction: "per",
      feasibility: "hesitant",
      risk: "minor",
      reason: "Frage nach der Karawane",
    });

    expect(proposal.interaction).toBe("per");
    expect(proposal.risk).toBe("minor");
  });

  it("rejects free-form skills and unknown risk levels", () => {
    expect(
      InfluenceProposalSchema.safeParse({
        npcId: "brok",
        interaction: "persuasion",
        feasibility: "hesitant",
        risk: "minor",
      }).success,
    ).toBe(false);
    expect(
      InfluenceProposalSchema.safeParse({
        npcId: "brok",
        interaction: "per",
        feasibility: "hesitant",
        risk: "extreme",
      }).success,
    ).toBe(false);
  });
});
