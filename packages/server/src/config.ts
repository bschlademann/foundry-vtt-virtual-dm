export type ModelProvider = "mock" | "opencode" | "openai-compatible";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface ServerConfig {
  port: number;
  token: string;
  campaignDir: string;
  modelProvider: ModelProvider;
  model: string;
  baseUrl?: string;
  language: string;
  logLevel: LogLevel;
}

const PROVIDERS: readonly ModelProvider[] = ["mock", "opencode", "openai-compatible"];
const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

const DEFAULT_PORT = 8787;

/**
 * Load server configuration from environment variables.
 *
 * Takes the environment as an argument so it can be tested without mutating
 * `process.env`, and fails fast on values the server cannot work with.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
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

  return {
    port: parsePort(env.PORT),
    token: env.TOKEN ?? "",
    campaignDir: env.CAMPAIGN_DIR ?? "./campaigns/fluesterwald",
    modelProvider,
    model: env.MODEL ?? "big-pickle",
    ...(env.BASE_URL ? { baseUrl: env.BASE_URL } : {}),
    language: env.LANGUAGE ?? "de",
    logLevel,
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
