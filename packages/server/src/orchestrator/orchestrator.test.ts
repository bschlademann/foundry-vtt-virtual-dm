import { readFile } from "node:fs/promises";

import type {
  AdventureLocation,
  Campaign,
  ChatDelivery,
  DiscoveryLedger,
  PcSheet,
  PlayerNotesFile,
  ServerMessage,
} from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import type { ImportedPc, RollOutcome, RollRequest } from "../bridge";
import { createMockAdapter, type MockScript } from "../llm/mock";
import { silentLogger } from "../logger";
import { pcDomainId, createOrchestrator } from "./orchestrator";

const FIXTURE = new URL("../adventure/fixtures/taverne.md", import.meta.url);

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
  saves: { dex: { total: 5, proficient: 1 }, int: { total: 3, proficient: 1 } },
  skills: [
    { key: "ste", ability: "dex", total: 7, proficient: 2, passive: null },
    { key: "per", ability: "cha", total: 6, proficient: 1, passive: null },
  ],
  items: [{ name: "Dolch", type: "weapon", quantity: 1, equipped: true }],
};

const IMPORTED_PC: ImportedPc = {
  foundryActorId: "ActorAelin00001",
  importedAt: "2026-01-01T00:00:00.000Z",
  sheet: PC_SHEET,
  raw: null,
};

interface Recorded {
  clientId: string | null;
  message: ServerMessage;
}

function createTransport(clientIds: string[] = ["cli_1"]): {
  transport: {
    sendTo(clientId: string, message: ServerMessage): boolean;
    broadcast(message: ServerMessage): number;
    listClientIds(): string[];
  };
  recorded: Recorded[];
} {
  const recorded: Recorded[] = [];
  return {
    recorded,
    transport: {
      sendTo(clientId, message) {
        recorded.push({ clientId, message });
        return true;
      },
      broadcast(message) {
        recorded.push({ clientId: null, message });
        return 1;
      },
      listClientIds() {
        return [...clientIds];
      },
    },
  };
}

function chatMessages(recorded: Recorded[]): ChatDelivery[] {
  return recorded.flatMap((entry) =>
    entry.message.type === "postChat" ? entry.message.messages : [],
  );
}

function notices(recorded: Recorded[]): string[] {
  return recorded.flatMap((entry) => (entry.message.type === "notice" ? [entry.message.text] : []));
}

async function readFixture(): Promise<string> {
  return readFile(FIXTURE, "utf8");
}

function buildOrchestrator(options: {
  responses: MockScript;
  pc?: ImportedPc | null;
  adventure?: string | null;
  rolls?: RollRequest[];
  history?: unknown;
  clientIds?: string[];
  noteOwnerForClient?: (clientId: string) => string;
  campaign?: Campaign | null;
  locations?: AdventureLocation[];
  ledgers?: Record<string, DiscoveryLedger>;
  rollOutcome?: (request: RollRequest) => RollOutcome | null;
}) {
  const adapter = createMockAdapter({ responses: options.responses });
  const { transport, recorded } = createTransport(options.clientIds);
  const rolls = options.rolls ?? [];
  const logs: Record<string, unknown>[] = [];
  const savedHistory: unknown[][] = [];
  let campaign: Campaign | null = options.campaign === undefined ? null : options.campaign;
  let locations: AdventureLocation[] = options.locations ?? [];
  const ledgers: Record<string, DiscoveryLedger> = { ...(options.ledgers ?? {}) };
  let encounter: import("@virtual-dm/shared").CombatEncounter | null = null;

  const profiles: import("@virtual-dm/shared").NpcProfile[] = [];
  const savedProfiles: import("@virtual-dm/shared").NpcProfile[] = [];
  let storedPlayerNotes: PlayerNotesFile = { schemaVersion: 1, records: [] };
  const savedPlayerNotes: PlayerNotesFile[] = [];
  const orchestrator = createOrchestrator({
    adapter,
    transport,
    getPc: () => (options.pc === undefined ? IMPORTED_PC : options.pc),
    requestRoll: (clientId, request) => {
      rolls.push(request);
      const outcome: RollOutcome = options.rollOutcome?.(request) ?? {
        requestId: "chk_test",
        dc: request.dc,
        label: request.skill ?? request.ability ?? "Check",
        mode: request.mode,
        total: 99,
        die: 20,
        dice: [20],
        modifier: 79,
        formula: "1d20 + 79",
        messageId: "msg-1",
        success: true,
      };
      return Promise.resolve(outcome);
    },
    readAdventure: () =>
      options.adventure === undefined ? readFixture() : Promise.resolve(options.adventure),
    appendLog: (entry) => {
      logs.push(entry);
      return Promise.resolve();
    },
    readHistory: () =>
      options.history === undefined ? Promise.resolve([]) : Promise.resolve(options.history),
    saveHistory: (entries) => {
      savedHistory.push(entries);
      return Promise.resolve();
    },
    listProfiles: () => Promise.resolve(profiles.map((profile) => ({ ...profile }))),
    saveProfile: (profile) => {
      const existing = profiles.findIndex((candidate) => candidate.npcId === profile.npcId);
      const copy = { ...profile };
      if (existing >= 0) profiles[existing] = copy;
      else profiles.push(copy);
      savedProfiles.push({ ...copy });
      return Promise.resolve();
    },
    getPlayerNotes: () => Promise.resolve(storedPlayerNotes),
    savePlayerNotes: (notes) => {
      storedPlayerNotes = notes;
      savedPlayerNotes.push(notes);
      return Promise.resolve();
    },
    noteOwnerForClient: options.noteOwnerForClient,
    getCampaign: () => Promise.resolve(campaign),
    saveCampaign: (next) => {
      campaign = next;
      return Promise.resolve();
    },
    saveCurrentSceneId: async (sceneId) => {
      if (campaign !== null) campaign = { ...campaign, currentSceneId: sceneId };
    },
    listLocations: () => Promise.resolve(locations.map((location) => ({ ...location }))),
    saveLocation: (location) => {
      const index = locations.findIndex((candidate) => candidate.id === location.id);
      const copy = { ...location, discovered: [...location.discovered] };
      if (index >= 0) locations[index] = copy;
      else locations.push(copy);
      return Promise.resolve();
    },
    saveCurrentLocationId: async (locationId) => {
      if (campaign !== null) campaign = { ...campaign, currentLocationId: locationId };
    },
    getDiscoveryLedger: (pcId) => Promise.resolve(ledgers[pcId] ?? null),
    saveDiscoveryLedger: (ledger) => {
      ledgers[ledger.pcId] = { ...ledger, discoveredFactIds: [...ledger.discoveredFactIds], failedSearches: { ...ledger.failedSearches } };
      return Promise.resolve();
    },
    getEncounter: () => Promise.resolve(encounter),
    saveEncounter: (next) => {
      encounter = next;
      return Promise.resolve();
    },
    logger: silentLogger,
  });

  return {
    orchestrator,
    adapter,
    recorded,
    rolls,
    logs,
    savedHistory,
    profiles,
    savedProfiles,
    savedPlayerNotes,
    getCampaign: () => campaign,
    locations,
    ledgers,
    getEncounter: () => encounter,
  };
}

