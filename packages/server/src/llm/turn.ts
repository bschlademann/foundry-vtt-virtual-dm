import { TurnAftermathSchema, TurnSchema, type Turn, type TurnAftermath } from "@virtual-dm/shared";

import { silentLogger, type Logger } from "../logger";
import { extractJsonObject } from "./json";
import type { LlmAdapter, LlmCompletion, LlmRequest } from "./types";

/** Raised when the model answered, but not with a usable turn. */
export class TurnParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TurnParseError";
  }
}

export interface TurnGeneration {
  turn: Turn;
  completion: LlmCompletion;
  attempts: number;
  /** True when the safety turn was returned instead of the model's answer. */
  fallback: boolean;
  /** Parser errors from every attempt, for logs and debugging. */
  errors: string[];
}

export interface AftermathGeneration {
  aftermath: TurnAftermath;
  completion: LlmCompletion;
  attempts: number;
  /** True when the neutral fallback was returned instead of the model's answer. */
  fallback: boolean;
  /** Parser errors from every attempt, for logs and debugging. */
  errors: string[];
}

export interface TurnGeneratorOptions {
  logger?: Logger;
  /** Total attempts including the first one. Invalid JSON gets one retry. */
  maxAttempts?: number;
  fallbackTurn?: Turn;
}

export const DEFAULT_FALLBACK_TURN: Turn = {
  narration:
    "Der Spielleiter hat die Antwort nicht verstanden. Bitte formuliere deine Aktion erneut.",
  dialogue: [],
};

/**
 * Neutral text used when the second pass cannot produce valid JSON. The
 * orchestrator treats `fallback` as "do not post this" and only leaves the
 * deterministic dice result standing.
 */
export const DEFAULT_FALLBACK_AFTERMATH: TurnAftermath = {
  narration: "Die Konsequenz bleibt für einen Moment offen.",
  dialogue: [],
};

const RETRY_INSTRUCTION = [
  "Your previous reply could not be used.",
  "Reason: {error}",
  "Reply again with exactly one JSON object that matches the schema.",
  "Do not use markdown fences and do not add commentary.",
].join("\n");

/** Parse and validate one raw model reply. Throws `TurnParseError`. */
export function parseTurn(text: string): Turn {
  return parseJson<Turn>(text, TurnSchema, "Turn");
}

/** Parse and validate the narrower second-pass reply. Throws `TurnParseError`. */
export function parseAftermath(text: string): TurnAftermath {
  return parseJson<TurnAftermath>(text, TurnAftermathSchema, "Aftermath");
}

function parseJson<T>(
  text: string,
  schema: {
    safeParse(input: unknown):
      | { success: true; data: T }
      | {
          success: false;
          error: { issues: readonly { path: ReadonlyArray<PropertyKey>; message: string }[] };
        };
  },
  label: string,
): T {
  const json = extractJsonObject(text);
  if (json === null) {
    throw new TurnParseError("Die Antwort enthielt kein JSON-Objekt.");
  }

  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new TurnParseError(`JSON ist ungültig: ${reason}`);
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    throw new TurnParseError(
      `${label} entspricht nicht dem Schema: ${formatIssues(result.error.issues)}`,
    );
  }

  return result.data;
}

/**
 * Ask the adapter for a turn. Invalid JSON is retried once with the parser
 * error attached; after that a safe fallback turn is returned so the table is
 * never left without a response. Provider errors are not swallowed.
 */
export async function generateTurn(
  adapter: LlmAdapter,
  request: LlmRequest,
  options: TurnGeneratorOptions = {},
): Promise<TurnGeneration> {
  const logger = options.logger ?? silentLogger;
  const maxAttempts = Math.max(1, Math.min(3, options.maxAttempts ?? 2));
  const messages = [...request.messages];
  const errors: string[] = [];
  let lastCompletion: LlmCompletion | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const completion = await adapter.complete({ ...request, messages });
    lastCompletion = completion;

    try {
      const turn = parseTurn(completion.text);
      if (attempt > 1) {
        logger.info(`LLM returned a valid turn on attempt ${attempt}`);
      }
      return { turn, completion, attempts: attempt, fallback: false, errors };
    } catch (error) {
      if (!(error instanceof TurnParseError)) {
        throw error;
      }

      errors.push(error.message);
      logger.warn(`LLM answer on attempt ${attempt}/${maxAttempts} was invalid: ${error.message}`);

      if (attempt < maxAttempts) {
        messages.push(
          { role: "assistant", content: completion.text.slice(0, 4000) },
          { role: "user", content: RETRY_INSTRUCTION.replace("{error}", error.message) },
        );
      }
    }
  }

  logger.error(`LLM produced no valid turn after ${maxAttempts} attempts; using fallback`);
  return {
    turn: options.fallbackTurn ?? DEFAULT_FALLBACK_TURN,
    completion: lastCompletion as LlmCompletion,
    attempts: maxAttempts,
    fallback: true,
    errors,
  };
}

/**
 * Ask the adapter for the second pass. Same retry policy as `generateTurn`, but
 * a fallback is reported via `fallback` so the caller can leave the dice result
 * untouched instead of posting invented consequences.
 */
export async function generateAftermath(
  adapter: LlmAdapter,
  request: LlmRequest,
  options: TurnGeneratorOptions = {},
): Promise<AftermathGeneration> {
  const logger = options.logger ?? silentLogger;
  const maxAttempts = Math.max(1, Math.min(3, options.maxAttempts ?? 2));
  const messages = [...request.messages];
  const errors: string[] = [];
  let lastCompletion: LlmCompletion | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const completion = await adapter.complete({ ...request, messages });
    lastCompletion = completion;

    try {
      const aftermath = parseAftermath(completion.text);
      if (attempt > 1) {
        logger.info(`LLM returned a valid aftermath on attempt ${attempt}`);
      }
      return { aftermath, completion, attempts: attempt, fallback: false, errors };
    } catch (error) {
      if (!(error instanceof TurnParseError)) {
        throw error;
      }

      errors.push(error.message);
      logger.warn(
        `LLM aftermath on attempt ${attempt}/${maxAttempts} was invalid: ${error.message}`,
      );

      if (attempt < maxAttempts) {
        messages.push(
          { role: "assistant", content: completion.text.slice(0, 4000) },
          { role: "user", content: RETRY_INSTRUCTION.replace("{error}", error.message) },
        );
      }
    }
  }

  logger.error(`LLM produced no valid aftermath after ${maxAttempts} attempts; using fallback`);
  return {
    aftermath: DEFAULT_FALLBACK_AFTERMATH,
    completion: lastCompletion as LlmCompletion,
    attempts: maxAttempts,
    fallback: true,
    errors,
  };
}

function formatIssues(
  issues: readonly { path: ReadonlyArray<PropertyKey>; message: string }[],
): string {
  return issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ")
    .slice(0, 1000);
}
