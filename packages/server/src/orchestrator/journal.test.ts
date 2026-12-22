import type { AdventurePublicRelationInput, Npc, NpcProfile, Quest, Scene } from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import {
  applyJournal,
  applyPlayerJournalEdit,
  buildKnownNpcs,
  completeQuestsFromKnownFacts,
  seedAdventureRelations,
  touchEncounters,
} from "./journal";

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
  beats: [],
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
    protectedFactTexts: [] as string[],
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
        name: "Brok",
        occupation: "",
        appearance: "Erste Beschreibung",
        aliases: [],
        firstSeen: null,
        lastSeen: null,
        knowledge: [],
        questIds: [],
        questSources: {},
        relations: [],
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

  it("rejects public journal text that repeats a beat-protected fact", () => {
    const profiles: NpcProfile[] = [];
    const ctx = context(profiles);
    ctx.publicText =
      "Brok berichtet: Die Karawane wurde vom Zwerg selbst verraten. Das ist öffentlich.";
    ctx.protectedFactTexts = ["Der Zwerg hat die Karawane selbst verraten."];

    const result = applyJournal(
      {
        profiles: [
          {
            npcId: "brok",
            knowledge: ["Die Karawane wurde vom Zwerg selbst verraten"],
          },
        ],
      },
      ctx,
    );

    expect(profiles[0]?.knowledge).toEqual([]);
    expect(result.warnings.join(" ")).toContain("protected");
  });
});

