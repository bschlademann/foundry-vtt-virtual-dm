import { readFile } from "node:fs/promises";

import {
  PROTOCOL_VERSION,
  ServerMessageSchema,
  type PcSheet,
  type ServerMessage,
} from "@virtual-dm/shared";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";

import { createBridge } from "../bridge";
import { startHub, type Hub } from "../hub";
import { createMockAdapter } from "../llm/mock";
import { silentLogger } from "../logger";
import { createOrchestrator } from "./orchestrator";

const TOKEN = "integration-token";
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
  saves: {},
  skills: [{ key: "itm", ability: "cha", total: 6, proficient: 1, passive: null }],
  items: [],
};

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    await cleanup?.();
  }
});

interface Wire {
  socket: WebSocket;
  messages: ServerMessage[];
  send(message: unknown): void;
  waitFor<T extends ServerMessage["type"]>(
    type: T,
    extra?: (message: Extract<ServerMessage, { type: T }>) => boolean,
    timeoutMs?: number,
  ): Promise<Extract<ServerMessage, { type: T }>>;
}

async function connect(hub: Hub): Promise<Wire> {
  const socket = new WebSocket(`ws://127.0.0.1:${hub.port}`);
  const messages: ServerMessage[] = [];
  let cursor = 0;

  cleanups.push(() => socket.terminate());

  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });

  socket.on("message", (data) => {
    const parsed = ServerMessageSchema.safeParse(JSON.parse(String(data)));
    if (parsed.success) {
      messages.push(parsed.data);
    }
  });

  return {
    socket,
    messages,
    send(message) {
      socket.send(JSON.stringify(message));
    },
    async waitFor(type, extra, timeoutMs = 3_000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const index = messages.findIndex(
          (message, candidate) =>
            candidate >= cursor &&
            message.type === type &&
            (extra === undefined ||
              extra(message as Extract<ServerMessage, { type: typeof type }>)),
        );
        if (index >= 0) {
          cursor = index + 1;
          return messages[index] as Extract<ServerMessage, { type: typeof type }>;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(
        `Timed out waiting for ${type}. Received: ${messages.map((message) => message.type).join(", ")}`,
      );
    },
  };
}

async function startTestServer() {
  const hub = await startHub({ port: 0, token: TOKEN, logger: silentLogger });
  cleanups.push(() => hub.close());

  const transport = {
    sendTo: (clientId: string, message: ServerMessage) => hub.sendTo(clientId, message),
    broadcast: (message: ServerMessage) => hub.broadcast(message),
  };
  const bridge = createBridge({ transport, logger: silentLogger });

  const adapter = createMockAdapter({
    responses: [
      {
        narration: "Der Regen prasselt gegen die Butzenscheiben.",
        dialogue: [{ npcId: "brok", text: "Was willst du hier?" }],
      },
      {
        narration: "Brok mustert dich von oben bis unten.",
        dialogue: [],
        check: { type: "skill", skill: "itm", dc: 99, reason: "Brok einschüchtern", rollMode: "advantage" },
      },
      {
        narration: "Brok hebt den Krug und nickt.",
        dialogue: [{ npcId: "brok", text: "Dann setz dich." }],
      },
      {
        narration: "Brok schiebt dir einen Hocker hin.",
        dialogue: [{ npcId: "brok", text: "Setz dich endlich." }],
      },
      "Vorteil bedeutet: Du würfelst 2d20 und nimmst den höheren Wert.",
    ],
  });

  const orchestrator = createOrchestrator({
    adapter,
    transport,
    getPc: () => bridge.pc,
    requestRoll: (clientId, request) => bridge.requestRoll(clientId, request),
    readAdventure: () => readFile(FIXTURE, "utf8"),
    logger: silentLogger,
  });

  hub.onConnect((client) => void orchestrator.sendSceneState(client.id));
  hub.onMessage((client, message) => {
    switch (message.type) {
      case "playerAction":
        orchestrator.handleAction(client.id, message.text);
        return;
      case "startScene":
        orchestrator.startScene(client.id);
        return;
      case "checkDecision":
        orchestrator.handleCheckDecision(client.id, message);
        return;
      default:
        bridge.handle(client.id, message);
    }
  });
  hub.onDisconnect((client) => bridge.onDisconnect(client.id));

  await orchestrator.load();

  return { hub, orchestrator };
}

