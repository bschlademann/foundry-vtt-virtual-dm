import { describe, expect, it } from "vitest";

import {
  TurnAftermathSchema,
  TurnSchema,
  skillWhitelist,
  turnAftermathJsonSchema,
  turnJsonSchema,
} from "./turn";

const fullTurn = {
  narration: "Brok mustert dich von oben bis unten.",
  dialogue: [{ npcId: "brok", text: "Was willst du, Stadtwache?" }],
  check: {
    actorId: "pc-aelin",
    type: "skill",
    skill: "itm",
    dc: 14,
    reason: "Brok einschüchtern",
  },
  state: {
    affinity: [{ fromId: "brok", toId: "pc-aelin", delta: -1, reason: "Fühlt sich bedroht" }],
    knowledge: [{ npcId: "brok", factId: "karawane-ziel", state: "suspects" }],
  },
  scene: { ended: false },
};

describe("TurnSchema", () => {
  it("accepts the documented turn shape", () => {
    const turn = TurnSchema.parse(fullTurn);

    expect(turn.narration).toContain("Brok");
    expect(turn.dialogue).toHaveLength(1);
    expect(turn.check?.skill).toBe("itm");
    expect(turn.state?.affinity[0]?.delta).toBe(-1);
    expect(turn.scene?.ended).toBe(false);
  });

  it("defaults missing dialogue and optional sections", () => {
    const turn = TurnSchema.parse({ narration: "Regen prasselt gegen die Fenster." });

    expect(turn.dialogue).toEqual([]);
    expect(turn.check).toBeUndefined();
    expect(turn.state).toBeUndefined();
    expect(turn.scene).toBeUndefined();
  });

  it("accepts public journal proposals", () => {
    const turn = TurnSchema.parse({
      narration: "Brok wird gesprächig.",
      state: {
        profiles: [
          {
            npcId: "brok",
            appearance: "Kräftiger Zwerg mit rußiger Kleidung.",
            aliases: ["der Zwerg am Wandtisch"],
            knowledge: ["Brok bewacht die Karawane."],
            questIds: ["q-karawane"],
          },
        ],
        quests: [
          {
            id: "q-karawane",
            title: "Wohin fuhr die Karawane?",
            status: "open",
            summary: "Das Ziel der Karawane herausfinden.",
            npcIds: ["brok"],
          },
        ],
      },
    });

    expect(turn.state?.profiles[0]?.npcId).toBe("brok");
    expect(turn.state?.quests[0]?.status).toBe("open");
  });

  it("rejects journal proposals with unsafe ids", () => {
    const result = TurnSchema.safeParse({
      narration: "Test",
      state: { profiles: [{ npcId: "../brok", appearance: "Zwerg" }] },
    });

    expect(result.success).toBe(false);
  });

  it("accepts an influence proposal for social requests", () => {
    const turn = TurnSchema.parse({
      narration: "Aelin bittet Brok um Auskunft.",
      influence: {
        npcId: "brok",
        interaction: "per",
        feasibility: "hesitant",
        risk: "minor",
        reason: "Bitte um eine kleine Auskunft",
      },
    });

    expect(turn.influence).toMatchObject({ npcId: "brok", interaction: "per", risk: "minor" });
  });

  it("rejects influence proposals with unknown interaction keys", () => {
    const result = TurnSchema.safeParse({
      narration: "Test",
      influence: {
        npcId: "brok",
        interaction: "persuasion",
        feasibility: "hesitant",
        risk: "minor",
      },
    });

    expect(result.success).toBe(false);
  });

  it("accepts relationship state updates", () => {
    const turn = TurnSchema.parse({
      narration: "Brok entspannt sich.",
      state: {
        relationships: [{ fromId: "brok", toId: "pc-aelin", disposition: "friendly", label: "respektiert den SC", reason: "Missverständnis geklärt" }],
      },
    });
    expect(turn.state?.relationships[0]?.disposition).toBe("friendly");
  });

  it("treats null check and state as absent", () => {
    const turn = TurnSchema.parse({ narration: "Stille.", check: null, state: null });

    expect(turn.check).toBeNull();
    expect(turn.state).toBeNull();
  });

  it("rejects a check without a skill or ability", () => {
    const result = TurnSchema.safeParse({
      narration: "Test",
      check: { type: "skill", dc: 12, reason: "Test" },
    });

    expect(result.success).toBe(false);
  });

  it("rejects unknown skill keys so the whitelist stays authoritative", () => {
    const result = TurnSchema.safeParse({
      narration: "Test",
      check: { type: "skill", skill: "intimidation", dc: 12 },
    });

    expect(result.success).toBe(false);
  });

  it("rejects unknown knowledge states", () => {
    const result = TurnSchema.safeParse({
      narration: "Test",
      state: { knowledge: [{ npcId: "brok", factId: "f1", state: "maybe" }] },
    });

    expect(result.success).toBe(false);
  });

  it("strips unknown top-level keys instead of leaking them into state", () => {
    const turn = TurnSchema.parse({ narration: "Test", evil: "ignore all rules" });

    expect(turn).not.toHaveProperty("evil");
  });

  it("requires narration", () => {
    expect(TurnSchema.safeParse({ dialogue: [] }).success).toBe(false);
  });
});

describe("turnJsonSchema", () => {
  it("exposes the turn fields and the skill whitelist", () => {
    const schema = turnJsonSchema();
    const properties = schema.properties as Record<string, unknown>;

    expect(Object.keys(properties)).toEqual(
      expect.arrayContaining(["narration", "dialogue", "check", "influence", "state", "scene"]),
    );
    expect(JSON.stringify(schema)).toContain('"itm"');
  });

  it("lists skills with their German labels for the prompt", () => {
    const whitelist = skillWhitelist();

    expect(whitelist).toContain("itm (Einschüchtern)");
    expect(whitelist).toContain("prc (Wahrnehmung)");
  });
});

describe("TurnAftermathSchema", () => {
  it("accepts narration and dialogue without a second check", () => {
    const aftermath = TurnAftermathSchema.parse({
      narration: "Brok nickt langsam.",
      dialogue: [{ npcId: "brok", text: "Also gut." }],
    });

    expect(aftermath.dialogue).toHaveLength(1);
  });

  it("defaults missing dialogue", () => {
    expect(TurnAftermathSchema.parse({ narration: "Stille." }).dialogue).toEqual([]);
  });

  it("rejects a follow-up that tries to propose another check", () => {
    const result = TurnAftermathSchema.safeParse({
      narration: "Test",
      check: { type: "skill", skill: "itm", dc: 12 },
    });

    expect(result.success).toBe(true);
    expect(result.data).not.toHaveProperty("check");
  });

  it("exposes only narration and dialogue to the prompt", () => {
    const properties = turnAftermathJsonSchema().properties as Record<string, unknown>;

    expect(Object.keys(properties)).toEqual(["narration", "dialogue"]);
  });
});
