import { readFile } from "node:fs/promises";

import { NpcSchema, type TurnInput } from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import { parseAdventure, resolvePcReferences } from "../adventure/parser";
import { buildCheckDelivery, formatCheckOutcome } from "../roll-format";
import { acceptTurn, buildSpeechDelivery, buildTurnDeliveries, isPhysicalViolence, toChatContent } from "./turn";

const FIXTURE = new URL("../adventure/fixtures/taverne.md", import.meta.url);

async function tavern() {
  const adventure = resolvePcReferences(
    parseAdventure(await readFile(FIXTURE, "utf8")),
    "pc-ActorAelin00001",
  );
  const scene = adventure.scenes.find((candidate) => candidate.id === "taverne");
  if (scene === undefined) {
    throw new Error("Fixture has no tavern scene");
  }
  const npcs = scene.presentNpcIds
    .map((id) => adventure.npcs.find((npc) => npc.id === id))
    .filter((npc) => npc !== undefined);
  return { scene, npcs };
}

describe("acceptTurn", () => {
  it("keeps known, present NPCs and drops everyone else", async () => {
    const { scene, npcs } = await tavern();
    const turn: TurnInput = {
      narration: "  Brok hebt den Kopf.  ",
      dialogue: [
        { npcId: "brok", text: "  Was willst du?  " },
        { npcId: "vael", text: " " },
        { npcId: "unbekannt", text: "Hallo." },
      ],
    };

    const accepted = acceptTurn(turn, scene, npcs);

    expect(accepted.narration).toBe("Brok hebt den Kopf.");
    expect(accepted.dialogue).toEqual([
      { npc: expect.objectContaining({ id: "brok" }), text: "Was willst du?" },
    ]);
    expect(accepted.warnings).toContain(
      'Dropped dialogue from NPC "unbekannt" who is not present in the scene.',
    );
    expect(accepted.check).toBeNull();
  });

  it("clamps the DC and fills in a default reason", async () => {
    const { scene, npcs } = await tavern();
    const turn: TurnInput = {
      narration: "Du stemmst dich gegen die Tür.",
      dialogue: [],
      check: { type: "ability", ability: "str", dc: 99, reason: "   " },
    };

    const accepted = acceptTurn(turn, scene, npcs);

    expect(accepted.check).toEqual({
      kind: "ability",
      skill: null,
      ability: "str",
      dc: 30,
      reason: "Stärke gegen SG 30",
      label: "Stärke",
      mode: "normal",
    });
    expect(accepted.warnings).toContain("Clamped check DC 99 to 30.");
  });

  it("accepts a minimal check without warnings", async () => {
    const { scene, npcs } = await tavern();
    const turn: TurnInput = {
      narration: "Mara mustert dich.",
      dialogue: [],
      check: { type: "skill", skill: "per", dc: 13, reason: "Mara überzeugen" },
    };

    const accepted = acceptTurn(turn, scene, npcs);

    expect(accepted.warnings).toEqual([]);
    expect(accepted.check).toMatchObject({ kind: "skill", skill: "per", dc: 13 });
  });

  it("offers a canonical check for a hesitant influence request", async () => {
    const { scene, npcs } = await tavern();
    const turn: TurnInput = {
      narration: "Aelin bittet Brok um eine kleine Auskunft.",
      dialogue: [],
      influence: {
        npcId: "brok",
        interaction: "per",
        feasibility: "willing",
        risk: "minor",
        reason: "Auskunft ohne Folgen",
      },
      check: { type: "skill", skill: "itm", dc: 99, reason: "Falscher Hebel" },
    };

    const accepted = acceptTurn(turn, scene, npcs, "pc-ActorAelin00001");

    expect(accepted.influence).toMatchObject({
      npc: expect.objectContaining({ id: "brok" }),
      feasibility: "hesitant",
      risk: "minor",
      dc: 20,
    });
    expect(accepted.check).toMatchObject({ skill: "per", dc: 20, reason: "Auskunft ohne Folgen" });
    expect(accepted.warnings.join(" ")).toContain("Overrode proposed influence");
  });

  it("uses DC 15 for a small favour to a friendly NPC", async () => {
    const { scene, npcs } = await tavern();
    const brok = npcs.find((npc) => npc.id === "brok");
    if (brok === undefined) throw new Error("Fixture has no Brok");
    const edge = brok.relationships[0];
    if (edge === undefined) throw new Error("Brok has no relationship");
    edge.disposition = "friendly";
    const turn: TurnInput = {
      narration: "Aelin bittet um einen kleinen Gefallen.",
      dialogue: [],
      influence: { npcId: "brok", interaction: "per", feasibility: "willing", risk: "minor" },
      check: { type: "skill", skill: "per", dc: 99, reason: "Gefallen" },
    };

    const accepted = acceptTurn(turn, scene, npcs, "pc-ActorAelin00001");

    expect(accepted.influence).toMatchObject({ feasibility: "hesitant", dc: 15 });
    expect(accepted.check).toMatchObject({ skill: "per", dc: 15 });
  });

  it("uses DC 20 even for a harmless request to a hostile NPC", async () => {
    const { scene, npcs } = await tavern();
    const brok = npcs.find((npc) => npc.id === "brok");
    if (brok === undefined) throw new Error("Fixture has no Brok");
    const edge = brok.relationships[0];
    if (edge === undefined) throw new Error("Brok has no relationship");
    edge.disposition = "hostile";
    const turn: TurnInput = {
      narration: "Aelin spricht Brok trotz Feindschaft an.",
      dialogue: [],
      influence: { npcId: "brok", interaction: "per", feasibility: "willing", risk: "none" },
      check: { type: "skill", skill: "per", dc: 10, reason: "Harmlose Frage" },
    };

    const accepted = acceptTurn(turn, scene, npcs, "pc-ActorAelin00001");

    expect(accepted.influence).toMatchObject({ feasibility: "hesitant", dc: 20 });
    expect(accepted.check).toMatchObject({ skill: "per", dc: 20 });
  });

  it("drops the check for a willing influence request", async () => {
    const { scene, npcs } = await tavern();
    const brok = npcs.find((npc) => npc.id === "brok");
    if (brok === undefined) throw new Error("Fixture has no Brok");
    const edge = brok.relationships[0];
    if (edge === undefined) throw new Error("Brok has no relationship");
    edge.disposition = "friendly";
    const turn: TurnInput = {
      narration: "Brok hilft ohne Zögern.",
      dialogue: [],
      influence: { npcId: "brok", interaction: "per", feasibility: "hesitant", risk: "none" },
      check: { type: "skill", skill: "per", dc: 10, reason: "Auskunft" },
    };

    const accepted = acceptTurn(turn, scene, npcs, "pc-ActorAelin00001");

    expect(accepted.influence).toMatchObject({ feasibility: "willing", dc: null });
    expect(accepted.check).toBeNull();
  });

  it("drops the check for an unwilling influence request", async () => {
    const { scene, npcs } = await tavern();
    const turn: TurnInput = {
      narration: "Brok weigert sich.",
      dialogue: [],
      influence: { npcId: "brok", interaction: "per", feasibility: "hesitant", risk: "significant" },
      check: { type: "skill", skill: "per", dc: 10, reason: "Auskunft" },
    };

    const accepted = acceptTurn(turn, scene, npcs, "pc-ActorAelin00001");

    expect(accepted.influence).toMatchObject({ feasibility: "unwilling", dc: null });
    expect(accepted.check).toBeNull();
  });
});

