import { readFile } from "node:fs/promises";

import type { KnownNpc, NpcProfile, PcSheet, Quest } from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import { parseAdventure, resolvePcReferences } from "../adventure/parser";
import {
  buildAftermathBriefing,
  buildOocBriefing,
  buildTurnBriefing,
  collectSceneFacts,
  selectRelevantHistory,
  selectRelevantOocNpcs,
  type TurnHistoryEntry,
} from "./context";

const FIXTURE = new URL("../adventure/fixtures/taverne.md", import.meta.url);
const PC_ID = "pc-ActorAelin00001";

const PC_SHEET: PcSheet = {
  name: "Aelin",
  img: null,
  level: 3,
  classes: ["Schurkin"],
  species: "Halbelf",
  hp: { value: 21, max: 24, temp: 0 },
  ac: 15,
  profBonus: 2,
  abilities: { str: 10, dex: 16, con: 12, int: 13, wis: 12, cha: 14 },
  saves: {},
  skills: [{ key: "ste", ability: "dex", total: 7, proficient: 2, passive: null }],
  items: [],
};

async function tavern() {
  const adventure = resolvePcReferences(parseAdventure(await readFile(FIXTURE, "utf8")), PC_ID);
  const scene = adventure.scenes.find((candidate) => candidate.id === "taverne");
  if (scene === undefined) {
    throw new Error("Fixture has no tavern scene");
  }
  const npcs = scene.presentNpcIds
    .map((id) => adventure.npcs.find((npc) => npc.id === id))
    .filter((npc) => npc !== undefined);
  return { adventure, scene, npcs };
}

describe("collectSceneFacts", () => {
  it("keeps only facts a present NPC has a stance on", async () => {
    const { adventure, npcs } = await tavern();

    const facts = collectSceneFacts(npcs, adventure.facts);

    expect(facts.map((fact) => fact.id).sort()).toEqual(["karawane-ziel", "mara-schulden"]);
    expect(collectSceneFacts([], adventure.facts)).toEqual([]);
  });
});

