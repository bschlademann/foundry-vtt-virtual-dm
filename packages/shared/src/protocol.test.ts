import { describe, expect, it } from "vitest";

import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  ServerMessageSchema,
  type ClientMessage,
} from "./protocol";

const hello: ClientMessage = {
  type: "hello",
  protocol: PROTOCOL_VERSION,
  token: "secret",
  client: { name: "foundry-module", version: "0.1.0" },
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
});