describe("buildTurnDeliveries", () => {
  it("drops social influence for a physical attack", async () => {
    const { scene, npcs } = await tavern();
    const turn: TurnInput = {
      narration: "Die Faust trifft Brok am Kinn.",
      dialogue: [],
      influence: {
        npcId: "brok",
        interaction: "itm",
        feasibility: "willing",
        risk: "none",
      },
      check: { type: "skill", skill: "itm", dc: 10, reason: "Brok einschüchtern", rollMode: "normal" },
    };

    const accepted = acceptTurn(turn, scene, npcs, "pc-ActorAelin00001", "Ich schlage Brok ins Gesicht.");
    expect(accepted.influence).toBeNull();
    expect(accepted.check).toBeNull();
    expect(accepted.warnings.join(" ")).toContain("Dropped influence");
  });

  it("uses the DM alias for narration and the NPC actor for dialogue", async () => {
    const npc = NpcSchema.parse({
      id: "brok",
      name: "Brok",
      foundryActorId: "ActorBrok0000001",
      img: "brok.webp",
      ogas: {},
      description: "",
      knowledge: [],
      relationships: [],
      secrets: [],
    });

    const deliveries = buildTurnDeliveries({
      narration: "Der Krug landet hart.",
      dialogue: [{ npc, text: "Hör auf zu starren." }],
      check: null,
      influence: null,
      warnings: [],
    });

    expect(deliveries[0]).toEqual({
      speaker: { alias: "Spielleiter", actorId: null, img: null },
      content: "<p>Der Krug landet hart.</p>",
    });
    expect(deliveries[1]).toEqual({
      speaker: { alias: "Brok", actorId: "ActorBrok0000001", img: "brok.webp" },
      content: "<p>Hör auf zu starren.</p>",
    });
  });
});

