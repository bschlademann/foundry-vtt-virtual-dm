import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Campaign, Fact, Npc, NpcProfile, PcRecord, PlayerNotesFile, Quest, Scene } from "@virtual-dm/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createCampaignStore, StoreError } from "./campaign-store";

const fixedNow = () => new Date("2026-12-11T09:30:00.000Z");

const createdCampaign: Campaign = {
  schemaVersion: 1,
  id: "fluesterwald",
  name: "Der Flüsterwald",
  system: "dnd5e",
  systemVersion: "5.x",
  foundryVersion: "14.371",
  currentSceneId: "taverne",
  beatProgress: [],
  createdAt: "2026-12-10T18:00:00Z",
};

const pc: PcRecord = {
  id: "pc-aelin",
  foundryActorId: "actor-aelin",
  importedAt: "2026-12-10T18:05:00Z",
  foundryVersion: "14.371",
  raw: null,
  sheet: {
    name: "Aelin",
    img: null,
    level: 3,
    classes: ["Schurkin"],
    species: "Halbelf",
    hp: { value: 21, max: 24, temp: 0 },
    ac: 15,
    profBonus: 2,
    abilities: { dex: 16, cha: 14 },
    saves: {},
    skills: [],
    items: [],
  },
};

const brok: Npc = {
  id: "brok",
  name: "Brok",
  img: null,
  foundryActorId: null,
  ogas: {
    occupation: "Söldner, angeheuert als Karawanenwache",
    goal: "Schulden bei der Wirtin begleichen",
    attitude: "Mürrisch, misstrauisch",
    stake: "Gesichtsverlust vor den Gästen",
  },
  description: "Brok sitzt mit dem Rücken zur Wand.",
  secrets: ["Hat die Karawane verraten."],
  locationId: "taverne",
  present: true,
  knowledge: [{ npcId: "brok", factId: "karawane-ziel", state: "knows" }],
  relationships: [
    {
      fromId: "brok",
      toId: "pc",
      disposition: "indifferent",
      affinity: -2,
      kind: "rivalry",
      label: "hält den SC für eine Stadtwache",
      notes: "",
      history: [],
    },
  ],
};

const scene: Scene = {
  id: "taverne",
  name: "Taverne „Zum Grünen Drachen“",
  location: "Gasthaus am Waldrand",
  objective: "Finde heraus, wohin die Karawane wollte.",
  mood: "Rauchig, angespannt.",
  description: "Der Regen prasselt gegen die Butzenscheiben.",
  presentNpcIds: ["brok"],
  presentEnemyIds: [],
  secrets: ["Vael ist ein Spitzel."],
  beats: [],
  ended: false,
};

const fact: Fact = {
  id: "karawane-ziel",
  text: "Die Karawane wollte nach Thornwald.",
  truth: true,
  secret: true,
};

const profile: NpcProfile = {
  npcId: "brok",
  name: "",
  occupation: "",
  appearance: "Kräftiger Zwerg mit wettergegerbtem Gesicht.",
  aliases: ["der Zwerg am Wandtisch"],
  firstSeen: { sceneId: "taverne", at: "2026-12-19T18:12:00Z", turnId: "turn_1" },
  lastSeen: { sceneId: "taverne", at: "2026-12-19T18:20:00Z", turnId: "turn_2" },
  knowledge: [
    {
      text: "Brok bewacht die Karawane.",
      sceneId: "taverne",
      at: "2026-12-19T18:12:00Z",
      turnId: "turn_1",
      source: "dm",
    },
  ],
  questIds: ["q-karawane"],
  questSources: { "q-karawane": "dm" },
  relations: [],
};

const quest: Quest = {
  id: "q-karawane",
  title: "Wohin fuhr die Karawane?",
  status: "open",
  summary: "Das Ziel der Karawane herausfinden.",
  npcIds: ["brok"],
  sceneId: "taverne",
  targetFactId: null,
};

const playerNotes: PlayerNotesFile = {
  schemaVersion: 1,
  records: [
    {
      ownerId: "user-1",
      npcId: "brok",
      note: "Nach dem Gespräch mit Mara fragen.",
      updatedAt: "2026-12-19T18:30:00Z",
    },
  ],
};

const temporaryDirectories: string[] = [];

