import { resolve } from "node:path";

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
    expect(config.opencodeMode).toBe("session");
    expect(config.llmTimeoutMs).toBe(120_000);
    expect(config.ttsEngine).toBe("piper");
    expect(config.ttsModel).toContain("de_DE-thorsten_emotional-medium.onnx");
    expect(config.ttsPython).toBe("python");
    expect(config.ttsTimeoutMs).toBe(30_000);
    expect(config.ttsSentenceSilence).toBe(0.25);
    expect(config.ttsLengthScale).toBe(1);
    expect(config.ttsMaxChars).toBe(1_500);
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
      LLM_API_KEY: "sk-test",
      TTS_ENGINE: "off",
      TTS_MODEL: "C:\\voices\\thorsten.onnx",
      PIPER_PYTHON: "python3",
      TTS_TIMEOUT_MS: "45000",
      TTS_SENTENCE_SILENCE: "0.4",
      TTS_LENGTH_SCALE: "1.1",
      TTS_MAX_CHARS: "2000",
    });

    expect(config.port).toBe(9000);
    expect(config.token).toBe("secret");
    expect(config.modelProvider).toBe("mock");
    expect(config.model).toBe("qwen3:4b");
    expect(config.language).toBe("en");
    expect(config.logLevel).toBe("debug");
    expect(config.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(config.llmApiKey).toBe("sk-test");
    expect(config.ttsEngine).toBe("off");
    expect(config.ttsModel).toBe("C:\\voices\\thorsten.onnx");
    expect(config.ttsPython).toBe("python3");
    expect(config.ttsTimeoutMs).toBe(45_000);
    expect(config.ttsSentenceSilence).toBe(0.4);
    expect(config.ttsLengthScale).toBe(1.1);
    expect(config.ttsMaxChars).toBe(2_000);
  });

  it("reads OpenCode server settings and a custom timeout", () => {
    const config = loadConfig({
      OPENCODE_URL: "http://127.0.0.1:4096",
      OPENCODE_PASSWORD: "secret",
      OPENCODE_DIRECTORY: "C:\\campaign",
      OPENCODE_MODE: "generate",
      LLM_TIMEOUT_MS: "45000",
    });

    expect(config.opencodeUrl).toBe("http://127.0.0.1:4096");
    expect(config.opencodePassword).toBe("secret");
    expect(config.opencodeDirectory).toBe("C:\\campaign");
    expect(config.opencodeMode).toBe("generate");
    expect(config.llmTimeoutMs).toBe(45_000);
  });

  it("resolves a relative campaign directory against the base directory", () => {
    const config = loadConfig(
      { CAMPAIGN_DIR: "./campaigns/fluesterwald" },
      { baseDir: "C:\\repo" },
    );

    expect(config.campaignDir).toBe(resolve("C:\\repo", "./campaigns/fluesterwald"));
  });

  it("keeps an absolute campaign directory", () => {
    const absolute = "C:\\campaigns\\fluesterwald";
    expect(loadConfig({ CAMPAIGN_DIR: absolute }).campaignDir).toBe(absolute);
  });

  it("rejects an invalid LLM timeout", () => {
    expect(() => loadConfig({ LLM_TIMEOUT_MS: "5" })).toThrow(/Invalid LLM_TIMEOUT_MS/);
    expect(() => loadConfig({ LLM_TIMEOUT_MS: "nope" })).toThrow(/Invalid LLM_TIMEOUT_MS/);
  });

  it("rejects an invalid port", () => {
    expect(() => loadConfig({ PORT: "not-a-port" })).toThrow(/Invalid PORT/);
  });

  it("rejects an invalid TTS engine", () => {
    expect(() => loadConfig({ TTS_ENGINE: "cloud" })).toThrow(/Unknown TTS_ENGINE/);
  });

  it("rejects an invalid TTS timeout", () => {
    expect(() => loadConfig({ TTS_TIMEOUT_MS: "10" })).toThrow(/Invalid TTS_TIMEOUT_MS/);
  });

  it("rejects out-of-range Piper prosody values", () => {
    expect(() => loadConfig({ TTS_SENTENCE_SILENCE: "2" })).toThrow(/Invalid TTS_SENTENCE_SILENCE/);
    expect(() => loadConfig({ TTS_SENTENCE_SILENCE: "nope" })).toThrow(
      /Invalid TTS_SENTENCE_SILENCE/,
    );
    expect(() => loadConfig({ TTS_LENGTH_SCALE: "0.5" })).toThrow(/Invalid TTS_LENGTH_SCALE/);
    expect(() => loadConfig({ TTS_MAX_CHARS: "100" })).toThrow(/Invalid TTS_MAX_CHARS/);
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

  it("rejects an unknown OpenCode mode", () => {
    expect(() => loadConfig({ OPENCODE_MODE: "chat" })).toThrow(/Unknown OPENCODE_MODE/);
  });
});
