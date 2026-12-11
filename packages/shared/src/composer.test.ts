import { describe, expect, it } from "vitest";

import {
  applyMention,
  findActiveMention,
  formatMention,
  isDmAlias,
  listMentionLabels,
  parseComposerInput,
  resolveComposerTargets,
} from "./composer";

const TARGETS = [
  { id: "brok", name: "Brok" },
  { id: "mara", name: "Mara" },
  { id: "vael", name: "Vael" },
];

describe("parseComposerInput", () => {
  it("treats a line without a leading mention as an action", () => {
    expect(parseComposerInput("Ich ziehe mein Schwert.")).toEqual({
      kind: "action",
      text: "Ich ziehe mein Schwert.",
    });
    expect(parseComposerInput("   Ich warte.   ")).toEqual({
      kind: "action",
      text: "Ich warte.",
    });
  });

  it("unescapes a literal at-sign at the start", () => {
    expect(parseComposerInput("\\@Brok ist nur ein Name.")).toEqual({
      kind: "action",
      text: "@Brok ist nur ein Name.",
    });
  });

  it("parses a single addressed NPC", () => {
    expect(parseComposerInput("@Brok Wo warst du?")).toEqual({
      kind: "speech",
      targets: ["Brok"],
      text: "Wo warst du?",
    });
  });

  it("parses multiple comma-separated targets as one statement", () => {
    expect(parseComposerInput("@Brok, @Mara: Setzt euch.")).toEqual({
      kind: "speech",
      targets: ["Brok", "Mara"],
      text: "Setzt euch.",
    });
    expect(parseComposerInput("@Brok,@Mara Hallo")).toEqual({
      kind: "speech",
      targets: ["Brok", "Mara"],
      text: "Hallo",
    });
  });

  it("supports bracketed names with spaces and commas", () => {
    expect(parseComposerInput("@[Alte Mara] Hallo")).toEqual({
      kind: "speech",
      targets: ["Alte Mara"],
      text: "Hallo",
    });
    expect(parseComposerInput("@[Mara, die Wirtin], @Brok Hallo")).toEqual({
      kind: "speech",
      targets: ["Mara, die Wirtin", "Brok"],
      text: "Hallo",
    });
  });

  it("treats a comma without a following mention as spoken punctuation", () => {
    expect(parseComposerInput("@Brok, wo warst du?")).toEqual({
      kind: "speech",
      targets: ["Brok"],
      text: "wo warst du?",
    });
  });

  it("recognises the reserved OOC aliases", () => {
    expect(parseComposerInput("@DM Kann ich Vorteil bekommen?")).toEqual({
      kind: "dm",
      text: "Kann ich Vorteil bekommen?",
    });
    expect(parseComposerInput("@sl: Wie wirkt Furcht?")).toEqual({
      kind: "dm",
      text: "Wie wirkt Furcht?",
    });
    expect(isDmAlias("Spielleiter")).toBe(true);
    expect(isDmAlias("Brok")).toBe(false);
  });

  it("rejects mixing OOC with NPC targets", () => {
    const parsed = parseComposerInput("@Brok, @DM Was gilt?");
    expect(parsed.kind).toBe("invalid");
    if (parsed.kind === "invalid") {
      expect(parsed.message).toContain("nicht mit NPCs");
    }
  });

  it("rejects an empty address or an empty statement", () => {
    expect(parseComposerInput("@").kind).toBe("invalid");
    expect(parseComposerInput("@Brok").kind).toBe("invalid");
    expect(parseComposerInput("@Brok,").kind).toBe("invalid");
    expect(parseComposerInput("@DM").kind).toBe("invalid");
    expect(parseComposerInput("@Brok, @").kind).toBe("invalid");
  });

  it("requires a comma between multiple targets", () => {
    const parsed = parseComposerInput("@Brok @Mara Hallo");
    expect(parsed.kind).toBe("invalid");
    if (parsed.kind === "invalid") {
      expect(parsed.message).toContain("Komma");
    }
  });

  it("rejects an unterminated bracket name", () => {
    const parsed = parseComposerInput("@[Alte Mara Hallo");
    expect(parsed.kind).toBe("invalid");
    if (parsed.kind === "invalid") {
      expect(parsed.message).toContain("]");
    }
  });

  it("keeps mentions in the middle of a sentence as action text", () => {
    expect(parseComposerInput("Ich sage @Brok, dass er lügt.")).toEqual({
      kind: "action",
      text: "Ich sage @Brok, dass er lügt.",
    });
  });
});