async function createStore() {
  const rootDir = await mkdtemp(join(tmpdir(), "virtual-dm-store-"));
  temporaryDirectories.push(rootDir);
  return { rootDir, store: createCampaignStore({ rootDir, now: fixedNow }) };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("createCampaignStore", () => {
  it("creates the documented layout and round-trips every entity", async () => {
    const { rootDir, store } = await createStore();

    await store.ensureLayout();
    for (const directory of ["npcs", "actors", "scenes", "facts", "profiles", "quests", "log"]) {
      await expect(stat(join(rootDir, directory))).resolves.toBeDefined();
    }

    await store.saveCampaign(createdCampaign);
    await store.savePc(pc);
    await store.saveNpc(brok);
    await store.saveScene(scene);
    await store.saveFact(fact);
    await store.saveProfile(profile);
    await store.saveQuest(quest);
    await store.savePlayerNotes(playerNotes);

    expect(await store.getCampaign()).toEqual(createdCampaign);
    expect(await store.getPc("pc-aelin")).toEqual(pc);
    expect(await store.getNpc("brok")).toEqual(brok);
    expect(await store.getScene("taverne")).toEqual(scene);
    expect(await store.getFact("karawane-ziel")).toEqual(fact);
    expect(await store.getProfile("brok")).toEqual(profile);
    expect(await store.getQuest("q-karawane")).toEqual(quest);
    expect(await store.getPlayerNotes()).toEqual(playerNotes);
    expect(await store.listPcs()).toEqual([pc]);
    expect(await store.listNpcs()).toEqual([brok]);
    expect(await store.listScenes()).toEqual([scene]);
    expect(await store.listFacts()).toEqual([fact]);
    expect(await store.listProfiles()).toEqual([profile]);
    expect(await store.listQuests()).toEqual([quest]);
  });

  it("writes pretty JSON atomically and can overwrite it", async () => {
    const { rootDir, store } = await createStore();
    await store.saveNpc(brok);

    const files = await readdir(join(rootDir, "npcs"));
    expect(files).toEqual(["brok.json"]);

    const text = await readFile(join(rootDir, "npcs", "brok.json"), "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ id: "brok", name: "Brok" });

    const updated = { ...brok, name: "Brok der Mürrische" };
    await store.saveNpc(updated);
    expect((await store.getNpc("brok"))?.name).toBe("Brok der Mürrische");
    expect(await readdir(join(rootDir, "npcs"))).toEqual(["brok.json"]);
  });

  it("rejects invalid entities before touching disk", async () => {
    const { store } = await createStore();
    await store.saveNpc(brok);

    const invalid: Npc = {
      ...brok,
      id: "mara",
      name: "Mara",
      relationships: [{ ...brok.relationships[0]!, fromId: "mara", affinity: 50 }],
    };

    await expect(store.saveNpc(invalid)).rejects.toBeInstanceOf(StoreError);
    expect(await store.getNpc("mara")).toBeNull();
    expect((await store.getNpc("brok"))?.name).toBe("Brok");
  });

  it("rejects ids that would escape the campaign folder", async () => {
    const { rootDir, store } = await createStore();

    await expect(store.getNpc("../campaign")).rejects.toBeInstanceOf(StoreError);
    await expect(store.saveNpc({ ...brok, id: "../evil" })).rejects.toBeInstanceOf(StoreError);
    await expect(store.getProfile("../campaign")).rejects.toBeInstanceOf(StoreError);
    await expect(store.saveQuest({ ...quest, id: "../evil" })).rejects.toBeInstanceOf(StoreError);
    expect(await readdir(rootDir)).toEqual([]);
  });

  it("refuses campaign data written by a newer schema version", async () => {
    const { rootDir, store } = await createStore();
    await mkdir(rootDir, { recursive: true });
    await writeFile(
      join(rootDir, "campaign.json"),
      JSON.stringify({ ...createdCampaign, schemaVersion: 2 }),
      "utf8",
    );

    await expect(store.getCampaign()).rejects.toThrow(/schema version 2/);
  });

  it("treats a campaign without schemaVersion as version 1", async () => {
    const { rootDir, store } = await createStore();
    await mkdir(rootDir, { recursive: true });
    const { schemaVersion: _ignored, ...legacy } = createdCampaign;
    await writeFile(join(rootDir, "campaign.json"), JSON.stringify(legacy), "utf8");

    expect((await store.getCampaign())?.schemaVersion).toBe(1);
  });

  it("appends JSONL log entries by date", async () => {
    const { store } = await createStore();

    const first = await store.appendLog({ type: "turn", text: "Hallo" });
    const second = await store.appendLog({ type: "roll", total: 17 });

    expect(first).toMatch(/2026-12-11\.jsonl$/);
    expect(second).toBe(first);

    const lines = (await readFile(first, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual({
      at: "2026-12-11T09:30:00.000Z",
      type: "turn",
      text: "Hallo",
    });
    expect(JSON.parse(lines[1]!)).toMatchObject({ type: "roll", total: 17 });
  });

  it("returns null and empty lists for missing data", async () => {
    const { store } = await createStore();

    expect(await store.getCampaign()).toBeNull();
    expect(await store.getPc("missing")).toBeNull();
    expect(await store.getNpc("missing")).toBeNull();
    expect(await store.getScene("missing")).toBeNull();
    expect(await store.getFact("missing")).toBeNull();
    expect(await store.listPcs()).toEqual([]);
    expect(await store.listNpcs()).toEqual([]);
    expect(await store.listScenes()).toEqual([]);
    expect(await store.listFacts()).toEqual([]);
    expect(await store.readAdventure()).toBeNull();
  });

  it("stores the adventure markdown", async () => {
    const { store } = await createStore();
    expect(await store.readAdventure()).toBeNull();

    await store.saveAdventure("# Taverne\n");
    expect(await store.readAdventure()).toBe("# Taverne\n");
  });

  it("round-trips compact public history and rejects invalid shapes", async () => {
    const { rootDir, store } = await createStore();
    expect(await store.readHistory()).toEqual([]);

    const entries = [
      { kind: "action", action: "Ich setze mich zu Brok.", narration: "Brok grunzt." },
      { kind: "aftermath", action: "(aftermath)", narration: "Der Wurf gelingt.", outcome: "success" },
    ];
    await store.saveHistory(entries);
    expect(await store.readHistory()).toEqual(entries);

    const text = await readFile(join(rootDir, "history.json"), "utf8");
    expect(text.endsWith("\n")).toBe(true);

    await mkdir(rootDir, { recursive: true });
    await writeFile(join(rootDir, "history.json"), JSON.stringify({ entries }), "utf8");
    await expect(store.readHistory()).rejects.toThrow(/JSON array/);
  });
});
