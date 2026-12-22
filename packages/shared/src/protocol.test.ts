import { describe, expect, it } from "vitest";

import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  PcSheetSchema,
  ServerMessageSchema,
  type ClientMessage,
  type PcSheet,
} from "./protocol";

const hello: ClientMessage = {
  type: "hello",
  protocol: PROTOCOL_VERSION,
  token: "secret",
  client: { name: "foundry-module", version: "0.1.0" },
};

const sheet: PcSheet = {
  name: "Aelin",
  img: null,
  level: 3,
  classes: ["Schurkin"],
  species: "Halbelf",
  hp: { value: 21, max: 24, temp: 0 },
  ac: 15,
  profBonus: 2,
  abilities: { str: 10, dex: 16, con: 12, int: 13, wis: 12, cha: 14 },
  saves: {
    dex: { total: 5, proficient: 1 },
    int: { total: 3, proficient: 1 },
  },
  skills: [
    { key: "ste", ability: "dex", total: 7, proficient: 2, passive: null },
    { key: "per", ability: "cha", total: 6, proficient: 1, passive: null },
  ],
  items: [{ name: "Dolch", type: "weapon", quantity: 1, equipped: true }],
};

describe("ClientMessageSchema", () => {
  it("accepts a valid hello", () => {
    expect(ClientMessageSchema.parse(hello)).toEqual(hello);
  });

  it("accepts a ping", () => {
    const ping: ClientMessage = { type: "ping", at: 1234 };
    expect(ClientMessageSchema.parse(ping)).toEqual(ping);
  });

  it("rejects a different protocol version", () => {
    const result = ClientMessageSchema.safeParse({ ...hello, protocol: 99 });
    expect(result.success).toBe(false);
  });

  it("accepts an empty token so the hub can answer with unauthorized", () => {
    const result = ClientMessageSchema.safeParse({ ...hello, token: "" });
    expect(result.success).toBe(true);
  });

  it("rejects an oversized token", () => {
    const result = ClientMessageSchema.safeParse({ ...hello, token: "x".repeat(513) });
    expect(result.success).toBe(false);
  });

  it("rejects unknown message types", () => {
    const result = ClientMessageSchema.safeParse({ type: "shutdown" });
    expect(result.success).toBe(false);
  });

  it("accepts an actor import with the normalised sheet", () => {
    const message = { type: "actorImport", actorId: "abc123", sheet };
    expect(ClientMessageSchema.parse(message)).toEqual(message);
  });

  it("rejects an actor import with an invalid skill key", () => {
    const message = {
      type: "actorImport",
      actorId: "abc123",
      sheet: {
        ...sheet,
        skills: [{ key: "fly", ability: "dex", total: 7, proficient: 0, passive: null }],
      },
    };
    expect(ClientMessageSchema.safeParse(message).success).toBe(false);
  });

  it("accepts a trimmed player action", () => {
    const message = { type: "playerAction", text: "  Ich setze mich zu Brok.  " };
    expect(ClientMessageSchema.parse(message)).toEqual({
      type: "playerAction",
      text: "Ich setze mich zu Brok.",
    });
  });

  it("rejects an empty player action", () => {
    expect(ClientMessageSchema.safeParse({ type: "playerAction", text: "   " }).success).toBe(
      false,
    );
  });

  it("rejects an oversized player action", () => {
    expect(
      ClientMessageSchema.safeParse({ type: "playerAction", text: "x".repeat(2001) }).success,
    ).toBe(false);
  });

  it("accepts a scene start command", () => {
    const message = { type: "startScene" };
    expect(ClientMessageSchema.parse(message)).toEqual(message);
  });

  it("accepts a skill check request", () => {
    const message = { type: "requestCheck", kind: "skill", skill: "itm", dc: 14 };
    expect(ClientMessageSchema.parse(message)).toEqual(message);
  });

  it("defaults the check kind to skill", () => {
    const parsed = ClientMessageSchema.parse({ type: "requestCheck", skill: "per" });
    expect(parsed).toMatchObject({ kind: "skill" });
  });

  it("rejects a skill check without a skill", () => {
    expect(ClientMessageSchema.safeParse({ type: "requestCheck", kind: "skill" }).success).toBe(
      false,
    );
  });

  it("rejects an ability check without an ability", () => {
    expect(ClientMessageSchema.safeParse({ type: "requestCheck", kind: "ability" }).success).toBe(
      false,
    );
  });

  it("accepts a check result with roll mode and dice", () => {
    const message = {
      type: "checkResult",
      requestId: "req-1",
      mode: "advantage",
      total: 17,
      die: 13,
      dice: [13, 7],
      modifier: 4,
      formula: "2d20kh1 + 4",
      messageId: "msg-1",
    };
    expect(ClientMessageSchema.parse(message)).toEqual(message);
  });

  it("accepts a roll or cancel decision for an offered check", () => {
    const roll = { type: "checkDecision", requestId: "offer-1", choice: "roll" };
    const cancel = { type: "checkDecision", requestId: "offer-1", choice: "cancel" };
    expect(ClientMessageSchema.parse(roll)).toEqual(roll);
    expect(ClientMessageSchema.parse(cancel)).toEqual(cancel);
  });

  it("rejects an unknown roll choice", () => {
    expect(
      ClientMessageSchema.safeParse({
        type: "checkDecision",
        requestId: "offer-1",
        choice: "lucky",
      }).success,
    ).toBe(false);
  });

  it("accepts a check error", () => {
    const message = { type: "checkError", requestId: "req-1", message: "kein Ergebnis" };
    expect(ClientMessageSchema.parse(message)).toEqual(message);
  });
});