describe("orchestrator integration", () => {
  it("runs import, scene start, action and Foundry-rolled check over the wire", async () => {
    const { hub } = await startTestServer();
    const wire = await connect(hub);

    wire.send({
      type: "hello",
      protocol: PROTOCOL_VERSION,
      token: TOKEN,
      client: { name: "test-module", version: "0.1.0" },
    });
    await wire.waitFor("welcome");

    const sceneState = await wire.waitFor("sceneState");
    expect(sceneState.presentNpcs.map((npc) => npc.id)).toEqual(["brok", "mara", "vael"]);

    wire.send({ type: "actorImport", actorId: "ActorAelin00001", sheet: PC_SHEET });
    const imported = await wire.waitFor("notice");
    expect(imported.text).toContain("PC importiert: Aelin");

    wire.send({ type: "startScene" });
    const opening = await wire.waitFor("postChat");
    expect(opening.messages[0]).toMatchObject({ speaker: { alias: "Spielleiter" } });
    expect(opening.messages[0]?.content).toContain("Butzenscheiben");
    expect(opening.messages[1]).toMatchObject({ speaker: { alias: "Brok" } });
    expect(opening.messages[1]?.content).toContain("Was willst du hier?");

    const known = await wire.waitFor(
      "knownNpcs",
      (message) => message.npcs.length > 0,
    );
    expect(known.npcs.map((npc) => npc.id)).toEqual(["brok", "mara", "vael"]);
    expect(known.npcs.every((npc) => npc.firstSeenAt !== null)).toBe(true);

    wire.send({ type: "playerAction", text: "Ich baue mich vor Brok auf." });

    const offer = await wire.waitFor("checkOffer");
    expect(offer).toMatchObject({
      kind: "skill",
      skill: "itm",
      dc: 30,
      label: "Einschüchtern",
      mode: "advantage",
    });

    wire.send({ type: "checkDecision", requestId: offer.requestId, choice: "roll" });

    const rollRequest = await wire.waitFor("rollCheck");
    expect(rollRequest).toMatchObject({
      actorId: "ActorAelin00001",
      kind: "skill",
      skill: "itm",
      dc: 30,
      mode: "advantage",
    });

    wire.send({
      type: "checkResult",
      requestId: rollRequest.requestId,
      mode: "advantage",
      total: 18,
      die: 12,
      dice: [12, 7],
      modifier: 6,
      formula: "2d20kh1 + 6",
      messageId: "msg-1",
    });

    const verdict = await wire.waitFor("postChat", (message) =>
      message.messages.some((delivery) => delivery.content.includes("gegen SG 30")),
    );
    expect(verdict.messages[0]?.content).toContain("Misserfolg");
    expect(verdict.messages[0]?.content).toContain("12, 7");
    expect(verdict.messages[0]?.content).toContain("Vorteil");

    const aftermath = await wire.waitFor("postChat", (message) =>
      message.messages.some((delivery) =>
        delivery.content.includes("Brok hebt den Krug und nickt"),
      ),
    );
    expect(aftermath.messages[0]).toMatchObject({ speaker: { alias: "Spielleiter" } });
    expect(
      aftermath.messages.some(
        (delivery) =>
          delivery.speaker.alias === "Brok" && delivery.content.includes("Dann setz dich"),
      ),
    ).toBe(true);

    wire.send({ type: "playerAction", text: "@Brok Setzt euch." });
    const spoken = await wire.waitFor("postChat", (message) =>
      message.messages.some((delivery) => delivery.speaker.alias === "Aelin"),
    );
    expect(spoken.messages[0]).toMatchObject({
      speaker: { alias: "Aelin", actorId: "ActorAelin00001" },
    });
    expect(spoken.messages[0]?.content).toContain("Setzt euch.");

    const speechReply = await wire.waitFor("postChat", (message) =>
      message.messages.some((delivery) => delivery.content.includes("Setz dich endlich.")),
    );
    expect(speechReply.messages.some((delivery) => delivery.speaker.alias === "Brok")).toBe(true);

    wire.send({ type: "playerAction", text: "@DM Was ist Vorteil?" });
    const answer = await wire.waitFor("dmAnswer");
    expect(answer.text).toContain("2d20");

    wire.socket.close();
  });
});
