import { homedir } from "node:os";
import { resolve } from "node:path";

export type ModelProvider = "mock" | "opencode" | "openai-compatible";

/** How the OpenCode adapter talks to the local service. */
export type OpenCodeMode = "session" | "generate";

export type LogLevel = "debug" | "info" | "warn" | "error";

/** Local Piper synthesis or no server-side audio at all. */
export type TtsEngine = "piper" | "off";

export interface ServerConfig {
  port: number;
  token: string;
  campaignDir: string;
  modelProvider: ModelProvider;
  model: string;
  baseUrl?: string;
  /** Bearer token for OpenAI-compatible endpoints that require one. */
  llmApiKey?: string;
  /** Explicit OpenCode server URL; otherwise discovered from the service. */
  opencodeUrl?: string;
  opencodePassword?: string;
  /** Project directory used to resolve OpenCode's model catalogue. */
  opencodeDirectory?: string;
  /** Session-backed generation (default) or the stateless generate endpoint. */
  opencodeMode: OpenCodeMode;
  /** Upper bound for one LLM request. */
  llmTimeoutMs: number;
  language: string;
  logLevel: LogLevel;
  ttsEngine: TtsEngine;
  ttsModel: string;
  ttsPython: string;
  ttsTimeoutMs: number;
  /** Seconds of silence inserted between sentences by Piper. */
  ttsSentenceSilence: number;
  /** Piper length scale; values above 1 slow the voice down. */
  ttsLengthScale: number;
  /** Maximum characters per synthesized audio chunk. */
  ttsMaxChars: number;
}

const PROVIDERS: readonly ModelProvider[] = ["mock", "opencode", "openai-compatible"];
const OPENCODE_MODES: readonly OpenCodeMode[] = ["session", "generate"];
const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];
const TTS_ENGINES: readonly TtsEngine[] = ["piper", "off"];

const DEFAULT_PORT = 8787;
const DEFAULT_CAMPAIGN_DIR = "./campaigns/fluesterwald";
const DEFAULT_TTS_TIMEOUT_MS = 30_000;
const DEFAULT_TTS_SENTENCE_SILENCE = 0.25;
const DEFAULT_TTS_LENGTH_SCALE = 1.0;
const DEFAULT_TTS_MAX_CHARS = 1_500;
const DEFAULT_TTS_MODEL = resolve(
  homedir(),
  ".cache",
  "virtual-dm",
  "piper",
  "de_DE-thorsten_emotional-medium.onnx",
);

export interface LoadConfigOptions {
  /**
   * Base for a relative `CAMPAIGN_DIR`. The entry point passes the directory of
   * the loaded `.env` file so `pnpm --filter` (which runs in `packages/server`)
   * still resolves the repo-root campaign folder.
   */
  baseDir?: string;
}

/**
 * Load server configuration from environment variables.
 *
 * Takes the environment as an argument so it can be tested without mutating
 * `process.env`, and fails fast on values the server cannot work with.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  options: LoadConfigOptions = {},
): ServerConfig {
  const modelProvider = (env.MODEL_PROVIDER ?? "opencode") as ModelProvider;
  if (!PROVIDERS.includes(modelProvider)) {
    throw new Error(
      `Unknown MODEL_PROVIDER "${modelProvider}". Expected one of: ${PROVIDERS.join(", ")}`,
    );
  }

  const logLevel = (env.LOG_LEVEL ?? "info") as LogLevel;
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(`Unknown LOG_LEVEL "${logLevel}". Expected one of: ${LOG_LEVELS.join(", ")}`);
  }

  const opencodeMode = (env.OPENCODE_MODE ?? "session") as OpenCodeMode;
  if (!OPENCODE_MODES.includes(opencodeMode)) {
    throw new Error(
      `Unknown OPENCODE_MODE "${opencodeMode}". Expected one of: ${OPENCODE_MODES.join(", ")}`,
    );
  }

  const ttsEngine = (env.TTS_ENGINE ?? "piper") as TtsEngine;
  if (!TTS_ENGINES.includes(ttsEngine)) {
    throw new Error(
      `Unknown TTS_ENGINE "${ttsEngine}". Expected one of: ${TTS_ENGINES.join(", ")}`,
    );
  }

  const baseDir = options.baseDir ?? process.cwd();

  return {
    port: parsePort(env.PORT),
    token: env.TOKEN ?? "",
    campaignDir: resolve(baseDir, env.CAMPAIGN_DIR ?? DEFAULT_CAMPAIGN_DIR),
    modelProvider,
    model: env.MODEL ?? "big-pickle",
    ...(env.BASE_URL ? { baseUrl: env.BASE_URL } : {}),
    ...(env.LLM_API_KEY ? { llmApiKey: env.LLM_API_KEY } : {}),
    ...(env.OPENCODE_URL ? { opencodeUrl: env.OPENCODE_URL } : {}),
    ...(env.OPENCODE_PASSWORD ? { opencodePassword: env.OPENCODE_PASSWORD } : {}),
    ...(env.OPENCODE_DIRECTORY ? { opencodeDirectory: env.OPENCODE_DIRECTORY } : {}),
    opencodeMode,
    llmTimeoutMs: parseTimeout(env.LLM_TIMEOUT_MS),
    language: env.LANGUAGE ?? "de",
    logLevel,
    ttsEngine,
    ttsModel: resolve(baseDir, env.TTS_MODEL ?? DEFAULT_TTS_MODEL),
    ttsPython: env.PIPER_PYTHON ?? "python",
    ttsTimeoutMs: parseTtsTimeout(env.TTS_TIMEOUT_MS),
    ttsSentenceSilence: parseTtsFloat(
      env.TTS_SENTENCE_SILENCE,
      DEFAULT_TTS_SENTENCE_SILENCE,
      0,
      1,
      "TTS_SENTENCE_SILENCE",
    ),
    ttsLengthScale: parseTtsFloat(
      env.TTS_LENGTH_SCALE,
      DEFAULT_TTS_LENGTH_SCALE,
      0.8,
      1.3,
      "TTS_LENGTH_SCALE",
    ),
    ttsMaxChars: parseTtsMaxChars(env.TTS_MAX_CHARS),
  };
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === "") {
    return DEFAULT_PORT;
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${raw}". Expected an integer between 1 and 65535.`);
  }
  return port;
}

const DEFAULT_LLM_TIMEOUT_MS = 120_000;

function parseTimeout(raw: string | undefined): number {
  if (raw === undefined || raw === "") {
    return DEFAULT_LLM_TIMEOUT_MS;
  }

  const timeout = Number(raw);
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > 600_000) {
    throw new Error(
      `Invalid LLM_TIMEOUT_MS "${raw}". Expected an integer between 1000 and 600000.`,
    );
  }
  return timeout;
}

function parseTtsTimeout(raw: string | undefined): number {
  if (raw === undefined || raw === "") {
    return DEFAULT_TTS_TIMEOUT_MS;
  }

  const timeout = Number(raw);
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > 120_000) {
    throw new Error(
      `Invalid TTS_TIMEOUT_MS "${raw}". Expected an integer between 1000 and 120000.`,
    );
  }
  return timeout;
}

function parseTtsFloat(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (raw === undefined || raw === "") {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Invalid ${name} "${raw}". Expected a number between ${min} and ${max}.`);
  }
  return value;
}

function parseTtsMaxChars(raw: string | undefined): number {
  if (raw === undefined || raw === "") {
    return DEFAULT_TTS_MAX_CHARS;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 200 || value > 3_000) {
    throw new Error(`Invalid TTS_MAX_CHARS "${raw}". Expected an integer between 200 and 3000.`);
  }
  return value;
}