describe("PcSheetSchema", () => {
  it("accepts the sample sheet", () => {
    expect(PcSheetSchema.parse(sheet)).toEqual(sheet);
  });

  it("rejects an unknown ability key", () => {
    const result = PcSheetSchema.safeParse({
      ...sheet,
      abilities: { ...sheet.abilities, luck: 3 },
    });
    expect(result.success).toBe(false);
  });
});

describe("ServerMessageSchema", () => {
  it("accepts a welcome", () => {
    const welcome = {
      type: "welcome",
      protocol: PROTOCOL_VERSION,
      serverVersion: "0.1.0",
      campaignId: null,
    };
    expect(ServerMessageSchema.parse(welcome)).toEqual(welcome);
  });

  it("accepts a pong", () => {
    const pong = { type: "pong", at: 42 };
    expect(ServerMessageSchema.parse(pong)).toEqual(pong);
  });

  it("accepts an error", () => {
    const error = { type: "error", code: "unauthorized", message: "bad token" };
    expect(ServerMessageSchema.parse(error)).toEqual(error);
  });

  it("rejects an unknown error code", () => {
    const result = ServerMessageSchema.safeParse({
      type: "error",
      code: "exploded",
      message: "boom",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a roll check", () => {
    const roll = {
      type: "rollCheck",
      requestId: "req-1",
      actorId: "abc123",
      kind: "skill",
      skill: "itm",
      ability: null,
      dc: 14,
      reason: "Brok einschüchtern",
      mode: "normal",
    };
    expect(ServerMessageSchema.parse(roll)).toEqual(roll);
  });

  it("accepts a check offer with a server-determined roll mode", () => {
    const offer = {
      type: "checkOffer",
      requestId: "offer-1",
      kind: "skill",
      skill: "itm",
      ability: null,
      dc: 14,
      label: "Einschüchtern",
      reason: "Brok einschüchtern",
      mode: "advantage",
    };
    expect(ServerMessageSchema.parse(offer)).toEqual(offer);
    expect(ServerMessageSchema.parse({ ...offer, expiresAt: "2026-12-11T12:00:00.000Z" })).toEqual(
      offer,
    );
  });

  it("accepts chat deliveries", () => {
    const post = {
      type: "postChat",
      messages: [
        {
          speaker: { alias: "Brok", actorId: "npc-brok", img: null },
          content: "<p>Was willst du?</p>",
        },
      ],
    };
    expect(ServerMessageSchema.parse(post)).toEqual(post);
  });

  it("accepts a notice", () => {
    const notice = { type: "notice", text: "PC importiert: Aelin" };
    expect(ServerMessageSchema.parse(notice)).toEqual(notice);
  });

  it("accepts scene state with present NPCs", () => {
    const sceneState = {
      type: "sceneState",
      sceneId: "taverne",
      title: "Taverne „Zum Grünen Drachen“",
      presentNpcs: [{ id: "brok", name: "Brok", occupation: "Söldner", img: null }],
    };
    expect(ServerMessageSchema.parse(sceneState)).toEqual(sceneState);
  });

  it("accepts an empty scene state", () => {
    const sceneState = {
      type: "sceneState",
      sceneId: null,
      title: null,
      presentNpcs: [],
    };
    expect(ServerMessageSchema.parse(sceneState)).toEqual(sceneState);
  });

  it("accepts an out-of-character answer", () => {
    const answer = { type: "dmAnswer", text: "Vorteil bedeutet: 2d20, den höheren Wert." };
    expect(ServerMessageSchema.parse(answer)).toEqual(answer);
  });

  it("rejects an empty out-of-character answer", () => {
    expect(ServerMessageSchema.safeParse({ type: "dmAnswer", text: "   " }).success).toBe(false);
  });

  it("accepts offline TTS audio", () => {
    const audio = {
      type: "ttsAudio",
      id: "tts-1",
      speaker: "Brok",
      mimeType: "audio/wav",
      audio: "UklGRg==",
    };
    expect(ServerMessageSchema.parse(audio)).toEqual(audio);
  });

  it("rejects TTS audio without base64 data", () => {
    const result = ServerMessageSchema.safeParse({
      type: "ttsAudio",
      id: "tts-1",
      speaker: "Brok",
      mimeType: "audio/wav",
      audio: "not base64!",
    });
    expect(result.success).toBe(false);
  });
});