describe("public relations", () => {
  it("accepts public relation labels and creates a stub for an unmentioned target", () => {
    const profiles: NpcProfile[] = [];
    const ctx = context(profiles);
    ctx.publicText =
      "Brok misstraut Vael. Vael ist der Spitzel der Karawane.";
    ctx.npcs = [
      npc,
      {
        ...npc,
        id: "vael",
        name: "Vael",
        present: false,
      },
    ];
    const result = applyJournal(
      {
        profiles: [
          {
            npcId: "brok",
            relations: [
              { targetNpcId: "vael", targetName: "Vael", label: "misstraut", attitude: "suspicious" },
            ],
          },
        ],
      },
      ctx,
    );

    expect(result.changedProfileIds).toContain("brok");
    expect(result.changedProfileIds).toContain("vael");
    expect(profiles.find((p) => p.npcId === "brok")?.relations[0]).toMatchObject({
      targetNpcId: "vael",
      label: "misstraut",
      attitude: "suspicious",
    });
    const stub = profiles.find((p) => p.npcId === "vael");
    expect(stub).toMatchObject({ npcId: "vael", name: "Vael" });
    expect(stub?.firstSeen).toBeNull();
    expect(stub?.lastSeen).toBeNull();
    expect(stub?.knowledge).toEqual([]);
    expect(stub?.appearance).toBe("");
    expect(stub?.occupation).toBe("");
  });

  it("drops non-public labels and invented target ids", () => {
    const profiles: NpcProfile[] = [];
    const ctx = context();
    ctx.publicText = "Brok misstraut Vael und dem erfundenen Schatten.";
    const result = applyJournal(
      {
        profiles: [
          {
            npcId: "brok",
            relations: [
              { targetNpcId: "vael", targetName: "Vael", label: "hat heimlich verraten" },
              { targetNpcId: "schatten", targetName: "der erfundene Schatten", label: "misstraut" },
            ],
          },
        ],
      },
      ctx,
    );

    expect(result.changedProfileIds).toEqual([]);
    expect(profiles).toEqual([]);
    expect(result.warnings.join(" ")).toContain("not an adventure NPC");
  });

  it("deduplicates repeated labels", () => {
    const profiles: NpcProfile[] = [];
    const ctx = context(profiles);
    ctx.publicText = "Brok misstraut Vael.";
    ctx.npcs = [npc, { ...npc, id: "vael", name: "Vael", present: false }];
    applyJournal(
      {
        profiles: [
          {
            npcId: "brok",
            relations: [
              { targetNpcId: "vael", targetName: "Vael", label: "misstraut" },
              { targetNpcId: "vael", targetName: "Vael", label: "misstraut" },
            ],
          },
        ],
      },
      ctx,
    );

    expect(profiles.find((p) => p.npcId === "brok")?.relations).toHaveLength(1);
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
        name: "Brok",
        occupation: "",
        appearance: "Kräftiger Zwerg",
        aliases: ["der Zwerg am Wandtisch"],
        firstSeen: { sceneId: "taverne", at: now().toISOString(), turnId },
        lastSeen: { sceneId: "taverne", at: now().toISOString(), turnId },
        knowledge: [
          { text: "Brok bewacht die Karawane", sceneId: "taverne", at: now().toISOString(), turnId, source: "dm" },
        ],
        questIds: ["q-karawane"],
        questSources: { "q-karawane": "dm" },
        relations: [],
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

  it("adds only the supplied client's private note", () => {
    const profiles: NpcProfile[] = [
      {
        npcId: "brok",
        name: "Brok",
        occupation: "",
        appearance: "",
        aliases: [],
        firstSeen: null,
        lastSeen: null,
        knowledge: [],
        questIds: [],
        questSources: {},
        relations: [],
      },
    ];

    const publicMessage = buildKnownNpcs([npc], profiles, [], [scene]);
    const privateMessage = buildKnownNpcs([npc], profiles, [], [scene], new Map([["brok", "Meine Notiz"]]));

    expect(publicMessage.npcs[0]?.playerNote).toBe("");
    expect(privateMessage.npcs[0]?.playerNote).toBe("Meine Notiz");
  });
});


describe("seedAdventureRelations", () => {
  const vael: Npc = { ...npc, id: "vael", name: "Vael", secrets: ["geheim"] };

  it("seeds public starting relations idempotently and resolves pc to the active id", () => {
    const profiles: NpcProfile[] = [];
    const relations: AdventurePublicRelationInput[] = [
      { from: "brok", to: "pc", label: "misstraut dem Fremden", attitude: "suspicious" },
      { from: "brok", to: "vael", label: "arbeitet mit ihm", attitude: "friendly" },
    ];

    const first = seedAdventureRelations(relations, [npc, vael], profiles, { id: "pc-ActorAelin00001", name: "Aelin" }, now);
    const second = seedAdventureRelations(relations, [npc, vael], profiles, { id: "pc-ActorAelin00001", name: "Aelin" }, now);

    expect(first).toContain("brok");
    expect(second).toEqual([]);
    const brok = profiles.find((entry) => entry.npcId === "brok");
    expect(brok?.relations).toHaveLength(2);
    expect(brok?.relations[0]).toMatchObject({ targetNpcId: "pc-ActorAelin00001", source: "adventure" });
    expect(brok?.relations[1]).toMatchObject({ targetNpcId: "vael", source: "adventure" });
    expect(JSON.stringify(profiles)).not.toContain("geheim");
  });

  it("ignores unknown or non-public entries", () => {
    const profiles: NpcProfile[] = [];
    const changed = seedAdventureRelations(
      [
        { from: "ghost", to: "pc", label: "erfunden", attitude: "neutral", public: true },
        { from: "brok", to: "ghost", label: "erfunden", attitude: "neutral", public: true },
        { from: "brok", to: "pc", label: "geheim", attitude: "neutral", public: false } as unknown as AdventurePublicRelationInput,
      ],
      [npc],
      profiles,
      { id: "pc-ActorAelin00001", name: "Aelin" },
      now,
    );
    expect(changed).toEqual([]);
    expect(profiles).toEqual([]);
  });
});

describe("applyPlayerJournalEdit", () => {
  const quests: Quest[] = [
    { id: "q1", title: "Karawane", status: "active", summary: "", npcIds: [], sceneId: null, targetFactId: null },
  ];

  it("preserves adventure/DM provenance and only replaces player-owned entries", () => {
    const profile: NpcProfile = {
      npcId: "brok",
      name: "Brok",
      occupation: "",
      appearance: "",
      aliases: [],
      firstSeen: null,
      lastSeen: null,
      knowledge: [
        { text: "Aus dem Abenteuer", sceneId: null, at: now().toISOString(), turnId: null, source: "adventure" },
        { text: "Alte Notiz", sceneId: null, at: now().toISOString(), turnId: null, source: "player" },
      ],
      questIds: ["q1"],
      questSources: { q1: "dm" },
      relations: [
        { targetNpcId: "pc-1", label: "Oma", attitude: "friendly", sceneId: null, at: now().toISOString(), turnId: null, source: "adventure" },
      ],
    };

    applyPlayerJournalEdit(
      {
        type: "updateNpcJournal",
        npcId: "brok",
        relations: [{ targetNpcId: "vael", label: "misstraut ihm", attitude: "suspicious" }],
        knowledge: ["Neue Beobachtung"],
        questIds: ["q1", "q-unknown"],
      },
      { npcs: [npc, { ...npc, id: "vael" }], profiles: [profile], quests, pcId: "pc-1" },
    );

    expect(profile.knowledge.map((entry) => [entry.text, entry.source])).toEqual([
      ["Aus dem Abenteuer", "adventure"],
      ["Neue Beobachtung", "player"],
    ]);
    expect(profile.relations.map((entry) => [entry.label, entry.source])).toEqual([
      ["Oma", "adventure"],
      ["misstraut ihm", "player"],
    ]);
    expect(profile.questIds).toEqual(["q1"]);
    expect(profile.questSources).toEqual({ q1: "dm" });
  });

  it("ignores invalid target ids, blank text and unknown quests", () => {
    const profile: NpcProfile = {
      npcId: "brok",
      name: "Brok",
      occupation: "",
      appearance: "",
      aliases: [],
      firstSeen: null,
      lastSeen: null,
      knowledge: [],
      questIds: [],
      questSources: {},
      relations: [],
    };

    applyPlayerJournalEdit(
      {
        type: "updateNpcJournal",
        npcId: "brok",
        relations: [{ targetNpcId: "ghost", label: "erfunden", attitude: "neutral" }],
        knowledge: ["   "],
        questIds: ["q-unknown"],
      },
      { npcs: [npc], profiles: [profile], quests, pcId: "pc-1" },
    );

    expect(profile.relations).toEqual([]);
    expect(profile.knowledge).toEqual([]);
    expect(profile.questIds).toEqual([]);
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

    const changed = completeQuestsFromKnownFacts(quests, npcs, new Set(["f1"]));

    expect(changed).toEqual(["q1"]);
    expect(quests[0]?.status).toBe("completed");
    expect(quests[1]?.status).toBe("active");
  });
});
