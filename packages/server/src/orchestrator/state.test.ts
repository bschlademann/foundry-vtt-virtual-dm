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
      { fromId: "brok", toId: "pc-aelin", disposition: "indifferent", affinity: -2, kind: "rivalry", label: "hält SC für Stadtwache", notes: "", history: [] },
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
  beats: [],
  ended: false,
};

const facts: Fact[] = [
  { id: "karawane-ziel", text: "Die Karawane wollte nach Thornwald.", truth: true, secret: true },
];

describe("applyTurnState", () => {
  it("applies affinity delta and clamps to range", () => {
    const npc = makeNpc();
    const result = applyTurnState(
      { affinity: [{ fromId: "brok", toId: "pc-aelin", delta: -2, reason: "bedroht" }], knowledge: [], relationships: [] },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.affinity).toBe(-4);
    expect(result.applied.affinity).toHaveLength(1);
    expect(result.changedNpcIds).toEqual(["brok"]);
  });

  it("clamps affinity at bounds and warns on no-op", () => {
    const npc = makeNpc({
      relationships: [
        { fromId: "brok", toId: "pc-aelin", disposition: "indifferent", affinity: -10, kind: "rivalry", label: "", notes: "", history: [] },
      ],
    });
    const result = applyTurnState(
      { affinity: [{ fromId: "brok", toId: "pc-aelin", delta: -2 }], knowledge: [], relationships: [] },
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
        relationships: [],
      },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.affinity).toBe(-2);
    expect(npc.knowledge).toHaveLength(0);
    expect(result.applied.affinity).toHaveLength(0);
    expect(result.applied.knowledge).toHaveLength(0);
    expect(result.warnings.length).toBe(3);
  });

  it("updates relationship disposition/label when clarified", () => {
    const npc = makeNpc();
    const result = applyTurnState(
      {
        affinity: [],
        knowledge: [],
        relationships: [
          { fromId: "brok", toId: "pc-aelin", disposition: "friendly", label: "akzeptiert den SC", reason: "Missverständnis geklärt" },
        ],
      },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.disposition).toBe("friendly");
    expect(npc.relationships[0]!.label).toBe("akzeptiert den SC");
    expect(result.applied.relationships).toHaveLength(1);
    expect(npc.relationships[0]!.history.length).toBeGreaterThan(0);
  });

  it("updates knowledge for publicly established facts", () => {
    const npc = makeNpc({
      knowledge: [{ npcId: "brok", factId: "karawane-ziel", state: "suspects" }],
    });
    const result = applyTurnState(
      { affinity: [], knowledge: [{ npcId: "brok", factId: "karawane-ziel", state: "knows" }], relationships: [] },
      {
        npcs: [npc],
        facts,
        pcId: "pc-aelin",
        scene,
        publicFactIds: new Set(["karawane-ziel"]),
      },
    );
    expect(npc.knowledge[0]!.state).toBe("knows");
    expect(result.applied.knowledge).toHaveLength(1);
  });

  it("does not expose non-public world facts as NPC knowledge", () => {
    const npc = makeNpc();
    const result = applyTurnState(
      { affinity: [], knowledge: [{ npcId: "brok", factId: "karawane-ziel", state: "knows" }], relationships: [] },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.knowledge).toHaveLength(0);
    expect(result.applied.knowledge).toHaveLength(0);
    expect(result.warnings.join(" ")).toContain("not publicly established");
  });

  it("caps delta per turn to +/-3", () => {
    const npc = makeNpc();
    const result = applyTurnState(
      { affinity: [{ fromId: "brok", toId: "pc-aelin", delta: 9 }], knowledge: [], relationships: [] },
      { npcs: [npc], facts, pcId: "pc-aelin", scene },
    );
    expect(npc.relationships[0]!.affinity).toBe(1); // -2 + 3
    expect(result.warnings.some((w) => w.includes("Clamped"))).toBe(true);
  });

  it("updates existing relations between present NPCs without inventing new ones", () => {
    const brok = makeNpc({
      relationships: [
        { fromId: "brok", toId: "mara", disposition: "indifferent", affinity: 1, kind: "other", label: "kennt Mara", notes: "", history: [] },
      ],
    });
    const mara = makeNpc({
      id: "mara",
      name: "Mara",
      relationships: [],
    });
    const bothPresent = { ...scene, presentNpcIds: ["brok", "mara"] };
    const result = applyTurnState(
      {
        affinity: [{ fromId: "brok", toId: "mara", delta: -2, reason: "Mara hat eingegriffen" }],
        knowledge: [],
        relationships: [
          { fromId: "brok", toId: "mara", disposition: "hostile", reason: "Mara hat ihn bloßgestellt" },
        ],
      },
      { npcs: [brok, mara], facts, pcId: "pc-aelin", scene: bothPresent },
    );
    const edge = brok.relationships.find((rel) => rel.toId === "mara");
    expect(edge?.affinity).toBe(-1);
    expect(edge?.disposition).toBe("hostile");
    expect(edge?.history.length).toBe(2);
    expect(result.applied.affinity).toHaveLength(1);
    expect(result.applied.relationships).toHaveLength(1);
    expect(result.changedNpcIds).toEqual(["brok"]);
    expect(mara.relationships).toHaveLength(0);
  });

  it("rejects NPC-NPC updates for absent NPCs or unestablished relations", () => {
    const brok = makeNpc();
    const mara = makeNpc({ id: "mara", name: "Mara", relationships: [] });
    const bothPresent = { ...scene, presentNpcIds: ["brok", "mara"] };
    const result = applyTurnState(
      {
        affinity: [
          { fromId: "brok", toId: "mara", delta: -1 },
          { fromId: "brok", toId: "vael", delta: -1 },
        ],
        knowledge: [],
        relationships: [],
      },
      { npcs: [brok, mara], facts, pcId: "pc-aelin", scene: bothPresent },
    );
    expect(result.applied.affinity).toHaveLength(0);
    expect(result.warnings.some((warning) => warning.includes("no established relation"))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes("unknown target"))).toBe(true);
  });
});