describe("createOrchestrator", () => {
  it("marks the adventure as loaded after parsing the fixture", async () => {
    const { orchestrator, logs } = buildOrchestrator({ responses: [] });

    await orchestrator.load();

    expect(orchestrator.loaded).toBe(true);
    expect(logs).toEqual([]);
  });

  it("reports a missing adventure instead of throwing", async () => {
    const { orchestrator, recorded } = buildOrchestrator({ responses: [], adventure: null });

    await orchestrator.load();
    orchestrator.startScene("cli_1");
    await orchestrator.idle();

    expect(orchestrator.loaded).toBe(false);
    expect(notices(recorded).join(" ")).toContain("Kein Abenteuer geladen");
  });

  it("opens the scene with DM narration and only present NPC dialogue", async () => {
    const { orchestrator, recorded } = buildOrchestrator({
      responses: [
        {
          narration: "Der Regen prasselt gegen die Fenster.",
          dialogue: [
            { npcId: "brok", text: "Was starrst du so?" },
            { npcId: "fremder", text: "Ich bin gar nicht hier." },
          ],
        },
      ],
    });

    await orchestrator.load();
    orchestrator.startScene("cli_1");
    await orchestrator.idle();

    const deliveries = chatMessages(recorded);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]).toMatchObject({
      speaker: { alias: "Spielleiter", actorId: null, img: null },
    });
    expect(deliveries[1]).toMatchObject({
      speaker: { alias: "Brok" },
    });
    expect(deliveries[1]?.content).toContain("Was starrst du so?");
    expect(deliveries.some((delivery) => delivery.content.includes("gar nicht hier"))).toBe(false);
  });

  it("offers the clamped check and rolls only after the player decides", async () => {
    const { orchestrator, adapter, recorded, rolls, logs } = buildOrchestrator({
      responses: [
        {
          narration: "Brok mustert dich misstrauisch.",
          dialogue: [{ npcId: "brok", text: "Dann sag es schon." }],
          check: {
            type: "skill",
            skill: "itm",
            dc: 99,
            reason: "Brok einschüchtern",
            rollMode: "advantage",
          },
        },
        {
          narration: "Brok weicht einen Schritt zurück und senkt die Stimme.",
          dialogue: [{ npcId: "brok", text: "Schon gut, ich höre zu." }],
        },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich lehne mich über den Tisch.");
    await orchestrator.idle();

    expect(rolls).toEqual([]);
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0]?.messages[0]?.content).toContain("Ich lehne mich über den Tisch.");

    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
    expect(offer).toMatchObject({
      type: "checkOffer",
      kind: "skill",
      skill: "itm",
      dc: 30,
      label: "Einschüchtern",
      mode: "advantage",
    });

    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: offer?.type === "checkOffer" ? offer.requestId : "",
      choice: "roll",
    });
    await orchestrator.idle();

    expect(rolls).toEqual([
      {
        kind: "skill",
        skill: "itm",
        ability: null,
        dc: 30,
        reason: "Brok einschüchtern",
        mode: "advantage",
      },
    ]);

    const deliveries = chatMessages(recorded);
    const result = deliveries.find((delivery) => delivery.content.includes("gegen SG 30"));
    expect(result?.content).toContain("Erfolg");
    expect(result?.content).toContain("Wurf 20 + 79 = 99");

    expect(adapter.calls).toHaveLength(2);
    const aftermathPrompt = adapter.calls[1]?.messages[0]?.content ?? "";
    expect(adapter.calls[1]?.system).toContain("result is final");
    expect(aftermathPrompt).toContain("# The attempt");
    expect(aftermathPrompt).toContain("Verdict: SUCCESS");
    expect(aftermathPrompt).toContain("d20: 20");

    const consequence = deliveries.find((delivery) =>
      delivery.content.includes("Brok weicht einen Schritt zurück"),
    );
    expect(consequence?.content).toContain("Brok weicht einen Schritt zurück");
    expect(
      deliveries.some(
        (delivery) => delivery.speaker.alias === "Brok" && delivery.content.includes("Schon gut"),
      ),
    ).toBe(true);

    expect(logs.some((entry) => entry.type === "checkOutcome")).toBe(true);
    expect(
      logs.some(
        (entry) =>
          entry.type === "aftermath" &&
          entry.narration === "Brok weicht einen Schritt zurück und senkt die Stimme.",
      ),
    ).toBe(true);
  });

  it("cancels an offered check without rolling", async () => {
    const { orchestrator, adapter, recorded, rolls } = buildOrchestrator({
      responses: [
        {
          narration: "Die Menge hält den Atem an.",
          dialogue: [],
          check: { type: "skill", skill: "itm", dc: 14, reason: "Drohen" },
        },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich drohe.");
    await orchestrator.idle();

    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: offer?.type === "checkOffer" ? offer.requestId : "",
      choice: "cancel",
    });
    await orchestrator.idle();

    expect(rolls).toEqual([]);
    expect(adapter.calls).toHaveLength(1);
    expect(notices(recorded).join(" ")).toContain("Check abgebrochen");
    expect(chatMessages(recorded).some((delivery) => delivery.content.includes("gegen SG"))).toBe(
      false,
    );
  });

  it("keeps an open check offer when asking the DM out of character", async () => {
    const { orchestrator, adapter, recorded, rolls } = buildOrchestrator({
      responses: [
        {
          narration: "Brok verschränkt die Arme.",
          dialogue: [],
          check: { type: "skill", skill: "itm", dc: 15, reason: "Drohen" },
        },
        "Vorteil bedeutet, du würfelst zweimal.",
        { narration: "Brok schluckt.", dialogue: [] },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich drohe.");
    await orchestrator.idle();

    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
    expect(offer?.type).toBe("checkOffer");

    orchestrator.handleAction("cli_1", "@DM Wie funktioniert Vorteil?");
    await orchestrator.idle();

    expect(notices(recorded).join(" ")).not.toContain("Check-Angebot verworfen");
    expect(recorded.filter((entry) => entry.message.type === "dmAnswer")).toHaveLength(1);

    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: offer?.type === "checkOffer" ? offer.requestId : "",
      choice: "roll",
    });
    await orchestrator.idle();

    expect(rolls).toHaveLength(1);
    expect(adapter.calls).toHaveLength(3);
  });

  it("clears pending check offers when a client disconnects", async () => {
    const { orchestrator, recorded, rolls } = buildOrchestrator({
      responses: [
        {
          narration: "Die Menge hält den Atem an.",
          dialogue: [],
          check: { type: "skill", skill: "itm", dc: 14, reason: "Drohen" },
        },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich drohe.");
    await orchestrator.idle();

    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
    expect(orchestrator.cancelOffersForClient("cli_1")).toBe(1);

    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: offer?.type === "checkOffer" ? offer.requestId : "",
      choice: "roll",
    });
    await orchestrator.idle();

    expect(rolls).toEqual([]);
    expect(notices(recorded).join(" ")).toContain("nicht mehr gültig");
  });

  it("cancels an open check offer when a new action is submitted", async () => {
    const { orchestrator, recorded, rolls } = buildOrchestrator({
      responses: [
        {
          narration: "Brok knurrt.",
          dialogue: [],
          check: { type: "skill", skill: "itm", dc: 14, reason: "Drohen" },
        },
        { narration: "Du setzt dich.", dialogue: [] },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich drohe.");
    await orchestrator.idle();
    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;

    orchestrator.handleAction("cli_1", "Ich setze mich hin.");
    await orchestrator.idle();

    expect(notices(recorded).join(" ")).toContain("Neue Eingabe – offenes Check-Angebot verworfen.");
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: offer?.type === "checkOffer" ? offer.requestId : "",
      choice: "roll",
    });
    await orchestrator.idle();

    expect(rolls).toEqual([]);
  });

  it("keeps the dice result when the aftermath pass fails without inventing consequences", async () => {
    const { orchestrator, recorded, logs } = buildOrchestrator({
      responses: [
        {
          narration: "Brok verschränkt die Arme.",
          dialogue: [],
          check: { type: "skill", skill: "itm", dc: 15, reason: "Drohen" },
        },
        "kein json",
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich drohe.");
    await orchestrator.idle();

    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: offer?.type === "checkOffer" ? offer.requestId : "",
      choice: "roll",
    });
    await orchestrator.idle();

    const deliveries = chatMessages(recorded);
    expect(deliveries.some((delivery) => delivery.content.includes("gegen SG 15"))).toBe(true);
    expect(
      deliveries.some((delivery) =>
        delivery.content.includes("Konsequenz bleibt für einen Moment"),
      ),
    ).toBe(false);
    expect(notices(recorded).join(" ")).toContain("keine Konsequenz");
    expect(logs.some((entry) => entry.type === "aftermathFailed")).toBe(true);
  });

  it("feeds the aftermath into the next turn's history", async () => {
    const { orchestrator, adapter, recorded } = buildOrchestrator({
      responses: [
        {
          narration: "Brok mustert dich.",
          dialogue: [],
          check: { type: "skill", skill: "itm", dc: 12, reason: "Drohen" },
        },
        { narration: "Brok tritt zurück.", dialogue: [] },
        { narration: "Stille kehrt ein.", dialogue: [] },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich drohe.");
    await orchestrator.idle();

    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: offer?.type === "checkOffer" ? offer.requestId : "",
      choice: "roll",
    });
    await orchestrator.idle();

    orchestrator.handleAction("cli_1", "Ich warte.");
    await orchestrator.idle();

    const nextPrompt = adapter.calls[2]?.messages[0]?.content ?? "";
    expect(nextPrompt).toContain("Consequence: Brok tritt zurück.");
    expect(nextPrompt).toContain("Check: itm");
  });

  it("carries the previous turn into the next prompt", async () => {
    const { orchestrator, adapter } = buildOrchestrator({
      responses: [
        { narration: "Die Tür fällt ins Schloss.", dialogue: [] },
        { narration: "Mara hebt den Kopf.", dialogue: [] },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich schließe die Tür.");
    await orchestrator.idle();
    orchestrator.handleAction("cli_1", "Ich gehe zum Tresen.");
    await orchestrator.idle();

    const secondBriefing = adapter.calls[1]?.messages[0]?.content ?? "";
    expect(secondBriefing).toContain("Recent turns");
    expect(secondBriefing).toContain("Die Tür fällt ins Schloss.");
    expect(secondBriefing).toContain("Ich gehe zum Tresen.");
  });

  it("loads persisted public history and appends new turns to it", async () => {
    const { orchestrator, adapter, savedHistory } = buildOrchestrator({
      responses: [
        { narration: "Brok grunzt.", dialogue: [] },
        { narration: "Mara hebt den Kopf.", dialogue: [] },
      ],
      history: [
        {
          kind: "action",
          action: "Ich fragte nach der Karawane.",
          narration: "Brok schwieg.",
          dialogue: [],
          outcome: null,
        },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich warte.");
    await orchestrator.idle();

    const firstPrompt = adapter.calls[0]?.messages[0]?.content ?? "";
    expect(firstPrompt).toContain("Brok schwieg.");
    expect(savedHistory).toHaveLength(1);
    expect(savedHistory[0]?.at(-1)).toMatchObject({
      action: "Ich warte.",
      narration: "Brok grunzt.",
    });
  });

  it("announces a non-hesitant influence result without offering a check", async () => {
    const { orchestrator, recorded, rolls } = buildOrchestrator({
      responses: [
        {
          narration: "Brok weigert sich.",
          dialogue: [],
          influence: {
            npcId: "brok",
            interaction: "per",
            feasibility: "hesitant",
            risk: "significant",
          },
          check: { type: "skill", skill: "per", dc: 10, reason: "Auskunft" },
        },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich bitte Brok um ein großes Geheimnis.");
    await orchestrator.idle();

    expect(rolls).toEqual([]);
    expect(recorded.some((entry) => entry.message.type === "checkOffer")).toBe(false);
    expect(notices(recorded).join(" ")).toContain("Brok weist das zurück (ohne Check).");
  });

  it("does not frame a physical attack as a polite social influence result", async () => {
    const { orchestrator, recorded } = buildOrchestrator({
      responses: [
        {
          narration: "Die Faust trifft Brok; die Taverne erstarrt.",
          dialogue: [{ npcId: "brok", text: "Du Bastard!" }],
          influence: {
            npcId: "brok",
            interaction: "itm",
            feasibility: "willing",
            risk: "none",
          },
        },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich schlage Brok mit der Faust ins Gesicht.");
    await orchestrator.idle();

    expect(notices(recorded).join(" ")).not.toContain("geht darauf ein");
    expect(notices(recorded).join(" ")).not.toContain("weist das zurück");
    expect(chatMessages(recorded).some((delivery) => delivery.content.includes("Die Faust trifft Brok"))).toBe(true);
  });

  it("refuses a second turn while the first is still running", async () => {
    const { orchestrator, recorded } = buildOrchestrator({
      responses: [{ narration: "Der DM denkt nach.", dialogue: [] }],
    });

    await orchestrator.load();
    orchestrator.startScene("cli_1");
    orchestrator.handleAction("cli_1", "Zu früh.");
    await orchestrator.idle();

    expect(notices(recorded).join(" ")).toContain("denkt noch");
  });

  it("asks for a PC import before opening the scene", async () => {
    const { orchestrator, recorded } = buildOrchestrator({ responses: [], pc: null });

    orchestrator.startScene("cli_1");
    await orchestrator.idle();

    expect(notices(recorded).join(" ")).toContain("Kein Charakter importiert");
  });

  it("uses the fallback turn when the model never returns valid JSON", async () => {
    const { orchestrator, recorded, logs } = buildOrchestrator({
      responses: ["kein json"],
    });

    await orchestrator.load();
    orchestrator.startScene("cli_1");
    await orchestrator.idle();

    const deliveries = chatMessages(recorded);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.content).toContain("nicht verstanden");
    expect(logs.some((entry) => entry.type === "turn" && entry.fallback === true)).toBe(true);
  });

  it("logs actions and turns into the campaign log", async () => {
    const { orchestrator, logs } = buildOrchestrator({
      responses: [{ narration: "Stille.", dialogue: [] }],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich warte.");
    await orchestrator.idle();

    expect(logs).toEqual([
      { type: "playerAction", clientId: "cli_1", text: "Ich warte." },
      expect.objectContaining({
        type: "turn",
        clientId: "cli_1",
        mode: "action",
        action: "Ich warte.",
        narration: "Stille.",
      }),
    ]);
  });

  it("posts the player's exact words and addresses only the chosen NPCs", async () => {
    const { orchestrator, adapter, recorded } = buildOrchestrator({
      responses: [
        {
          narration: "Beide sehen dich an.",
          dialogue: [{ npcId: "brok", text: "Setz dich." }],
        },
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "@Brok, @Mara: Setzt euch.");
    await orchestrator.idle();

    const deliveries = chatMessages(recorded);
    expect(deliveries[0]).toMatchObject({
      speaker: { alias: "Aelin", actorId: "ActorAelin00001", img: null },
      content: "<p>Setzt euch.</p>",
    });
    expect(deliveries[1]).toMatchObject({ speaker: { alias: "Spielleiter" } });

    const prompt = adapter.calls[0]?.messages[0]?.content ?? "";
    expect(prompt).toContain("# Player speech");
    expect(prompt).toContain("Targets: Brok, Mara");
    expect(prompt).toContain("Setzt euch.");
    expect(prompt).not.toContain("# Player action");
  });

  it("rejects an addressed statement atomically when a target is not present", async () => {
    const { orchestrator, adapter, recorded } = buildOrchestrator({
      responses: [{ narration: "Niemand antwortet.", dialogue: [] }],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "@Brok, @Bork Hallo.");
    await orchestrator.idle();

    expect(adapter.calls).toHaveLength(0);
    expect(chatMessages(recorded)).toHaveLength(0);
    expect(notices(recorded).join(" ")).toContain('Unbekanntes Ziel "@Bork"');
  });

  it("answers OOC in plain text without secrets or a turn JSON call", async () => {
    const { orchestrator, adapter, recorded } = buildOrchestrator({
      responses: ["Vorteil: Du würfelst 2d20 und nimmst den höheren Wert."],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "@DM Wie funktioniert Vorteil?");
    await orchestrator.idle();

    expect(adapter.calls).toHaveLength(1);
    const call = adapter.calls[0];
    expect(call?.system).toContain("out-of-character");
    expect(call?.messages[0]?.content).toContain("Wie funktioniert Vorteil?");
    expect(call?.messages[0]?.content).not.toContain("Hat die Karawane verraten.");
    expect(call?.messages[0]?.content).not.toContain("karawane-ziel");

    const answers = recorded.filter((entry) => entry.message.type === "dmAnswer");
    expect(answers).toHaveLength(1);
    expect(answers[0]?.message).toMatchObject({
      type: "dmAnswer",
      text: "Vorteil: Du würfelst 2d20 und nimmst den höheren Wert.",
    });
    expect(chatMessages(recorded)).toHaveLength(0);
  });

  it("unwraps an accidental JSON OOC answer", async () => {
    const { orchestrator, recorded } = buildOrchestrator({
      responses: ['{"answer":"Vorteil bedeutet zwei d20 würfeln."}'],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "@DM Wie funktioniert Vorteil?");
    await orchestrator.idle();

    const answer = recorded.find((entry) => entry.message.type === "dmAnswer")?.message;
    expect(answer).toMatchObject({
      type: "dmAnswer",
      text: "Vorteil bedeutet zwei d20 würfeln.",
    });
  });

  it("includes recent public turns in OOC context without leaking secrets", async () => {
    const { orchestrator, adapter, recorded } = buildOrchestrator({
      responses: [
        { narration: "Brok senkt die Stimme.", dialogue: [{ npcId: "brok", text: "Drei Goldstücke. Bei Mara." }] },
        "Brok hat öffentlich gesagt, dass er Mara drei Goldstücke schuldet.",
      ],
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "wieviel schulden hast du?");
    await orchestrator.idle();
    orchestrator.handleAction("cli_1", "@DM Wieviel schuldet Brok Mara?");
    await orchestrator.idle();

    expect(adapter.calls).toHaveLength(2);
    const oocPrompt = adapter.calls[1]?.messages[0]?.content ?? "";
    expect(oocPrompt).toContain("# Relevant public history snippets");
    expect(oocPrompt).toContain("Drei Goldstücke. Bei Mara.");
    expect(oocPrompt).toContain("Wieviel schuldet Brok Mara?");
    expect(oocPrompt).not.toContain("Hat die Karawane verraten.");
    expect(oocPrompt).not.toContain("karawane-ziel");
    expect(oocPrompt).not.toContain("Goal:");
    expect(oocPrompt).not.toContain("Stake:");

    const answer = recorded.filter((entry) => entry.message.type === "dmAnswer").at(-1)?.message;
    expect(answer).toMatchObject({
      type: "dmAnswer",
      text: "Brok hat öffentlich gesagt, dass er Mara drei Goldstücke schuldet.",
    });
  });

  it("answers OOC even without a PC or a loaded adventure", async () => {
    const { orchestrator, adapter, recorded } = buildOrchestrator({
      responses: ["Das ist eine reine Regelfrage."],
      pc: null,
      adventure: null,
    });

    orchestrator.handleAction("cli_1", "@DM Was ist ein Gelegenheitsangriff?");
    await orchestrator.idle();

    expect(adapter.calls).toHaveLength(1);
    expect(recorded.some((entry) => entry.message.type === "dmAnswer")).toBe(true);
  });

  it("broadcasts the scene state when the scene opens", async () => {
    const { orchestrator, recorded } = buildOrchestrator({
      responses: [{ narration: "Der Regen fällt.", dialogue: [] }],
    });

    await orchestrator.load();
    orchestrator.startScene("cli_1");
    await orchestrator.idle();

    const states = recorded.flatMap((entry) =>
      entry.message.type === "sceneState" ? [entry.message] : [],
    );
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({
      sceneId: "taverne",
      title: expect.stringContaining("Taverne"),
    });
    expect(states[0]?.presentNpcs.map((npc) => npc.id)).toEqual(["brok", "mara", "vael"]);
  });

  it("applies scene.ended by advancing to the next scene and persisting it", async () => {
    const adventure = `---
format: virtual-dm-adventure
version: 1
title: Test
system: dnd5e
language: de
start: s1
---

# Szene Eins

\`\`\`yaml
type: scene
id: s1
location: "Taverne"
present: [wirt]
\`\`\`

Kurze Szene.

## NPC: Wirt

\`\`\`yaml
type: npc
id: wirt
\`\`\`

Ein freundlicher Wirt.

# Szene Zwei

\`\`\`yaml
type: scene
id: s2
location: "Markt"
present: [haendler]
\`\`\`

Naechste Szene.

## NPC: Haendler

\`\`\`yaml
type: npc
id: haendler
\`\`\`

Ein Haendler.
`;
    const { transport, recorded } = createTransport();
    const logs: Record<string, unknown>[] = [];
    let currentSceneId = "s1";
    const adapter = createMockAdapter({
      responses: [
        { narration: "Die Szene endet.", dialogue: [], scene: { ended: true } },
        { narration: "Der Markt liegt im Morgennebel vor dir.", dialogue: [] },
      ],
    });
    const orchestrator = createOrchestrator({
      adapter,
      transport,
      getPc: () => IMPORTED_PC,
      requestRoll: async () => { throw new Error("no roll"); },
      readAdventure: () => Promise.resolve(adventure),
      appendLog: (entry) => { logs.push(entry); return Promise.resolve(); },
      getCampaign: () => Promise.resolve({ schemaVersion: 1, id: "x", name: "x", system: "dnd5e", systemVersion: "5.x", foundryVersion: "14.371", currentSceneId, beatProgress: [], createdAt: "2026-01-01T00:00:00.000Z" }),
      saveCurrentSceneId: async (sceneId) => { currentSceneId = sceneId; },
      logger: silentLogger,
    });

    await orchestrator.load();
    orchestrator.handleAction("cli_1", "ich gehe");
    await orchestrator.idle();

    expect(currentSceneId).toBe("s2");
    expect(logs.some((entry) => entry.type === "sceneTransition" && entry.toSceneId === "s2")).toBe(true);
    expect(notices(recorded).join(" ")).toContain("Nächste Szene");
    const states = recorded.flatMap((entry) => entry.message.type === "sceneState" ? [entry.message] : []);
    expect(states.at(-1)).toMatchObject({ sceneId: "s2" });
    expect(adapter.calls.length).toBe(2);
    expect(chatMessages(recorded).some((delivery) => delivery.content.includes("Der Markt liegt im Morgennebel"))).toBe(true);
  });
});

describe("player NPC notes", () => {
  it("stores notes by stable player id, never in the public profile", async () => {
    const { orchestrator, recorded, savedProfiles, savedPlayerNotes } = buildOrchestrator({
      responses: [],
      noteOwnerForClient: () => "user-1",
    });
    await orchestrator.load();

    await orchestrator.updateNpcNote("cli_1", "brok", "Nach dem Gespräch mit Mara fragen.");

    expect(savedProfiles.every((profile) => !("playerNote" in profile))).toBe(true);
    expect(savedPlayerNotes.at(-1)?.records[0]).toMatchObject({
      ownerId: "user-1",
      npcId: "brok",
      note: "Nach dem Gespräch mit Mara fragen.",
    });

    const privateMessage = recorded.filter((entry) => entry.message.type === "knownNpcs").at(-1)?.message;
    expect(privateMessage?.type).toBe("knownNpcs");
    if (privateMessage?.type === "knownNpcs") {
      expect(privateMessage.npcs.find((npc) => npc.id === "brok")?.playerNote).toContain("Mara");
      expect(JSON.stringify(privateMessage)).not.toContain("Hat die Karawane selbst verraten");
    }
  });

  it("keeps notes after reconnect and never sends them to another player", async () => {
    const { orchestrator, recorded } = buildOrchestrator({
      responses: [],
      clientIds: ["cli_1", "cli_2", "cli_3"],
      noteOwnerForClient: (clientId) => (clientId === "cli_3" ? "user-2" : "user-1"),
    });
    await orchestrator.load();

    await orchestrator.updateNpcNote("cli_1", "brok", "Nur für mich.");
    const from = recorded.length;
    await orchestrator.sendSceneState();
    const messages = recorded.slice(from).filter((entry) => entry.message.type === "knownNpcs");

    const broadcast = messages.find((entry) => entry.clientId === null)?.message;
    expect(broadcast?.type).toBe("knownNpcs");
    if (broadcast?.type === "knownNpcs") {
      expect(broadcast.npcs.every((npc) => npc.playerNote === "")).toBe(true);
    }

    const reconnected = messages.find((entry) => entry.clientId === "cli_2")?.message;
    expect(reconnected?.type).toBe("knownNpcs");
    if (reconnected?.type === "knownNpcs") {
      expect(reconnected.npcs.find((npc) => npc.id === "brok")?.playerNote).toBe("Nur für mich.");
    }
    expect(messages.some((entry) => entry.clientId === "cli_3")).toBe(false);
  });

  it("rejects unknown NPC ids and clamps the note length", async () => {
    const { orchestrator, recorded, savedPlayerNotes } = buildOrchestrator({ responses: [] });
    await orchestrator.load();

    await orchestrator.updateNpcNote("cli_1", "unknown", "notiz");
    expect(savedPlayerNotes).toEqual([]);
    expect(notices(recorded)).toContain("NPC nicht gefunden.");

    await orchestrator.updateNpcNote("cli_1", "brok", "x".repeat(5000));
    expect(savedPlayerNotes.at(-1)?.records[0]?.note).toHaveLength(4000);
  });
});

describe("player journal edits", () => {
  it("persists provenanced player entries without calling the LLM", async () => {
    const { orchestrator, adapter, recorded, profiles, logs } = buildOrchestrator({ responses: [] });
    await orchestrator.load();
    const from = recorded.length;

    await orchestrator.updateNpcJournal("cli_1", {
      type: "updateNpcJournal",
      npcId: "brok",
      relations: [{ targetNpcId: "vael", label: "misstraut ihm", attitude: "suspicious" }],
      knowledge: ["Beobachtet den Eingang"],
      questIds: ["q-karawane"],
    });

    expect(adapter.calls).toEqual([]);
    expect(recorded.slice(from).some((entry) => entry.clientId === "cli_1" && entry.message.type === "knownNpcs")).toBe(true);
    expect(profiles.find((entry) => entry.npcId === "brok")?.knowledge).toEqual([
      expect.objectContaining({ text: "Beobachtet den Eingang", source: "player" }),
    ]);
    expect(logs.some((entry) => entry.type === "playerJournalEdit")).toBe(true);
  });

  it("rejects unknown NPC ids and invalid targets", async () => {
    const { orchestrator, recorded, profiles } = buildOrchestrator({ responses: [] });
    await orchestrator.load();

    await orchestrator.updateNpcJournal("cli_1", {
      type: "updateNpcJournal",
      npcId: "ghost",
      knowledge: ["Erfunden"],
    });
    expect(notices(recorded)).toContain("NPC nicht gefunden.");

    await orchestrator.updateNpcJournal("cli_1", {
      type: "updateNpcJournal",
      npcId: "brok",
      relations: [{ targetNpcId: "ghost", label: "Erfunden", attitude: "neutral" }],
      knowledge: ["   "],
      questIds: ["q-unknown"],
    });
    expect(profiles.find((entry) => entry.npcId === "brok")?.relations).toEqual([]);
    expect(profiles.find((entry) => entry.npcId === "brok")?.knowledge).toEqual([]);
    expect(profiles.find((entry) => entry.npcId === "brok")?.questIds).toEqual([]);
  });

  it("seeds explicitly public starting relations from adventure.md on load", async () => {
    const markdown = [
      "---",
      "format: virtual-dm-adventure",
      "version: 1",
      'title: "Testbeziehungen"',
      "system: dnd5e",
      "language: de",
      "start: taverne",
      "---",
      "",
      "# Taverne",
      "",
      "```yaml",
      "type: scene",
      "id: taverne",
      "name: Taverne",
      "location: Dorf",
      "objective: Reden",
      "mood: Ruhig",
      "present: [brok]",
      "```",
      "",
      "## NPC: Brok",
      "",
      "```yaml",
      "type: npc",
      "id: brok",
      "name: Brok",
      'ogas: { occupation: "Söldner", goal: "Lohn", attitude: "kühl", stake: "Karawane" }',
      "secrets: [NIEMALS VERÖFFENTLICHEN]",
      "```",
      "",
      "## Bekannte Startbeziehungen",
      "",
      "```yaml",
      "type: knownRelations",
      "relations:",
      '  - { from: brok, to: pc, label: "dein Großvater", attitude: friendly }',
      "```",
    ].join("\n");
    const { orchestrator, recorded, profiles } = buildOrchestrator({ responses: [], adventure: markdown });
    await orchestrator.load();
    await orchestrator.sendSceneState();

    const published = recorded.find((entry) => entry.clientId === null && entry.message.type === "knownNpcs");
    expect(published?.message.type).toBe("knownNpcs");
    const brok = profiles.find((entry) => entry.npcId === "brok");
    expect(brok?.relations).toEqual([
      expect.objectContaining({ targetNpcId: "pc-ActorAelin00001", label: "dein Großvater", source: "adventure" }),
    ]);
    expect(JSON.stringify(published)).not.toContain("NIEMALS VERÖFFENTLICHEN");
  });
});

const EXPLORATION_ADVENTURE = [
  "---",
  "format: virtual-dm-adventure",
  "version: 1",
  'title: "Waldweg nach Thornwald"',
  "system: dnd5e",
  "language: de",
  "start: waldweg-szene",
  "---",
  "",
  "# Waldweg nach Thornwald",
  "",
  "```yaml",
  "type: scene",
  "id: waldweg-szene",
  "name: Waldweg nach Thornwald",
  "location: Waldweg",
  "locationId: waldweg",
  "present: []",
  "beats:",
  "  - { id: waldweg-start, summary: Der Waldweg beginnt, required: true, trigger: { type: scene_entered } }",
  "```",
  "",
  "## Ort: Waldweg",
  "",
  "```yaml",
  "type: location",
  "id: waldweg",
  "exits:",
  '  - { to: thornwald, label: "zum Dorf Thornwald", dc: 12 }',
  "hiddenFacts:",
  '  - { factId: "f-brief", searchDc: 15, skill: per }',
  "```",
  "",
  "Ein verschneiter Pfad zwischen Kiefern.",
  "",
  "## Ort: Thornwald",
  "",
  "```yaml",
  "type: location",
  "id: thornwald",
  "```",
  "",
  "Ein Dorf im Schnee.",
  "",
  "## Fakten",
  "",
  "```yaml",
  "type: facts",
  "items:",
  '  - { id: "f-brief", text: "Unter dem umgestürzten Baum liegt ein verschlüsselter Brief.", secret: true }',
  "```",
].join("\n");

const CAMPAIGN: Campaign = {
  schemaVersion: 1,
  id: "campaign-test",
  name: "Waldweg",
  system: "dnd5e",
  systemVersion: "5.x",
  foundryVersion: "14.371",
  currentSceneId: "waldweg-szene",
  currentLocationId: "waldweg",
  beatProgress: [],
  createdAt: "2026-12-01T00:00:00.000Z",
};

function explorationOffer(recorded: Recorded[]): string {
  const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
  return offer?.type === "checkOffer" ? offer.requestId : "";
}

describe("Exploration Light (§16 Stufe 1)", () => {
  it("offers the authored search DC, hides the hidden fact until success and establishes it afterwards", async () => {
    const { orchestrator, adapter, recorded, rolls, locations, logs, getCampaign } = buildOrchestrator({
      responses: [
        { narration: "Du kniest dich im Schnee nieder und tastest zwischen den Wurzeln." },
        { narration: "Du findest einen verschlüsselten Brief unter dem umgestürzten Baum." },
      ],
      adventure: EXPLORATION_ADVENTURE,
      campaign: CAMPAIGN,
    });
    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich durchsuche den Waldweg nach Hinweisen.");
    await orchestrator.idle();

    // The setup prompt contains the current location but never the hidden fact text or DC.
    const setupPrompt = adapter.calls[0]?.messages[0]?.content ?? "";
    expect(setupPrompt).toContain("# Current location");
    expect(setupPrompt).toContain("Name: Waldweg");
    expect(setupPrompt).toContain("Available exits: zum Dorf Thornwald (Thornwald)");
    expect(setupPrompt).not.toContain("verschlüsselter Brief");
    expect(setupPrompt).not.toContain("SG 15");

    const offer = recorded.find((entry) => entry.message.type === "checkOffer")?.message;
    expect(offer).toMatchObject({
      type: "checkOffer",
      kind: "skill",
      skill: "per",
      dc: 15,
      mode: "normal",
    });
    if (offer?.type === "checkOffer") {
      expect(offer.reason).not.toContain("Brief");
    }
    expect(rolls).toEqual([]);
    expect(chatMessages(recorded).some((delivery) => delivery.content.includes("verschlüsselter Brief"))).toBe(false);

    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: explorationOffer(recorded),
      choice: "roll",
    });
    await orchestrator.idle();

    expect(rolls[0]).toMatchObject({ skill: "per", dc: 15 });
    const aftermathPrompt = adapter.calls[1]?.messages[0]?.content ?? "";
    expect(aftermathPrompt).toContain("Newly discovered (now public, narrate in-world):");
    expect(aftermathPrompt).toContain("Unter dem umgestürzten Baum liegt ein verschlüsselter Brief.");
    expect(locations.find((location) => location.id === "waldweg")?.discovered).toEqual(["f-brief"]);
    expect(getCampaign()?.beatProgress[0]?.establishedFactIds).toEqual(["f-brief"]);
    expect(logs.some((entry) => entry.type === "explorationDiscovery")).toBe(true);
  });

  it("does not reveal a hidden fact on a failed roll", async () => {
    const { orchestrator, adapter, recorded, locations, logs, getCampaign } = buildOrchestrator({
      responses: [
        { narration: "Du suchst zwischen den Wurzeln." },
        { narration: "Nur Kiefernadeln und gefrorener Boden." },
      ],
      adventure: EXPLORATION_ADVENTURE,
      campaign: CAMPAIGN,
      rollOutcome: (request) => ({
        requestId: "chk_fail",
        dc: request.dc,
        label: request.skill ?? request.ability ?? "Check",
        mode: request.mode,
        total: 4,
        die: 1,
        dice: [1],
        modifier: 3,
        formula: "1d20 + 3",
        messageId: "msg-fail",
        success: false,
      }),
    });
    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich durchsuche den Waldweg.");
    await orchestrator.idle();
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: explorationOffer(recorded),
      choice: "roll",
    });
    await orchestrator.idle();

    expect(adapter.calls[1]?.messages[0]?.content).not.toContain("verschlüsselter Brief");
    expect(locations.find((location) => location.id === "waldweg")?.discovered ?? []).toEqual([]);
    expect(logs.some((entry) => entry.type === "explorationDiscovery")).toBe(false);
    expect(getCampaign()?.beatProgress[0]?.establishedFactIds ?? []).toEqual([]);
    expect(chatMessages(recorded).some((delivery) => delivery.content.includes("verschlüsselter Brief"))).toBe(false);
  });

  it("persists the destination on a successful move", async () => {
    const { orchestrator, recorded, rolls, getCampaign, adapter } = buildOrchestrator({
      responses: [
        { narration: "Du folgst dem Pfad hinab ins Tal." },
        { narration: "Vor dir liegen die ersten Häuser von Thornwald." },
      ],
      adventure: EXPLORATION_ADVENTURE,
      campaign: CAMPAIGN,
    });
    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich gehe zum Dorf Thornwald.");
    await orchestrator.idle();

    expect(rolls).toEqual([]);
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: explorationOffer(recorded),
      choice: "roll",
    });
    await orchestrator.idle();

    expect(rolls[0]).toMatchObject({ skill: "per", dc: 12 });
    expect(getCampaign()?.currentLocationId).toBe("thornwald");
    expect(adapter.calls[1]?.messages[0]?.content).toContain("The PC arrived at Thornwald");
  });

  it("lowers the search DC after a failed roll via the investigation clock", async () => {
    let rollCount = 0;
    const { orchestrator, recorded, rolls, ledgers, logs } = buildOrchestrator({
      responses: [
        { narration: "Du suchst zwischen den Wurzeln." },
        { narration: "Nur gefrorener Boden." },
        { narration: "Du tastest dich noch einmal durch das Unterholz." },
        { narration: "Diesmal entdeckst du die Hülle." },
      ],
      adventure: EXPLORATION_ADVENTURE,
      campaign: CAMPAIGN,
      rollOutcome: (request) => {
        rollCount += 1;
        return {
          requestId: `chk_${rollCount}`,
          dc: request.dc,
          label: request.skill ?? request.ability ?? "Check",
          mode: request.mode,
          total: rollCount === 1 ? 4 : 20,
          die: rollCount === 1 ? 1 : 20,
          dice: [rollCount === 1 ? 1 : 20],
          modifier: 0,
          formula: "1d20",
          messageId: `msg-${rollCount}`,
          success: rollCount > 1,
        };
      },
    });
    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich durchsuche den Waldweg.");
    await orchestrator.idle();
    expect(recorded.find((entry) => entry.message.type === "checkOffer")?.message).toMatchObject({ dc: 15 });
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: explorationOffer(recorded),
      choice: "roll",
    });
    await orchestrator.idle();

    expect(ledgers["pc-ActorAelin00001"]?.failedSearches).toEqual({ waldweg: 1 });
    expect(logs.some((entry) => entry.type === "investigationClock" && entry.progress === 1)).toBe(true);

    const beforeSecond = recorded.length;
    orchestrator.handleAction("cli_1", "Ich durchsuche den Waldweg erneut.");
    await orchestrator.idle();
    const secondOffer = recorded.slice(beforeSecond).find((entry) => entry.message.type === "checkOffer")?.message;
    expect(secondOffer).toMatchObject({ dc: 13, skill: "per" });
    expect(rolls).toHaveLength(1);

    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: explorationOffer(recorded.slice(beforeSecond)),
      choice: "roll",
    });
    await orchestrator.idle();

    expect(ledgers["pc-ActorAelin00001"]?.discoveredFactIds).toEqual(["f-brief"]);
    expect(ledgers["pc-ActorAelin00001"]?.failedSearches).toEqual({});
  });

  it("shows the location and PC discoveries only on that client's sceneState", async () => {
    const { orchestrator, recorded } = buildOrchestrator({
      responses: [
        { narration: "Du kniest dich im Schnee nieder." },
        { narration: "Du findest den verschlüsselten Brief." },
      ],
      adventure: EXPLORATION_ADVENTURE,
      campaign: CAMPAIGN,
    });
    await orchestrator.load();
    orchestrator.handleAction("cli_1", "Ich durchsuche den Waldweg.");
    await orchestrator.idle();
    orchestrator.handleCheckDecision("cli_1", {
      type: "checkDecision",
      requestId: explorationOffer(recorded),
      choice: "roll",
    });
    await orchestrator.idle();

    const states = recorded.flatMap((entry) =>
      entry.message.type === "sceneState" ? [entry] : [],
    );
    const personal = states.filter((entry) => entry.clientId === "cli_1").at(-1)?.message;
    expect(personal).toMatchObject({ type: "sceneState", locationName: "Waldweg" });
    if (personal?.type === "sceneState") {
      expect(personal.discoveries).toContain("Unter dem umgestürzten Baum liegt ein verschlüsselter Brief.");
    }
    const broadcasts = states.filter((entry) => entry.clientId === null);
    expect(broadcasts.every((entry) => entry.message.type === "sceneState" && (entry.message.discoveries ?? []).length === 0)).toBe(true);
  });
});

describe("server-owned combat (§16 Stufe 3)", () => {
  const COMBAT_ADVENTURE = [
    "---",
    "format: virtual-dm-adventure",
    "version: 1",
    'title: "Waldräuber-Überfall"',
    "system: dnd5e",
    "language: de",
    "start: ueberfall",
    "---",
    "",
    "# Überfall",
    "",
    "```yaml",
    "type: scene",
    "id: ueberfall",
    "name: Überfall",
    "location: Waldweg",
    "present: []",
    "enemies: [bandit]",
    "```",
    "",
    "Der Weg ist blockiert.",
    "",
    "## Gegner: Waldräuber",
    "",
    "```yaml",
    "type: enemy",
    "id: bandit",
    "name: Waldräuber",
    "ac: 12",
    "hp: 11",
    "initiativeBonus: 0",
    "attacks:",
    '  - { id: klinge, name: Klinge, toHit: 2, damage: "1d4" }',
    "```",
    "",
    "Ein bewaffneter Räuber.",
  ].join("\n");

  it("starts an encounter on scene opening, blocks free text and resolves panel actions", async () => {
    const { orchestrator, adapter, recorded, logs, getEncounter } = buildOrchestrator({
      responses: [{ narration: "Ein Räuber springt aus dem Gebüsch." }],
      adventure: COMBAT_ADVENTURE,
    });
    await orchestrator.load();
    orchestrator.startScene("cli_1");
    await orchestrator.idle();

    const encounter = getEncounter();
    expect(encounter?.status).toBe("active");
    expect(encounter?.sceneId).toBe("ueberfall");
    expect(encounter?.combatants.map((candidate) => candidate.name)).toEqual(["Aelin", "Waldräuber"]);
    expect(recorded.some((entry) => entry.message.type === "combatState")).toBe(true);

    const callsBefore = adapter.calls.length;
    orchestrator.handleAction("cli_1", "Ich schlage den Räuber.");
    await orchestrator.idle();
    expect(adapter.calls.length).toBe(callsBefore);
    expect(notices(recorded).some((text) => text.includes("Kampf aktiv"))).toBe(true);

    await orchestrator.handleCombatAction("cli_1", {
      type: "combatAction",
      encounterId: encounter!.id,
      action: "dodge",
    });
    expect(logs.some((entry) => entry.type === "combatAction")).toBe(true);
    expect(getEncounter()?.status).toBe("active");
    expect(recorded.some((entry) => entry.message.type === "postChat")).toBe(true);

    // Reconnect receives the active encounter again.
    const beforeConnect = recorded.length;
    await orchestrator.sendSceneState("cli_1");
    expect(recorded.slice(beforeConnect).some((entry) => entry.message.type === "combatState")).toBe(true);

    await orchestrator.handleCombatAction("cli_1", {
      type: "combatAction",
      encounterId: "enc_wrong",
      action: "dodge",
    });
    expect(notices(recorded).some((text) => text.includes("nicht mehr aktuell"))).toBe(true);
  });
});

describe("pcDomainId", () => {
  it("keeps the Foundry actor id filename-safe and prefixed", () => {
    expect(pcDomainId("ActorAelin00001")).toBe("pc-ActorAelin00001");
    expect(pcDomainId("../../evil id")).toBe("pc-..-..-evil-id");
  });
});
