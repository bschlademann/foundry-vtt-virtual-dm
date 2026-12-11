import { describe, expect, it } from "vitest";

import { extractOutcome } from "./rolls";

function d20Roll(total: number, die: number, parentId?: string): Record<string, unknown> {
  return {
    total,
    formula: `1d20 ${total - die >= 0 ? "+" : "-"} ${Math.abs(total - die)}`,
    dice: [{ results: [{ result: die }] }],
    ...(parentId !== undefined ? { parent: { id: parentId } } : {}),
  };
}

describe("extractOutcome", () => {
  it("reads the D20Roll[] dnd5e 5.x returns", () => {
    expect(extractOutcome([d20Roll(17, 13, "msg-1")])).toEqual({
      total: 17,
      die: 13,
      dice: [13],
      modifier: 4,
      formula: "1d20 + 4",
      messageId: "msg-1",
    });
  });

  it("keeps both d20 faces for advantage and reports the kept die", () => {
    const roll = {
      total: 18,
      formula: "2d20kh1 + 6",
      dice: [
        {
          results: [
            { result: 7, discarded: true },
            { result: 12, discarded: false },
          ],
        },
      ],
    };

    expect(extractOutcome([roll])).toMatchObject({
      total: 18,
      die: 12,
      dice: [7, 12],
      modifier: 6,
      formula: "2d20kh1 + 6",
    });
  });

  it("falls back to the first readable roll in the array", () => {
    expect(extractOutcome([{}, d20Roll(9, 5)])).toMatchObject({
      total: 9,
      die: 5,
      modifier: 4,
      messageId: null,
    });
  });

  it("reads a chat message with rolls", () => {
    expect(extractOutcome({ id: "msg-2", rolls: [d20Roll(14, 11)] })).toMatchObject({
      total: 14,
      die: 11,
      messageId: "msg-2",
    });
  });

  it("reads a nested message wrapper", () => {
    expect(extractOutcome({ message: { rolls: [d20Roll(20, 20)] } })).toMatchObject({
      total: 20,
      die: 20,
    });
  });

  it("reads a bare roll object", () => {
    expect(extractOutcome(d20Roll(3, 1))).toMatchObject({ total: 3, die: 1, modifier: 2 });
  });

  it("returns null for unusable data", () => {
    expect(extractOutcome(null)).toBeNull();
    expect(extractOutcome(undefined)).toBeNull();
    expect(extractOutcome({})).toBeNull();
    expect(extractOutcome([])).toBeNull();
    expect(extractOutcome({ rolls: [{ foo: "bar" }] })).toBeNull();
  });
});
