import { describe, expect, it } from "vitest";

import type { Campaign, Fact, Npc, Scene } from "@virtual-dm/shared";

import {
  advanceBeatProgressAfterTurn,
  evaluateSceneBeats,
  publicFactsForScene,
  redactProtectedText,
} from "./beats";

function makeNpc(knowledge: Npc["knowledge"] = []): Npc {
  return {
    id: "npc1",
    name: "NPC 1",
    img: null,
    foundryActorId: null,
    ogas: { occupation: "", goal: "", attitude: "", stake: "" },
    description: "",
    secrets: [],
    locationId: null,
    present: true,
    knowledge,
    relationships: [],
  };
}

const facts: Fact[] = [
  { id: "public", text: "Public fact", truth: true, secret: false },
  { id: "gated", text: "Gated secret about the broken clock", truth: true, secret: true },
];

const scene: Scene = {
  id: "s1",
  name: "Scene",
  location: "",
  objective: "",
  mood: "",
  description: "",
  presentNpcIds: ["npc1"],
  secrets: [],
  beats: [
    {
      id: "find-clue",
      summary: "Find clue",
      required: true,
      trigger: { type: "player_action", phrases: ["look behind the clock"] },
      unlockFactIds: ["gated"],
      stallTurns: 2,
      stallNpcAction: "Hint toward the clue.",
      stallNpcId: "npc1",
    },
  ],
  ended: false,
};

const campaign: Campaign = {
  schemaVersion: 1,
  id: "c",
  name: "C",
  system: "dnd5e",
  systemVersion: "5.x",
  foundryVersion: "14.371",
  currentSceneId: "s1",
  beatProgress: [],
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("evaluateSceneBeats", () => {
  it("gates facts until the player action is observed, not until an NPC knows them", () => {
    const before = publicFactsForScene(scene, [makeNpc()], facts, campaign);
    expect(before.beatState.activeBeat?.id).toBe("find-clue");
    expect(before.beatState.gatedFactIds.has("gated")).toBe(true);
    expect(before.facts.map((fact) => fact.id)).toEqual([]);
    expect(before.beatState.stall).toBeNull();

    const npcAlreadyKnows = makeNpc([
      { npcId: "npc1", factId: "public", state: "knows" },
      { npcId: "npc1", factId: "gated", state: "knows" },
    ]);
    const stillBefore = publicFactsForScene(scene, [npcAlreadyKnows], facts, campaign);
    expect(stillBefore.beatState.gatedFactIds.has("gated")).toBe(true);
    expect(stillBefore.beatState.activeBeat?.id).toBe("find-clue");

    const after = evaluateSceneBeats(scene, [npcAlreadyKnows], campaign, {
      facts,
      playerAction: "I look behind the clock.",
    });
    expect(after.gatedFactIds.has("gated")).toBe(false);
    expect(after.activeBeat).toBeNull();
    expect(after.protectedFacts).toEqual([]);
  });

  it("reports a stall only after the authored threshold", () => {
    const progressed: Campaign = {
      ...campaign,
      beatProgress: [{ sceneId: "s1", reachedBeatIds: [], establishedFactIds: [], turnsSinceProgress: 2 }],
    };
    const stalled = evaluateSceneBeats(scene, [makeNpc()], progressed);
    expect(stalled.stall?.beatId).toBe("find-clue");
    expect(stalled.stall?.npcAction).toContain("Hint");
  });

  it("accepts manual beats only when explicitly proposed", () => {
    const manualScene: Scene = {
      ...scene,
      beats: [
        {
          id: "story-beat",
          summary: "Story beat",
          required: true,
          trigger: { type: "manual" },
          unlockFactIds: [],
          stallTurns: null,
          stallNpcAction: "",
          stallNpcId: null,
        },
      ],
    };
    const withoutProposal = evaluateSceneBeats(manualScene, [makeNpc()], campaign);
    expect(withoutProposal.statuses[0]?.reached).toBe(false);

    const withProposal = evaluateSceneBeats(manualScene, [makeNpc()], campaign, {
      proposedBeatIds: ["story-beat"],
      publicText: "They finally confront the truth.",
    });
    expect(withProposal.statuses[0]?.reached).toBe(true);
  });

  it("establishes fact_known beats only from public fact text", () => {
    const factScene: Scene = {
      ...scene,
      beats: [
        {
          id: "public-known",
          summary: "Public fact known",
          required: true,
          trigger: { type: "fact_known", factId: "public" },
          unlockFactIds: ["gated"],
          stallTurns: null,
          stallNpcAction: "",
          stallNpcId: null,
        },
      ],
    };
    const hidden = evaluateSceneBeats(factScene, [makeNpc([{ npcId: "npc1", factId: "public", state: "knows" }])], campaign);
    expect(hidden.statuses[0]?.reached).toBe(false);

    const publicKnown = evaluateSceneBeats(factScene, [makeNpc()], campaign, {
      establishedFactIds: ["public"],
    });
    expect(publicKnown.statuses[0]?.reached).toBe(true);
    expect(publicKnown.progress.establishedFactIds).toContain("public");
  });

  it("redacts protected fact text from premature output", () => {
    expect(
      redactProtectedText("He found a gated secret about the broken clock!", [
        { id: "gated", text: "gated secret about the broken clock", truth: true, secret: true },
      ]),
    ).toContain("[…]");
  });
});

describe("advanceBeatProgressAfterTurn", () => {
  it("resets counter on required progress and increments otherwise", () => {
    expect(
      advanceBeatProgressAfterTurn(
        { sceneId: "s1", reachedBeatIds: [], establishedFactIds: [], turnsSinceProgress: 3 },
        true,
      ).turnsSinceProgress,
    ).toBe(0);
    expect(
      advanceBeatProgressAfterTurn(
        { sceneId: "s1", reachedBeatIds: [], establishedFactIds: [], turnsSinceProgress: 3 },
        false,
      ).turnsSinceProgress,
    ).toBe(4);
  });
});