describe("buildTurnBriefing", () => {
  it("resolves the PC relationship and includes OGAS/knowledge but no NPC secrets", async () => {
    const { adventure, scene, npcs } = await tavern();

    const briefing = buildTurnBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts: collectSceneFacts(npcs, adventure.facts),
      pcId: PC_ID,
      pc: PC_SHEET,
      history: [],
      action: "Ich setze mich zu Brok.",
      opening: false,
    });

    expect(briefing).toContain("Der Flüsterwald");
    expect(briefing).toContain("## Brok (id: brok)");
    expect(briefing).toContain(`Disposition to Aelin (${PC_ID}): indifferent; affinity -2 (rivalry)`);
    expect(briefing).toContain(`Disposition to Aelin (${PC_ID}): indifferent; affinity +1 (other)`);
    expect(briefing).toContain("karawane-ziel [secret]: knows");
    expect(briefing).not.toContain("DM-only secrets");
    expect(briefing).not.toContain("Hat die Karawane verraten.");
    expect(briefing).toContain("# Player action");
    expect(briefing).toContain("Ich setze mich zu Brok.");
  });

  it("adds public journal notes without DM-only details", async () => {
    const { adventure, scene, npcs } = await tavern();
    const at = "2026-12-19T18:12:00Z";
    const profiles: NpcProfile[] = [
      {
        npcId: "brok",
        name: "Brok",
        occupation: "Söldner",
        appearance: "Kräftiger Zwerg mit wettergegerbtem Gesicht.",
        aliases: ["der Zwerg am Wandtisch"],
        firstSeen: { sceneId: "taverne", at, turnId: "turn_1" },
        lastSeen: { sceneId: "taverne", at, turnId: "turn_1" },
        knowledge: [{ text: "Brok bewacht die Karawane.", sceneId: "taverne", at, turnId: "turn_1", source: "dm" }],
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
        summary: "Öffentlich bekannt.",
        npcIds: ["brok"],
        sceneId: "taverne",
        targetFactId: null,
      },
    ];

    const briefing = buildTurnBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts: collectSceneFacts(npcs, adventure.facts),
      pcId: PC_ID,
      pc: PC_SHEET,
      history: [],
      action: "Ich begrüße Brok.",
      opening: false,
      profiles,
      quests,
    });

    expect(briefing).toContain("# What the PC already knows");
    expect(briefing).toContain("Appearance: Kräftiger Zwerg mit wettergegerbtem Gesicht.");
    expect(briefing).toContain("Linked quests: Wohin fuhr die Karawane? (active)");
    expect(briefing).not.toContain("Öffentlich bekannt.");
  });

  it("asks for an opening without a player action", async () => {
    const { adventure, scene, npcs } = await tavern();

    const briefing = buildTurnBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts: collectSceneFacts(npcs, adventure.facts),
      pcId: PC_ID,
      pc: PC_SHEET,
      history: [],
      action: null,
      opening: true,
    });

    expect(briefing).toContain("# Opening");
    expect(briefing).not.toContain("# Player action");
  });

  it("trims history to the prompt window and flattens long text", async () => {
    const { adventure, scene, npcs } = await tavern();
    const history = Array.from({ length: 8 }, (_, index) => ({
      kind: "action" as const,
      action: `Aktion ${index}`,
      narration: `Erzählung ${index}`,
      dialogue: [{ name: "Brok", text: "Hm." }],
      outcome: null,
    }));

    const briefing = buildTurnBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts: collectSceneFacts(npcs, adventure.facts),
      pcId: PC_ID,
      pc: PC_SHEET,
      history,
      action: "Weiter.",
      opening: false,
    });

    expect(briefing).not.toContain("Aktion 0");
    expect(briefing).not.toContain("Aktion 1");
    expect(briefing).toContain("Aktion 2");
    expect(briefing).toContain("Erzählung 7");
  });

  it("renders an addressed statement with its targets", async () => {
    const { adventure, scene, npcs } = await tavern();

    const briefing = buildTurnBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts: collectSceneFacts(npcs, adventure.facts),
      pcId: PC_ID,
      pc: PC_SHEET,
      history: [
        {
          kind: "speech",
          action: "Wo warst du?",
          targets: ["Brok", "Mara"],
          narration: "Beide schweigen.",
          dialogue: [],
          outcome: null,
        },
      ],
      action: null,
      speech: { targetNames: ["Brok", "Mara"], text: "Setzt euch." },
      opening: false,
    });

    expect(briefing).toContain("# Player speech");
    expect(briefing).toContain("Targets: Brok, Mara");
    expect(briefing).toContain("Setzt euch.");
    expect(briefing).toContain("Player to Brok, Mara: Wo warst du?");
    expect(briefing).not.toContain("# Player action");
  });
});

describe("buildAftermathBriefing", () => {
  it("carries the setup, the final dice and the no-new-check rule", async () => {
    const { adventure, scene, npcs } = await tavern();

    const briefing = buildAftermathBriefing({
      campaignTitle: adventure.meta.title,
      scene,
      npcs,
      facts: collectSceneFacts(npcs, adventure.facts),
      pcId: PC_ID,
      pc: PC_SHEET,
      setup: {
        kind: "action",
        action: "Ich lehne mich über den Tisch.",
        narration: "Brok mustert dich misstrauisch.",
        dialogue: [{ name: "Brok", text: "Dann sag es schon." }],
        outcome: null,
      },
      check: {
        label: "Einschüchtern",
        reason: "Brok einschüchtern",
        dc: 15,
        success: true,
        mode: "advantage",
        dice: [17, 9],
        total: 21,
        modifier: 4,
      },
    });

    expect(briefing).toContain("# The attempt");
    expect(briefing).toContain("Ich lehne mich über den Tisch.");
    expect(briefing).toContain("Dann sag es schon.");
    expect(briefing).toContain("d20: 17, 9 (Vorteil), total 21, modifier +4");
    expect(briefing).toContain("Verdict: SUCCESS");
    expect(briefing).toContain("do not propose or roll another check");
    expect(briefing).not.toContain("# Player action");
  });
});

