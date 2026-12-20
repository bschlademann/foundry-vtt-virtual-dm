import type { Npc, NpcProfile, Quest, Scene } from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import { applyJournal, buildKnownNpcs, completeQuestsFromKnownFacts, touchEncounters } from "./journal";

const now = () => new Date("2026-12-19T18:20:00.000Z");
const turnId = "turn_test";

const npc: Npc = {
  id: "brok",
  name: "Brok",
  img: null,
  foundryActorId: null,
  ogas: { occupation: "Söldner", goal: "", attitude: "", stake: "" },
  description: "",
  secrets: ["Hat die Karawane selbst verraten."],
  locationId: "taverne",
  present: true,
  knowledge: [],
  relationships: [],
};

const scene: Scene = {
  id: "taverne",
  name: "Taverne",
  location: "",
  objective: "",
  mood: "",
  description: "",
  presentNpcIds: ["brok"],
  secrets: ["Vael ist ein Spitzel."],
  ended: false,
};

function context(profiles: NpcProfile[] = [], quests: Quest[] = []) {
  return {
    npcs: [npc],
    profiles,
    quests,
    scene,
    publicText:
      "Kräftiger Zwerg mit wettergegerbtem Gesicht sitzt am Wandtisch. " +
      "Brok bewacht die Karawane und ist der Zwerg am Wandtisch. " +
      "Wohin fuhr die Karawane? Das Ziel der Karawane herausfinden.",
    turnId,
    now,
  };
}

describe("applyJournal", () => {
  it("accepts only public proposal text and links valid quests", () => {
    const profiles: NpcProfile[] = [];
    const quests: Quest[] = [];
    const result = applyJournal(
      {
        quests: [
          {
            id: "q-karawane",
            title: "Wohin fuhr die Karawane?",
            status: "open",
            summary: "Das Ziel der Karawane herausfinden.",
            npcIds: ["brok"],
            sceneId: "taverne",
          },
        ],
        profiles: [
          {
            npcId: "brok",
            appearance: "Kräftiger Zwerg mit wettergegerbtem Gesicht",
            aliases: ["der Zwerg am Wandtisch", "der Verräter"],
            knowledge: ["Brok bewacht die Karawane", "Er hat die Karawane verraten"],
            questIds: ["q-karawane", "q-geheim"],
          },
        ],
      },
      context(profiles, quests),
    );

    expect(result.changedProfileIds).toEqual(["brok"]);
    expect(result.changedQuestIds).toEqual(["q-karawane"]);
    expect(profiles[0]).toMatchObject({
      npcId: "brok",
      aliases: ["der Zwerg am Wandtisch"],
      questIds: ["q-karawane"],
    });
    expect(profiles[0]?.knowledge.map((entry) => entry.text)).toEqual([
      "Brok bewacht die Karawane",
    ]);
    expect(quests[0]).toMatchObject({ id: "q-karawane", npcIds: ["brok"], sceneId: "taverne" });
    expect(result.warnings).toHaveLength(2);
  });

  it("keeps the existing quest status when no status is proposed", () => {
    const quests: Quest[] = [
      {
        id: "q-karawane",
        title: "Wohin fuhr die Karawane?",
        status: "active",
        summary: "",
        npcIds: [],
        sceneId: null,
        targetFactId: null,
      },
    ];
    const result = applyJournal(
      {
        quests: [{ id: "q-karawane", title: "Wohin fuhr die Karawane?" }],
      },
      context([], quests),
    );

    expect(quests[0]?.status).toBe("active");
    expect(result.changedQuestIds).toEqual([]);
  });

  it("keeps the first description and ignores absent NPCs", () => {
    const profiles: NpcProfile[] = [
      {
        npcId: "brok",
        appearance: "Erste Beschreibung",
        aliases: [],
        firstSeen: null,
        lastSeen: null,
        knowledge: [],
        questIds: [],
      },
    ];
    const result = applyJournal(
      {
        profiles: [
          { npcId: "brok", appearance: "Kräftiger Zwerg mit wettergegerbtem Gesicht" },
          { npcId: "geist", appearance: "Unbekannt" },
        ],
      },
      context(profiles),
    );

    expect(profiles[0]?.appearance).toBe("Erste Beschreibung");
    expect(result.changedProfileIds).toEqual([]);
    expect(result.warnings).toHaveLength(2);
  });
});

describe("touchEncounters", () => {
  it("records first and last meeting server-side", () => {
    const profiles: NpcProfile[] = [];
    const changed = touchEncounters([npc], profiles, scene, turnId, now);

    expect(changed).toEqual(["brok"]);
    expect(profiles[0]).toMatchObject({
      npcId: "brok",
      firstSeen: { sceneId: "taverne", at: now().toISOString(), turnId },
      lastSeen: { sceneId: "taverne", at: now().toISOString(), turnId },
    });
  });
});

describe("buildKnownNpcs", () => {
  it("exposes only public profile fields and linked quest titles", () => {
    const profiles: NpcProfile[] = [
      {
        npcId: "brok",
        appearance: "Kräftiger Zwerg",
        aliases: ["der Zwerg am Wandtisch"],
        firstSeen: { sceneId: "taverne", at: now().toISOString(), turnId },
        lastSeen: { sceneId: "taverne", at: now().toISOString(), turnId },
        knowledge: [
          { text: "Brok bewacht die Karawane", sceneId: "taverne", at: now().toISOString(), turnId },
        ],
        questIds: ["q-karawane"],
      },
    ];
    const quests: Quest[] = [
      {
        id: "q-karawane",
        title: "Wohin fuhr die Karawane?",
        status: "active",
        summary: "Öffentlich",
        npcIds: ["brok"],
        sceneId: "taverne",
        targetFactId: null,
      },
    ];

    const message = buildKnownNpcs([npc], profiles, quests, [scene]);

    expect(message.type).toBe("knownNpcs");
    expect(message.npcs).toHaveLength(1);
    expect(message.npcs[0]).toMatchObject({
      id: "brok",
      appearance: "Kräftiger Zwerg",
      firstSeenScene: "Taverne",
      quests: [{ id: "q-karawane", title: "Wohin fuhr die Karawane?", status: "active" }],
    });
    expect(JSON.stringify(message)).not.toContain("Hat die Karawane selbst verraten");
    expect(JSON.stringify(message)).not.toContain("Vael ist ein Spitzel");
  });
});


describe("completeQuestsFromKnownFacts", () => {
  it("completes a quest when its target fact is publicly known", () => {
    const quests: Quest[] = [
      { id: "q1", title: "Finde Ziel", status: "active", summary: "", npcIds: [], sceneId: null, targetFactId: "f1" },
      { id: "q2", title: "Andere", status: "active", summary: "", npcIds: [], sceneId: null, targetFactId: "f2" },
    ];
    const npcs: Npc[] = [{
      ...npc,
      knowledge: [{ npcId: "brok", factId: "f1", state: "knows" }],
    }];

    const changed = completeQuestsFromKnownFacts(quests, npcs);

    expect(changed).toEqual(["q1"]);
    expect(quests[0]?.status).toBe("completed");
    expect(quests[1]?.status).toBe("active");
  });
});