describe("resolveComposerTargets", () => {
  it("prefers an exact id or name", () => {
    expect(resolveComposerTargets(["Brok"], TARGETS)).toEqual({
      kind: "resolved",
      targets: [{ id: "brok", name: "Brok" }],
    });
    expect(resolveComposerTargets(["brok"], TARGETS)).toEqual({
      kind: "resolved",
      targets: [{ id: "brok", name: "Brok" }],
    });
  });

  it("accepts a unique prefix and removes duplicates", () => {
    expect(resolveComposerTargets(["Br"], TARGETS)).toEqual({
      kind: "resolved",
      targets: [{ id: "brok", name: "Brok" }],
    });
    expect(resolveComposerTargets(["Brok", "brok"], TARGETS)).toEqual({
      kind: "resolved",
      targets: [{ id: "brok", name: "Brok" }],
    });
  });

  it("rejects unknown and ambiguous targets atomically", () => {
    expect(resolveComposerTargets(["Bork"], TARGETS)).toEqual({
      kind: "invalid",
      message: 'Unbekanntes Ziel "@Bork". Anwesend: Brok, Mara, Vael.',
    });
    expect(
      resolveComposerTargets(
        ["Mar"],
        [
          { id: "mara", name: "Mara" },
          { id: "marek", name: "Marek" },
        ],
      ),
    ).toEqual({
      kind: "invalid",
      message: '"@Mar" ist mehrdeutig: Mara, Marek.',
    });
  });

  it("reports when nobody is present", () => {
    expect(resolveComposerTargets(["Brok"], [])).toEqual({
      kind: "invalid",
      message: 'Unbekanntes Ziel "@Brok". Es ist niemand anwesend.',
    });
  });
});

describe("mention editing helpers", () => {
  it("formats names that need brackets", () => {
    expect(formatMention("Brok")).toBe("@Brok");
    expect(formatMention("Alte Mara")).toBe("@[Alte Mara]");
    expect(formatMention("Mara, die Wirtin")).toBe("@[Mara, die Wirtin]");
  });

  it("finds the mention under the caret", () => {
    expect(findActiveMention("@Brok", 5)).toMatchObject({
      start: 0,
      end: 5,
      query: "Brok",
    });
    expect(findActiveMention("@Brok", 3)).toMatchObject({ query: "Br" });
    expect(findActiveMention("@Brok, @m", 9)).toMatchObject({
      start: 7,
      end: 9,
      query: "m",
    });
    expect(findActiveMention("@[Alte Ma", 9)).toMatchObject({
      start: 0,
      end: 9,
      query: "Alte Ma",
      bracketed: true,
    });
    expect(findActiveMention("@[Alte Mara] Hallo", 12)).toMatchObject({
      query: "Alte Mara",
    });
  });

  it("does not open a dropdown in the middle of a sentence", () => {
    expect(findActiveMention("Hallo @Brok", 10)).toBeNull();
    expect(findActiveMention("@Brok Hallo", 7)).toBeNull();
    expect(findActiveMention("@Brok ", 6)).toBeNull();
  });

  it("lists completed mentions and stops at a partial one", () => {
    expect(listMentionLabels("@Brok, @Mara, Hallo")).toEqual(["Brok", "Mara"]);
    expect(listMentionLabels("@Brok, @")).toEqual(["Brok"]);
    expect(listMentionLabels("Hallo @Brok")).toEqual([]);
  });

  it("replaces the active mention and can chain the next one", () => {
    const active = findActiveMention("@Br", 3);
    expect(active).not.toBeNull();
    if (active !== null) {
      expect(applyMention("@Br", active, "Brok")).toEqual({
        text: "@Brok ",
        caret: 6,
      });
      expect(applyMention("@Br wo", active, "Brok")).toEqual({
        text: "@Brok wo",
        caret: 6,
      });
      expect(applyMention("@Br", active, "Brok", { chain: true })).toEqual({
        text: "@Brok, @",
        caret: 8,
      });
    }
  });

  it("keeps an existing following mention instead of duplicating the comma", () => {
    const active = findActiveMention("@B, @M", 2);
    expect(active).not.toBeNull();
    if (active !== null) {
      expect(applyMention("@B, @M", active, "Brok")).toEqual({
        text: "@Brok, @M",
        caret: 5,
      });
    }
  });
});
