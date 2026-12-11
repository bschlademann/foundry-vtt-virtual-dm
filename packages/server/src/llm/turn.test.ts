import { describe, expect, it } from "vitest";

import { LlmError } from "./errors";
import { createMockAdapter } from "./mock";
import {
  DEFAULT_FALLBACK_AFTERMATH,
  DEFAULT_FALLBACK_TURN,
  TurnParseError,
  generateAftermath,
  generateTurn,
  parseAftermath,
  parseTurn,
} from "./turn";

const validTurn = {
  narration: "Brok mustert dich.",
  dialogue: [{ npcId: "brok", text: "Was willst du?" }],
};

const request = {
  system: "You are the DM.",
  messages: [{ role: "user" as const, content: "Ich setze mich an den Tresen." }],
};

describe("parseTurn", () => {
  it("parses a fenced JSON turn", () => {
    const turn = parseTurn(`\`\`\`json\n${JSON.stringify(validTurn)}\n\`\`\``);

    expect(turn.narration).toBe("Brok mustert dich.");
    expect(turn.dialogue[0]?.npcId).toBe("brok");
  });

  it("rejects prose without JSON with a readable error", () => {
    expect(() => parseTurn("Ich bin ein Dungeon Master.")).toThrow(TurnParseError);
    expect(() => parseTurn("Ich bin ein Dungeon Master.")).toThrow(/kein JSON/);
  });

  it("reports schema violations with the field path", () => {
    try {
      parseTurn('{"narration":"x","check":{"type":"skill","dc":12}}');
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(TurnParseError);
      expect((error as Error).message).toContain("check");
      expect((error as Error).message).toContain("skill");
    }
  });
});

describe("generateTurn", () => {
  it("returns the first valid answer", async () => {
    const adapter = createMockAdapter({ responses: [validTurn] });

    const result = await generateTurn(adapter, request);

    expect(result.fallback).toBe(false);
    expect(result.attempts).toBe(1);
    expect(result.turn.narration).toBe("Brok mustert dich.");
    expect(adapter.calls).toHaveLength(1);
  });

  it("retries once with the parser error attached", async () => {
    const adapter = createMockAdapter({ responses: ["kein json", validTurn] });

    const result = await generateTurn(adapter, request);

    expect(result.fallback).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(adapter.calls).toHaveLength(2);

    const retryMessages = adapter.calls[1]?.messages ?? [];
    expect(retryMessages.at(-2)?.role).toBe("assistant");
    expect(retryMessages.at(-2)?.content).toBe("kein json");
    expect(retryMessages.at(-1)?.role).toBe("user");
    expect(retryMessages.at(-1)?.content).toContain("previous reply could not be used");
  });

  it("returns the controlled fallback after the last attempt", async () => {
    const adapter = createMockAdapter({ responses: ["immer noch kein json"] });

    const result = await generateTurn(adapter, request);

    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(2);
    expect(result.errors).toHaveLength(2);
    expect(result.turn).toEqual(DEFAULT_FALLBACK_TURN);
    expect(adapter.calls).toHaveLength(2);
  });

  it("honours a custom fallback turn", async () => {
    const adapter = createMockAdapter({ responses: ["nein"] });
    const fallbackTurn = { narration: "Bitte erneut versuchen.", dialogue: [] };

    const result = await generateTurn(adapter, request, { fallbackTurn });

    expect(result.turn).toEqual(fallbackTurn);
  });

  it("does not swallow provider errors", async () => {
    const adapter = createMockAdapter({
      responses: () => {
        throw new LlmError("rate_limit", "limit reached", { status: 429 });
      },
    });

    await expect(generateTurn(adapter, request)).rejects.toThrow(LlmError);
  });
});

const validAftermath = {
  narration: "Brok nickt langsam.",
  dialogue: [{ npcId: "brok", text: "Also gut." }],
};

describe("parseAftermath", () => {
  it("accepts narration and dialogue and strips a stray check", () => {
    const aftermath = parseAftermath(
      JSON.stringify({ ...validAftermath, check: { type: "skill", skill: "itm", dc: 12 } }),
    );

    expect(aftermath.narration).toBe("Brok nickt langsam.");
    expect(aftermath).not.toHaveProperty("check");
  });

  it("rejects prose without JSON", () => {
    expect(() => parseAftermath("Brok nickt.")).toThrow(/kein JSON/);
  });
});

describe("generateAftermath", () => {
  it("returns the first valid answer", async () => {
    const adapter = createMockAdapter({ responses: [validAftermath] });

    const result = await generateAftermath(adapter, request);

    expect(result.fallback).toBe(false);
    expect(result.attempts).toBe(1);
    expect(result.aftermath.narration).toBe("Brok nickt langsam.");
  });

  it("retries once and then reports the neutral fallback", async () => {
    const adapter = createMockAdapter({ responses: ["kein json"] });

    const result = await generateAftermath(adapter, request);

    expect(result.fallback).toBe(true);
    expect(result.attempts).toBe(2);
    expect(result.aftermath).toEqual(DEFAULT_FALLBACK_AFTERMATH);
    expect(result.errors).toHaveLength(2);
  });

  it("does not swallow provider errors", async () => {
    const adapter = createMockAdapter({
      responses: () => {
        throw new LlmError("rate_limit", "limit reached", { status: 429 });
      },
    });

    await expect(generateAftermath(adapter, request)).rejects.toThrow(LlmError);
  });
});
