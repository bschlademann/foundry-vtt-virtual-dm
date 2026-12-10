import { describe, expect, it } from "vitest";

import { loadConfig } from "./config";

describe("loadConfig", () => {
  it("uses defaults when the environment is empty", () => {
    const config = loadConfig({});

    expect(config.port).toBe(8787);
    expect(config.modelProvider).toBe("opencode");
    expect(config.model).toBe("big-pickle");
    expect(config.language).toBe("de");
    expect(config.logLevel).toBe("info");
  });

  it("reads explicit values", () => {
    const config = loadConfig({
      PORT: "9000",
      TOKEN: "secret",
      MODEL_PROVIDER: "mock",
      MODEL: "qwen3:4b",
      LANGUAGE: "en",
      LOG_LEVEL: "debug",
      BASE_URL: "http://127.0.0.1:11434/v1",
    });

    expect(config.port).toBe(9000);
    expect(config.token).toBe("secret");
    expect(config.modelProvider).toBe("mock");
    expect(config.model).toBe("qwen3:4b");
    expect(config.language).toBe("en");
    expect(config.logLevel).toBe("debug");
    expect(config.baseUrl).toBe("http://127.0.0.1:11434/v1");
  });

  it("rejects an invalid port", () => {
    expect(() => loadConfig({ PORT: "not-a-port" })).toThrow(/Invalid PORT/);
  });

  it("rejects an out-of-range port", () => {
    expect(() => loadConfig({ PORT: "70000" })).toThrow(/Invalid PORT/);
  });

  it("rejects an unknown provider", () => {
    expect(() => loadConfig({ MODEL_PROVIDER: "banana" })).toThrow(/Unknown MODEL_PROVIDER/);
  });

  it("rejects an unknown log level", () => {
    expect(() => loadConfig({ LOG_LEVEL: "loud" })).toThrow(/Unknown LOG_LEVEL/);
  });
});
