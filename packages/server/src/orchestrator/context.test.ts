import { readFile } from "node:fs/promises";

import type { PcSheet } from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import { parseAdventure, resolvePcReferences } from "../adventure/parser";
import { buildTurnBriefing, collectSceneFacts } from "./context";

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
  it("resolves the PC relationship and includes OGAS, knowledge and secrets", async () => {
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
    expect(briefing).toContain(`Relationship to Aelin (${PC_ID}): affinity -2 (rivalry)`);
    expect(briefing).toContain(`Relationship to Aelin (${PC_ID}): affinity +1 (other)`);
    expect(briefing).toContain("karawane-ziel [secret]: knows");
    expect(briefing).toContain("DM-only secrets");
    expect(briefing).toContain("Hat die Karawane verraten.");
    expect(briefing).toContain("# Player action");
    expect(briefing).toContain("Ich setze mich zu Brok.");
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
});
