import type { ServerConfig } from "../config";
import { createMockAdapter, type MockScript } from "./mock";
import { createOpenAICompatibleAdapter } from "./openai-compatible";
import { createOpenCodeAdapter } from "./opencode";
import { createOpenCodeSessionAdapter } from "./opencode-session";
import type { LlmAdapter } from "./types";

export interface CreateLlmAdapterOptions {
  fetch?: typeof fetch;
  /** Only used by the mock provider. */
  mockResponses?: MockScript;
}

/** Pick the configured provider without leaking provider details to callers. */
export function createLlmAdapter(
  config: ServerConfig,
  options: CreateLlmAdapterOptions = {},
): LlmAdapter {
  switch (config.modelProvider) {
    case "mock":
      return createMockAdapter({
        ...(options.mockResponses !== undefined ? { responses: options.mockResponses } : {}),
        model: config.model,
      });

    case "opencode": {
      const opencode = {
        model: config.model,
        ...(config.opencodeUrl !== undefined ? { baseUrl: config.opencodeUrl } : {}),
        ...(config.opencodePassword !== undefined ? { password: config.opencodePassword } : {}),
        ...(config.opencodeDirectory !== undefined ? { directory: config.opencodeDirectory } : {}),
        ...(config.llmTimeoutMs !== undefined ? { timeoutMs: config.llmTimeoutMs } : {}),
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      };
      // Session mode is the working default for the local desktop service: its
      // free-API limit rejects the stateless generate endpoint.
      return config.opencodeMode === "generate"
        ? createOpenCodeAdapter(opencode)
        : createOpenCodeSessionAdapter(opencode);
    }

    case "openai-compatible":
      if (config.baseUrl === undefined || config.baseUrl.trim().length === 0) {
        throw new Error(
          "MODEL_PROVIDER=openai-compatible requires BASE_URL (for example http://127.0.0.1:11434/v1).",
        );
      }
      return createOpenAICompatibleAdapter({
        baseUrl: config.baseUrl,
        model: config.model,
        ...(config.llmApiKey !== undefined ? { apiKey: config.llmApiKey } : {}),
        ...(config.llmTimeoutMs !== undefined ? { timeoutMs: config.llmTimeoutMs } : {}),
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      });
  }
}
