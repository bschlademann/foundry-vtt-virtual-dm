import { loadConfig } from "../config";
import { loadDotEnv } from "../env";
import { createLogger } from "../logger";
import { LlmError } from "./errors";
import { createLlmAdapter } from "./factory";
import { buildSystemPrompt } from "./prompt";
import { generateTurn } from "./turn";

/**
 * M3 smoke test: one real model call must produce a schema-valid turn.
 *
 *   pnpm --filter @virtual-dm/server smoke
 */
loadDotEnv();

const config = loadConfig();
const logger = createLogger(config.logLevel === "debug" ? "debug" : "info");
const adapter = createLlmAdapter(config);

const system = buildSystemPrompt({ language: config.language });
const request = {
  system,
  messages: [
    {
      role: "user" as const,
      content: [
        "SCENE: Taverne „Zum Grünen Drachen“, regnerische Nacht.",
        "OBJECTIVE: Finde heraus, wohin die Karawane wollte.",
        "NPC brok: Wirt, misstrauisch, will wissen, warum der Fremde hier ist.",
        "PLAYER CHARACTER pc-aelin: Aelin, Stadtwache, Stufe 1.",
        "PLAYER ACTION: Ich stelle den Becher hart auf den Tresen und sage:",
        "„Ich suche die Karawane. Du weißt etwas.“",
        "If the fiction calls for pressure, propose an itm (Einschüchtern) check.",
      ].join("\n"),
    },
  ],
};

logger.info(`Smoke test via ${adapter.name} (${config.model})`);

try {
  const result = await generateTurn(adapter, request, { logger });

  console.log(
    JSON.stringify(
      {
        adapter: adapter.name,
        model: config.model,
        fallback: result.fallback,
        attempts: result.attempts,
        parseErrors: result.errors,
        usage: result.completion.usage,
        turn: result.turn,
        raw: result.completion.text,
      },
      null,
      2,
    ),
  );

  if (result.fallback) {
    logger.error("Model did not return a valid turn; smoke test failed.");
    process.exitCode = 1;
  }
} catch (error) {
  if (error instanceof LlmError) {
    logger.error(`LLM ${error.kind}: ${error.message}`);
    if (error.retryAfterMs !== null) {
      logger.error(`Retry after about ${Math.ceil(error.retryAfterMs / 60_000)} minutes.`);
    }
  } else {
    logger.error("Smoke test failed", error);
  }
  process.exitCode = 1;
}
