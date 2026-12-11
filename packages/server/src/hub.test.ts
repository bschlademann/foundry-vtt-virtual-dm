import { PROTOCOL_VERSION, type ServerMessage } from "@virtual-dm/shared";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";

import { startHub, type Hub } from "./hub";
import { silentLogger } from "./logger";

const TOKEN = "test-token";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    await cleanup?.();
  }
});

async function startTestHub(): Promise<Hub> {
  const hub = await startHub({ port: 0, token: TOKEN, logger: silentLogger });
  cleanups.push(() => hub.close());
  return hub;
}

function openSocket(hub: Hub, origin?: string): WebSocket {
  const socket = new WebSocket(`ws://127.0.0.1:${hub.port}`, origin ? { origin } : {});
  cleanups.push(() => {
    socket.terminate();
  });
  return socket;
}

function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
}

function nextMessage(socket: WebSocket, timeoutMs = 2000): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for a message")), timeoutMs);
    socket.once("message", (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(data)) as ServerMessage);
    });
  });
}

function closed(socket: WebSocket, timeoutMs = 2000): Promise<number> {
  return new Promise((resolve, reject) => {
    if (socket.readyState === WebSocket.CLOSED) {
      resolve(1008);
      return;
    }
    const timer = setTimeout(() => reject(new Error("Timed out waiting for close")), timeoutMs);
    socket.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function sendJson(socket: WebSocket, value: unknown): void {
  socket.send(JSON.stringify(value));
}

function hello(token = TOKEN): Record<string, unknown> {
  return {
    type: "hello",
    protocol: PROTOCOL_VERSION,
    token,
    client: { name: "vitest", version: "0.0.0" },
  };
}

describe("startHub", () => {
  it("refuses to start without a token", async () => {
    await expect(startHub({ port: 0, token: "", logger: silentLogger })).rejects.toThrow(
      /TOKEN is required/,
    );
  });

  it("rejects a wrong token with an unauthorized error", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    sendJson(socket, hello("wrong-token"));

    await expect(nextMessage(socket)).resolves.toMatchObject({
      type: "error",
      code: "unauthorized",
    });
    await expect(closed(socket)).resolves.toBe(1008);
  });

  it("answers an empty token with unauthorized instead of a protocol error", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    sendJson(socket, hello(""));

    const message = await nextMessage(socket);
    expect(message).toMatchObject({ type: "error", code: "unauthorized" });
    expect((message as { message: string }).message).toContain("No token provided");
    await expect(closed(socket)).resolves.toBe(1008);
  });

  it("names the failing field when a message breaks the schema", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    sendJson(socket, {
      type: "hello",
      protocol: PROTOCOL_VERSION,
      token: TOKEN,
      client: { name: "vitest" },
    });

    const message = await nextMessage(socket);
    expect(message).toMatchObject({ type: "error", code: "protocol" });
    expect((message as { message: string }).message).toContain("client.version");
    await expect(closed(socket)).resolves.toBe(1008);
  });

  it("accepts the correct token and answers pings", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    sendJson(socket, hello());
    await expect(nextMessage(socket)).resolves.toMatchObject({
      type: "welcome",
      protocol: PROTOCOL_VERSION,
      campaignId: null,
    });

    sendJson(socket, { type: "ping", at: 1234 });
    await expect(nextMessage(socket)).resolves.toEqual({ type: "pong", at: 1234 });
  });

  it("notifies connect handlers after a successful hello", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    const connected = new Promise<string>((resolve) => {
      hub.onConnect((client) => resolve(client.id));
    });

    sendJson(socket, hello());
    await expect(nextMessage(socket)).resolves.toMatchObject({ type: "welcome" });
    await expect(connected).resolves.toMatch(/^cli_/);
  });

  it("rejects any message before the hello handshake", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    sendJson(socket, { type: "ping", at: 1 });

    await expect(nextMessage(socket)).resolves.toMatchObject({
      type: "error",
      code: "protocol",
    });
    await expect(closed(socket)).resolves.toBe(1008);
  });

  it("rejects invalid JSON", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    socket.send("this is not json");

    await expect(nextMessage(socket)).resolves.toMatchObject({
      type: "error",
      code: "protocol",
    });
    await expect(closed(socket)).resolves.toBe(1008);
  });

  it("rejects non-loopback origins", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub, "http://evil.example");

    await expect(closed(socket)).resolves.toBe(1008);
  });

  it("forwards post-handshake messages to handlers and delivers replies", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);

    sendJson(socket, hello());
    await nextMessage(socket);

    const received = new Promise<{ id: string; type: string }>((resolve) => {
      hub.onMessage((client, message) => resolve({ id: client.id, type: message.type }));
    });

    sendJson(socket, { type: "requestCheck", kind: "skill", skill: "per", dc: 12 });
    const event = await received;
    expect(event.type).toBe("requestCheck");
    expect(event.id).toMatch(/^cli_/);
    expect(hub.clientCount).toBe(1);

    expect(hub.sendTo(event.id, { type: "notice", text: "hallo" })).toBe(true);
    await expect(nextMessage(socket)).resolves.toEqual({ type: "notice", text: "hallo" });
  });

  it("reports unknown client ids to sendTo", async () => {
    const hub = await startTestHub();
    expect(hub.sendTo("cli_missing", { type: "notice", text: "x" })).toBe(false);
  });

  it("notifies disconnect handlers", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);
    sendJson(socket, hello());
    await nextMessage(socket);

    const gone = new Promise<string>((resolve) => {
      hub.onDisconnect((client) => resolve(client.id));
    });
    socket.close();
    await expect(gone).resolves.toMatch(/^cli_/);
    expect(hub.clientCount).toBe(0);
  });

  it("rejects a second hello on an authenticated connection", async () => {
    const hub = await startTestHub();
    const socket = openSocket(hub);
    await opened(socket);
    sendJson(socket, hello());
    await nextMessage(socket);

    sendJson(socket, hello());
    await expect(nextMessage(socket)).resolves.toMatchObject({
      type: "error",
      code: "protocol",
    });
    await expect(closed(socket)).resolves.toBe(1008);
  });
});
