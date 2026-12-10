import { describe, expect, it } from "vitest";

import { AFFINITY_MAX, AFFINITY_MIN, DC_MAX, DC_MIN, clamp, clampAffinity, clampDc } from "./clamp";

describe("clamp", () => {
  it("keeps a value inside the range", () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });

  it("lifts a value below the minimum", () => {
    expect(clamp(-3, 0, 10)).toBe(0);
  });

  it("caps a value above the maximum", () => {
    expect(clamp(42, 0, 10)).toBe(10);
  });
});

describe("clampDc", () => {
  it("keeps a valid DC", () => {
    expect(clampDc(15)).toBe(15);
  });

  it("lifts a DC below the minimum", () => {
    expect(clampDc(-5)).toBe(DC_MIN);
    expect(clampDc(DC_MIN - 1)).toBe(DC_MIN);
  });

  it("caps a DC above the maximum", () => {
    expect(clampDc(99)).toBe(DC_MAX);
  });
});

describe("clampAffinity", () => {
  it("keeps affinity inside the allowed range", () => {
    expect(clampAffinity(0)).toBe(0);
    expect(clampAffinity(-20)).toBe(AFFINITY_MIN);
    expect(clampAffinity(20)).toBe(AFFINITY_MAX);
  });
});
