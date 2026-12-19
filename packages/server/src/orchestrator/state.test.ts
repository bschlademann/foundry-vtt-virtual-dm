import { describe, expect, it } from "vitest";

import type { Fact, Npc, Scene } from "@virtual-dm/shared";

import { applyTurnState } from "./state";

function makeNpc(overrides: Partial<Npc> = {}): Npc {
  return {
    id: "brok",
    name: "Brok",
    img: null,
    foundryActorId: null,
    ogas: { occupation: "", goal: "", attitude: "", stake: "" },
    description: "",
    secrets: [],
    locationId: null,
    present: true,
    knowledge: [],
    relationships: [
      { fromId: "brok", toId: "pc-aelin", affinity: -2, kind: "rivalry", label: "", notes: "", history: [] },
    ],
    ...overrides,
  };
}

const scene: Scene = {
  id: "taverne",
  name: "Taverne",
  location: "",
  objective: "",
  mood: "",
  description: "",
  presentNpcIds: ["brok"],
  secrets: [],
  ended: false,
};

const facts: Fact[] = [
  { id: "karawane-ziel", text: "Die Karawane wollte nach Thornwald.", truth: true, secret: true },
];

describe("applyTurnState", () => {
  it("applies affinity delta and clamps to range", () => {
    const npc = makeNpc();
    const result = applyTurnState(
      { affinity: [{ fromId: "brok", toId: "pc-aelin", delta: -2, reason: "bedroht" }], knowledge: [] },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.affinity).toBe(-4);
    expect(result.applied.affinity).toHaveLength(1);
    expect(result.changedNpcIds).toEqual(["brok"]);
  });

  it("clamps affinity at bounds and warns on no-op", () => {
    const npc = makeNpc({
      relationships: [
        { fromId: "brok", toId: "pc-aelin", affinity: -10, kind: "rivalry", label: "", notes: "", history: [] },
      ],
    });
    const result = applyTurnState(
      { affinity: [{ fromId: "brok", toId: "pc-aelin", delta: -2 }], knowledge: [] },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.affinity).toBe(-10);
    expect(result.applied.affinity).toHaveLength(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("ignores unknown npc / wrong target / unknown fact", () => {
    const npc = makeNpc();
    const result = applyTurnState(
      {
        affinity: [
          { fromId: "ghost", toId: "pc-aelin", delta: 1 },
          { fromId: "brok", toId: "pc-other", delta: 1 },
        ],
        knowledge: [
          { npcId: "brok", factId: "nope", state: "knows" },
        ],
      },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.affinity).toBe(-2);
    expect(npc.knowledge).toHaveLength(0);
    expect(result.applied.affinity).toHaveLength(0);
    expect(result.applied.knowledge).toHaveLength(0);
    expect(result.warnings.length).toBe(3);
  });

  it("updates and adds knowledge", () => {
    const npc = makeNpc({
      knowledge: [{ npcId: "brok", factId: "karawane-ziel", state: "suspects" }],
    });
    const result = applyTurnState(
      { affinity: [], knowledge: [{ npcId: "brok", factId: "karawane-ziel", state: "knows" }] },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.knowledge[0]!.state).toBe("knows");
    expect(result.applied.knowledge).toHaveLength(1);
  });

  it("caps delta per turn to +/-3", () => {
    const npc = makeNpc();
    const result = applyTurnState(
      { affinity: [{ fromId: "brok", toId: "pc-aelin", delta: 9 }], knowledge: [] },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.affinity).toBe(1); // -2 + 3
    expect(result.warnings.some((w) => w.includes("Clamped"))).toBe(true);
  });
});
