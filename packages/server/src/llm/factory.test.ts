import { describe, expect, it } from "vitest";

import { loadConfig } from "../config";
import { createLlmAdapter } from "./factory";
import { buildAftermathSystemPrompt, buildSystemPrompt } from "./prompt";

describe("createLlmAdapter", () => {
  it("builds the mock adapter", () => {
    const adapter = createLlmAdapter(loadConfig({ MODEL_PROVIDER: "mock" }));

    expect(adapter.name).toBe("mock");
  });

  it("builds the session-backed OpenCode adapter by default", () => {
    const adapter = createLlmAdapter(
      loadConfig({
        MODEL_PROVIDER: "opencode",
        MODEL: "big-pickle",
        OPENCODE_URL: "http://127.0.0.1:4096",
      }),
    );

    expect(adapter.name).toBe("opencode-session");
  });

  it("builds the stateless OpenCode adapter in generate mode", () => {
    const adapter = createLlmAdapter(
      loadConfig({
        MODEL_PROVIDER: "opencode",
        MODEL: "big-pickle",
        OPENCODE_URL: "http://127.0.0.1:4096",
        OPENCODE_MODE: "generate",
      }),
    );

    expect(adapter.name).toBe("opencode");
  });

  it("builds the OpenAI-compatible adapter when BASE_URL is set", () => {
    const adapter = createLlmAdapter(
      loadConfig({
        MODEL_PROVIDER: "openai-compatible",
        MODEL: "qwen3:4b",
        BASE_URL: "http://127.0.0.1:11434/v1",
      }),
    );

    expect(adapter.name).toBe("openai-compatible");
  });

  it("rejects an OpenAI-compatible config without BASE_URL", () => {
    expect(() => createLlmAdapter(loadConfig({ MODEL_PROVIDER: "openai-compatible" }))).toThrow(
      /BASE_URL/,
    );
  });
});

describe("buildSystemPrompt", () => {
  it("carries the hard rules, language policy and JSON schema", () => {
    const prompt = buildSystemPrompt({ language: "de" });

    expect(prompt).toContain("Never roll dice");
    expect(prompt).toContain("in German");
    expect(prompt).toContain("itm (Einschüchtern)");
    expect(prompt).toContain('"narration"');
    expect(prompt).toContain('"dialogue"');
    expect(prompt).toContain("knows, believes, suspects, unaware");
  });

  it("switches the output language", () => {
    const prompt = buildSystemPrompt({ language: "en" });

    expect(prompt).toContain("in English");
  });
});

describe("buildAftermathSystemPrompt", () => {
  it("forbids a second check and exposes only narration and dialogue", () => {
    const prompt = buildAftermathSystemPrompt({ language: "de" });

    expect(prompt).toContain("result is final");
    expect(prompt).toContain("Do not propose another check");
    expect(prompt).toContain("in German");
    expect(prompt).toContain('"narration"');
    expect(prompt).toContain('"dialogue"');
    expect(prompt).not.toContain('"check"');
  });
});
