import { describe, expect, it } from "vitest";

import { isAllowedOrigin } from "./origin";

describe("isAllowedOrigin", () => {
  it("allows a missing origin", () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin("")).toBe(true);
  });

  it("allows loopback origins", () => {
    expect(isAllowedOrigin("http://localhost:30000")).toBe(true);
    expect(isAllowedOrigin("https://localhost:30000")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:30000")).toBe(true);
    expect(isAllowedOrigin("http://[::1]:30000")).toBe(true);
  });

  it("rejects remote origins", () => {
    expect(isAllowedOrigin("http://example.com")).toBe(false);
    expect(isAllowedOrigin("https://foundry.example.com")).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1.evil.com")).toBe(false);
  });
});