describe("isPhysicalViolence", () => {
  it("detects physical attacks and immediate violent threats but not social requests", () => {
    expect(isPhysicalViolence("Ich schlage Brok mit der Faust ins Gesicht.")).toBe(true);
    expect(isPhysicalViolence("Ich steche ihn mit dem Dolch nieder.")).toBe(true);
    expect(isPhysicalViolence("Ich werde dich umbringen, wenn du nicht redest.")).toBe(true);
    expect(isPhysicalViolence("Ich bitte Brok um Auskunft.")).toBe(false);
    expect(isPhysicalViolence("Ich lehne mich über den Tisch.")).toBe(false);
  });
});

describe("buildSpeechDelivery", () => {
  it("posts the exact spoken words under the player character", () => {
    const delivery = buildSpeechDelivery(
      {
        name: "Aelin",
        img: "aelin.webp",
        level: 3,
        classes: ["Schurkin"],
        species: "Halbelf",
        hp: { value: 21, max: 24, temp: 0 },
        ac: 15,
        profBonus: 2,
        abilities: {},
        saves: {},
        skills: [],
        items: [],
      },
      "ActorAelin00001",
      "Setzt euch. <b>Jetzt</b>.",
    );

    expect(delivery).toEqual({
      speaker: { alias: "Aelin", actorId: "ActorAelin00001", img: "aelin.webp" },
      content: "<p>Setzt euch. &lt;b&gt;Jetzt&lt;/b&gt;.</p>",
    });
  });
});

describe("check chat helpers", () => {
  it("formats the deterministic verdict for chat and the history window", () => {
    const outcome = {
      requestId: "chk_1",
      dc: 15,
      label: "Einschüchtern",
      mode: "normal" as const,
      total: 12,
      die: 10,
      dice: [10],
      modifier: 2,
      formula: "1d20 + 2",
      messageId: null,
      success: false,
    };

    expect(formatCheckOutcome(outcome)).toBe(
      "Einschüchtern: Wurf 10 + 2 = 12 gegen SG 15 – Misserfolg",
    );
    expect(buildCheckDelivery(outcome).content).toContain("<strong>Misserfolg</strong>");
  });
});

describe("toChatContent", () => {
  it("escapes model text and separates paragraphs", () => {
    expect(toChatContent('<script>alert("x")</script>\n\nZweiter Absatz')).toBe(
      "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p><p>Zweiter Absatz</p>",
    );
  });
});
