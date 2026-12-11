import type { PcSheet, ServerMessage } from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import { createBridge, RollError, type BridgeTransport, type ImportedPc } from "./bridge";
import { silentLogger } from "./logger";

const sheet: PcSheet = {
  name: "Aelin",
  img: null,
  level: 3,
  classes: ["Schurkin"],
  species: "Halbelf",
  hp: { value: 21, max: 24, temp: 0 },
  ac: 15,
  profBonus: 2,
  abilities: { dex: 16, cha: 14 },
  saves: { dex: { total: 5, proficient: 1 } },
  skills: [{ key: "itm", ability: "cha", total: 6, proficient: 1, passive: null }],
  items: [],
};

interface Sent {
  to: string | null;
  message: ServerMessage;
}

function createTransport(deliverable = true): BridgeTransport & { sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    sendTo(clientId, message) {
      sent.push({ to: clientId, message });
      return deliverable;
    },
    broadcast(message) {
      sent.push({ to: null, message });
      return 1;
    },
  };
}

let counter = 0;

function createTestBridge(
  overrides: Partial<{ checkTimeoutMs: number; deliverable: boolean }> = {},
): {
  bridge: ReturnType<typeof createBridge>;
  transport: ReturnType<typeof createTransport>;
  pc(): ImportedPc | null;
} {
  const transport = createTransport(overrides.deliverable ?? true);
  const bridge = createBridge({
    transport,
    logger: silentLogger,
    randomId: () => `id-${(counter += 1)}`,
    ...(overrides.checkTimeoutMs !== undefined ? { checkTimeoutMs: overrides.checkTimeoutMs } : {}),
  });
  return { bridge, transport, pc: () => bridge.pc };
}

function imports(bridge: ReturnType<typeof createBridge>, clientId = "cli_1"): void {
  bridge.handle(clientId, { type: "actorImport", actorId: "actor-1", sheet });
}

function lastMessage(transport: ReturnType<typeof createTransport>): ServerMessage {
  const entry = transport.sent.at(-1);
  if (!entry) {
    throw new Error("no message was sent");
  }
  return entry.message;
}

describe("createBridge", () => {
  it("refuses to request a check before a PC was imported", () => {
    const { bridge, transport } = createTestBridge();

    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 12 });

    expect(transport.sent).toHaveLength(1);
    expect(lastMessage(transport)).toMatchObject({ type: "notice" });
    expect((lastMessage(transport) as { text: string }).text).toContain("Kein Charakter");
  });

  it("stores the imported PC and confirms it", () => {
    const { bridge, transport, pc } = createTestBridge();

    imports(bridge);

    expect(pc()).toMatchObject({
      foundryActorId: "actor-1",
      sheet: { name: "Aelin", level: 3 },
    });
    expect(lastMessage(transport)).toMatchObject({ type: "notice" });
    expect((lastMessage(transport) as { text: string }).text).toContain("Aelin");
  });

  it("asks Foundry to roll with the clamped DC and a German label", () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    transport.sent.length = 0;

    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 99 });

    expect(lastMessage(transport)).toMatchObject({
      type: "rollCheck",
      actorId: "actor-1",
      kind: "skill",
      skill: "itm",
      ability: null,
      dc: 30,
      reason: "Einschüchtern gegen SG 30",
      mode: "normal",
    });
    expect(transport.sent[0]?.to).toBe("cli_1");
  });

  it("clamps a low DC to 5", () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    transport.sent.length = 0;

    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "per", dc: 1 });

    expect(lastMessage(transport)).toMatchObject({ type: "rollCheck", dc: 5 });
  });

  it("derives success from the reported total and posts a chat line", () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 14 });
    const request = lastMessage(transport) as { requestId: string };
    transport.sent.length = 0;

    bridge.handle("cli_1", {
      type: "checkResult",
      requestId: request.requestId,
      mode: "normal",
      total: 17,
      die: 13,
      dice: [13],
      modifier: 4,
      formula: "1d20 + 4",
      messageId: "msg-1",
    });

    expect(bridge.pendingChecks).toBe(0);
    expect(lastMessage(transport)).toMatchObject({ type: "postChat" });
    const content = JSON.stringify(lastMessage(transport));
    expect(content).toContain("Einschüchtern");
    expect(content).toContain("17 gegen SG 14");
    expect(content).toContain("Erfolg");
    // The auto-generated reason must not be repeated as a second paragraph.
    expect(content.split("Einschüchtern").length - 1).toBe(1);
  });

  it("reports a failure when the total misses the DC", () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 14 });
    const request = lastMessage(transport) as { requestId: string };

    bridge.handle("cli_1", {
      type: "checkResult",
      requestId: request.requestId,
      mode: "normal",
      total: 9,
      die: 5,
      dice: [5],
      modifier: 4,
      formula: "1d20 + 4",
      messageId: null,
    });

    expect(JSON.stringify(lastMessage(transport))).toContain("Misserfolg");
  });

  it("escapes HTML in the check reason", () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    bridge.handle("cli_1", {
      type: "requestCheck",
      kind: "skill",
      skill: "itm",
      dc: 12,
      reason: "<script>alert(1)</script>",
    });
    const request = lastMessage(transport) as { requestId: string };

    bridge.handle("cli_1", {
      type: "checkResult",
      requestId: request.requestId,
      mode: "normal",
      total: 12,
      die: 10,
      dice: [10],
      modifier: 2,
      formula: "1d20 + 2",
      messageId: null,
    });

    const content = JSON.stringify(lastMessage(transport));
    expect(content).not.toContain("<script>");
    expect(content).toContain("&lt;script&gt;");
  });

  it("clears the pending check and notifies when Foundry reports an error", () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 12 });
    const request = lastMessage(transport) as { requestId: string };
    transport.sent.length = 0;

    bridge.handle("cli_1", {
      type: "checkError",
      requestId: request.requestId,
      message: "Foundry lieferte kein Ergebnis",
    });

    expect(bridge.pendingChecks).toBe(0);
    expect(lastMessage(transport)).toMatchObject({ type: "notice" });
    expect((lastMessage(transport) as { text: string }).text).toContain("fehlgeschlagen");
  });

  it("ignores results for unknown requests", () => {
    const { bridge, transport } = createTestBridge();
    transport.sent.length = 0;

    bridge.handle("cli_1", {
      type: "checkResult",
      requestId: "nope",
      mode: "normal",
      total: 20,
      die: 19,
      dice: [19],
      modifier: 1,
      formula: "1d20 + 1",
      messageId: null,
    });

    expect(transport.sent).toHaveLength(0);
  });

  it("times out when Foundry never answers", async () => {
    const { bridge, transport } = createTestBridge({ checkTimeoutMs: 20 });
    imports(bridge);
    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 12 });
    transport.sent.length = 0;

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(bridge.pendingChecks).toBe(0);
    expect(lastMessage(transport)).toMatchObject({ type: "notice" });
    expect((lastMessage(transport) as { text: string }).text).toContain("Zeitüberschreitung");
  });

  it("drops pending checks when the client disconnects", () => {
    const { bridge } = createTestBridge();
    imports(bridge);
    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 12 });

    expect(bridge.pendingChecks).toBe(1);
    bridge.onDisconnect("cli_1");
    expect(bridge.pendingChecks).toBe(0);
  });

  it("cancels the check when the transport cannot deliver", () => {
    const { bridge, transport } = createTestBridge({ deliverable: false });
    imports(bridge);
    transport.sent.length = 0;

    bridge.handle("cli_1", { type: "requestCheck", kind: "skill", skill: "itm", dc: 12 });

    expect(bridge.pendingChecks).toBe(0);
    expect((lastMessage(transport) as { text: string }).text).toContain("nicht mehr verbunden");
  });
});

