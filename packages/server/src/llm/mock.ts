import type { TurnInput } from "@virtual-dm/shared";

import { DEFAULT_FALLBACK_TURN } from "./turn";
import type { LlmAdapter, LlmRequest } from "./types";

export type MockScript =
  Array<string | TurnInput> | ((request: LlmRequest, call: number) => string | TurnInput);

export interface MockAdapterOptions {
  /** Replies in order; the last one repeats. Defaults to a safe turn. */
  responses?: MockScript;
  model?: string;
}

export interface MockAdapter extends LlmAdapter {
  readonly calls: LlmRequest[];
}

/**
 * Scripted adapter for tests and offline development. It never talks to a
 * network and records every request so tests can assert on prompts.
 */
export function createMockAdapter(options: MockAdapterOptions = {}): MockAdapter {
  const script = options.responses ?? [DEFAULT_FALLBACK_TURN];
  const calls: LlmRequest[] = [];

  return {
    name: "mock",
    get calls() {
      return calls;
    },
    async complete(request) {
      calls.push(request);
      const index = calls.length - 1;
      const reply =
        typeof script === "function"
          ? script(request, index)
          : (script[Math.min(index, script.length - 1)] ?? DEFAULT_FALLBACK_TURN);

      return {
        text: typeof reply === "string" ? reply : JSON.stringify(reply),
        model: options.model ?? "mock",
        usage: null,
      };
    },
  };
}
