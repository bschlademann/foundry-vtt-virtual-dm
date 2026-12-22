import { describe, expect, it } from "vitest";

import { emotionForSpeaker, plainTextFromChat, splitTtsText } from "./text";

describe("plainTextFromChat", () => {
  it("strips tags and decodes entities", () => {
    expect(plainTextFromChat("<p>Hallo &amp; willkommen<br/>bei Brok</p>")).toBe(
      "Hallo & willkommen bei Brok",
    );
  });

  it("collapses whitespace", () => {
    expect(plainTextFromChat("  Der   Weg\n ist lang.  ")).toBe("Der Weg ist lang.");
  });

  it("keeps German umlauts and ß untouched", () => {
    const text = "Für die müde Brüder im grünen Wald gab es heiße Äpfel.";
    expect(plainTextFromChat(`<p>${text}</p>`)).toBe(text);
    expect(splitTtsText(text)).toEqual([text]);
  });
});

describe("emotionForSpeaker", () => {
  it("keeps narration neutral", () => {
    expect(emotionForSpeaker("Spielleiter")).toBe("neutral");
    expect(emotionForSpeaker("Erzähler")).toBe("neutral");
  });

  it("is stable for the same NPC", () => {
    expect(emotionForSpeaker("Brok")).toBe(emotionForSpeaker("Brok"));
  });

  it("never uses the drunk or sleepy voices", () => {
    for (const name of ["Brok", "Sildar", "Mira", "Goblin", "Wirt"]) {
      expect(["amused", "neutral", "surprised", "angry", "whisper"]).toContain(
        emotionForSpeaker(name),
      );
    }
  });
});

describe("splitTtsText", () => {
  it("keeps short text intact", () => {
    expect(splitTtsText("Kurzer Satz.", 700)).toEqual(["Kurzer Satz."]);
  });

  it("keeps short narration in one chunk by default", () => {
    const text = "Satz. ".repeat(3).trim();
    expect(splitTtsText(text)).toEqual([text]);
  });

  it("splits long narration at sentence boundaries by default", () => {
    const text = "Satz. ".repeat(200).trim();
    const chunks = splitTtsText(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join(" ")).toBe(text.replace(/\s+/g, " "));
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(500);
    }
  });

  it("preserves paragraph breaks", () => {
    const text = "Erster Absatz.\n\nZweiter Absatz.";
    expect(splitTtsText(text, 30)).toEqual(["Erster Absatz.", "Zweiter Absatz."]);
  });

  it("splits at sentence boundaries", () => {
    const text = "Erster Satz. Zweiter Satz! Dritter Satz? Vierter Satz.";
    const chunks = splitTtsText(text, 30);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join(" ")).toBe(text);
    expect(chunks[0]).toMatch(/[.!?]$/);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(30);
    }
  });

  it("splits long words without looping", () => {
    const text = "a".repeat(50);
    expect(splitTtsText(text, 20)).toEqual(["a".repeat(20), "a".repeat(20), "a".repeat(10)]);
  });

  it("returns nothing for empty text", () => {
    expect(splitTtsText("   ")).toEqual([]);
  });
});