describe("selectRelevantHistory", () => {
  it("returns matching public turns instead of the full history window only", () => {
    const selected = selectRelevantHistory("Was hat Evelyn über den Safe gesagt?", [
      { kind: "action", action: "Ich trinke Tee.", narration: "Ruhiger Abend.", dialogue: [], outcome: null },
      { kind: "action", action: "Ich frage nach dem Safe.", narration: "Evelyn wird blass.", dialogue: [{ name: "Evelyn", text: "Der Safe ist offen." }], outcome: null },
      { kind: "action", action: "Ich schaue in den Garten.", narration: "Schnee fällt.", dialogue: [], outcome: null },
    ]);

    expect(selected).toHaveLength(1);
    expect(selected[0]?.narration).toContain("Evelyn wird blass");
  });
});

describe("buildOocBriefing", () => {
  it("contains only public, player-scoped context and the question", async () => {
    const { adventure, scene } = await tavern();
    const npc: KnownNpc = {
      id: "brok",
      name: "Brok",
      img: null,
      occupation: "Söldner",
      appearance: "Kräftiger Zwerg",
      aliases: [],
      firstSeenAt: null,
      firstSeenScene: null,
      lastSeenAt: null,
      lastSeenScene: null,
      knowledge: [{ text: "Brok bewacht die Karawane.", sceneId: null, at: "2026-12-19T18:12:00Z", turnId: null, source: "dm" }],
      quests: [],
      relations: [],
      playerNote: "Meine private Notiz",
      isStub: false,
    };
    const fullHistory: TurnHistoryEntry[] = [
      { kind: "action", action: "Ich frage nach Brok.", narration: "Brok wiegt den Beutel.", dialogue: [], outcome: null },
      { kind: "action", action: "Ich schaue in den Garten.", narration: "Schnee fällt.", dialogue: [], outcome: null },
    ];

    const briefing = buildOocBriefing({
      campaignTitle: adventure.meta.title,
      sceneName: scene.name,
      sceneLocation: scene.location,
      npcs: [npc],
      pc: PC_SHEET,
      fullHistory,
      question: "Was weiß ich über Brok?",
    });

    expect(briefing).toContain("# Public scene");
    expect(briefing).toContain("Taverne „Zum Grünen Drachen“");
    expect(briefing).toContain("## Brok");
    expect(briefing).toContain("Occupation: Söldner");
    expect(briefing).toContain("Brok bewacht die Karawane.");
    expect(briefing).toContain("Player's own private note (only for this player): Meine private Notiz");
    expect(briefing).toContain("Relevant public history snippets");
    expect(briefing).toContain("Ich frage nach Brok.");
    expect(briefing).not.toContain("Ich schaue in den Garten.");
    expect(briefing).not.toContain("Hat die Karawane verraten.");
    expect(briefing).not.toContain("DM-only secrets");
    expect(briefing).not.toContain("karawane-ziel");
    expect(briefing).not.toContain("Goal:");
  });

  it("selects only NPCs named in the question", () => {
    const npc = (id: string, name: string, aliases: string[] = []): KnownNpc => ({
      id,
      name,
      img: null,
      occupation: "",
      appearance: "",
      aliases,
      firstSeenAt: null,
      firstSeenScene: null,
      lastSeenAt: null,
      lastSeenScene: null,
      knowledge: [],
      quests: [],
      relations: [],
      playerNote: "",
      isStub: false,
    });
    const selected = selectRelevantOocNpcs(
      [npc("brok", "Brok", ["der Zwerg"]), npc("mira", "Mira")],
      "Was hat der Zwerg gesagt?",
    );
    expect(selected.map((entry) => entry.id)).toEqual(["brok"]);
  });
});