describe("createBridge requestRoll", () => {
  it("resolves with the server verdict and does not broadcast a duplicate line", async () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    transport.sent.length = 0;

    const pending = bridge.requestRoll("cli_1", {
      kind: "skill",
      skill: "itm",
      dc: 99,
      reason: "Brok einschüchtern",
      mode: "normal",
    });
    const request = lastMessage(transport) as { requestId: string };

    expect(lastMessage(transport)).toMatchObject({
      type: "rollCheck",
      actorId: "actor-1",
      dc: 30,
      reason: "Brok einschüchtern",
    });

    bridge.handle("cli_1", {
      type: "checkResult",
      requestId: request.requestId,
      mode: "normal",
      total: 31,
      die: 20,
      dice: [20],
      modifier: 11,
      formula: "1d20 + 11",
      messageId: "msg-1",
    });

    await expect(pending).resolves.toEqual({
      requestId: request.requestId,
      dc: 30,
      label: "Einschüchtern",
      mode: "normal",
      total: 31,
      die: 20,
      dice: [20],
      modifier: 11,
      formula: "1d20 + 11",
      messageId: "msg-1",
      success: true,
    });
    expect(transport.sent.some((entry) => entry.message.type === "postChat")).toBe(false);
    expect(bridge.pendingChecks).toBe(0);
  });

  it("rejects when Foundry reports an error", async () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    transport.sent.length = 0;

    const pending = bridge.requestRoll("cli_1", {
      kind: "skill",
      skill: "per",
      dc: 12,
      mode: "normal",
    });
    const request = lastMessage(transport) as { requestId: string };

    bridge.handle("cli_1", {
      type: "checkError",
      requestId: request.requestId,
      message: "kein Würfel",
    });

    await expect(pending).rejects.toMatchObject({ kind: "foundry", message: "kein Würfel" });
    expect(transport.sent.some((entry) => entry.message.type === "notice")).toBe(false);
  });

  it("rejects on timeout", async () => {
    const { bridge, transport } = createTestBridge({ checkTimeoutMs: 20 });
    imports(bridge);
    transport.sent.length = 0;

    const pending = bridge.requestRoll("cli_1", {
      kind: "skill",
      skill: "per",
      dc: 12,
      mode: "normal",
    });
    lastMessage(transport);

    await expect(pending).rejects.toMatchObject({ kind: "timeout" });
    expect(bridge.pendingChecks).toBe(0);
  });

  it("rejects when the client disconnects", async () => {
    const { bridge, transport } = createTestBridge();
    imports(bridge);
    transport.sent.length = 0;

    const pending = bridge.requestRoll("cli_1", {
      kind: "skill",
      skill: "per",
      dc: 12,
      mode: "normal",
    });
    lastMessage(transport);

    bridge.onDisconnect("cli_1");

    await expect(pending).rejects.toBeInstanceOf(RollError);
    expect(bridge.pendingChecks).toBe(0);
  });

  it("rejects when the roll cannot be delivered", async () => {
    const { bridge } = createTestBridge({ deliverable: false });
    imports(bridge);

    await expect(
      bridge.requestRoll("cli_1", { kind: "skill", skill: "per", dc: 12, mode: "normal" }),
    ).rejects.toMatchObject({ kind: "delivery" });
  });

  it("rejects before a PC was imported", async () => {
    const { bridge } = createTestBridge();

    await expect(
      bridge.requestRoll("cli_1", { kind: "skill", skill: "per", dc: 12, mode: "normal" }),
    ).rejects.toMatchObject({ kind: "foundry" });
  });
});
