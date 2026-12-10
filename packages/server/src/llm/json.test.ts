import { describe, expect, it } from "vitest";

import { extractJsonObject } from "./json";

describe("extractJsonObject", () => {
  it("returns a plain JSON object unchanged", () => {
    expect(extractJsonObject('{"narration":"Hallo"}')).toBe('{"narration":"Hallo"}');
  });

  it("unwraps a markdown json fence", () => {
    const text = 'Here you go:\n```json\n{"narration":"Hallo"}\n```\nDone.';

    expect(extractJsonObject(text)).toBe('{"narration":"Hallo"}');
  });

  it("ignores prose before and after the object", () => {
    const text = 'Sure! {"narration":"Hallo","dialogue":[]} Hope that helps.';

    expect(extractJsonObject(text)).toBe('{"narration":"Hallo","dialogue":[]}');
  });

  it("keeps braces inside strings intact", () => {
    const text = 'Prefix {"narration":"Ein {Zeichen} und \\"Zitat\\""} Suffix';

    expect(extractJsonObject(text)).toBe('{"narration":"Ein {Zeichen} und \\"Zitat\\""}');
  });

  it("returns null when there is no object", () => {
    expect(extractJsonObject("Kein JSON hier.")).toBeNull();
    expect(extractJsonObject("")).toBeNull();
  });

  it("returns null for an unterminated object", () => {
    expect(extractJsonObject('{"narration":"offen"')).toBeNull();
  });
});
