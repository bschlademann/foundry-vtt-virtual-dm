import { LlmError } from "./errors";
import type { LlmAdapter, LlmRequest } from "./types";

export interface OpenAICompatibleAdapterOptions {
  /** Base URL including `/v1`, e.g. http://127.0.0.1:11434/v1 */
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  /** Ask the endpoint for a JSON object. Disable for servers that reject it. */
  jsonMode?: boolean;
  fetch?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Any OpenAI-compatible chat-completions endpoint: Ollama, OpenRouter,
 * llama.cpp, vLLM, and hosted APIs. The orchestrator sees the same contract as
 * with OpenCode.
 */
export function createOpenAICompatibleAdapter(options: OpenAICompatibleAdapterOptions): LlmAdapter {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetch ?? fetch;
  const endpoint = `${options.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;

  return {
    name: "openai-compatible",
    async complete(request) {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (options.apiKey !== undefined && options.apiKey.length > 0) {
        headers.Authorization = `Bearer ${options.apiKey}`;
      }

      const body: Record<string, unknown> = {
        model: options.model,
        messages: [
          { role: "system", content: request.system },
          ...request.messages.map((message) => ({
            role: message.role,
            content: message.content,
          })),
        ],
      };
      if (request.temperature !== undefined) {
        body.temperature = request.temperature;
      }
      if (options.jsonMode !== false) {
        body.response_format = { type: "json_object" };
      }

      const signal = combineSignal(request.signal, timeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (request.signal?.aborted === true) {
          throw new LlmError("cancelled", "LLM request was cancelled", { cause: error });
        }
        const reason = error instanceof Error ? error.message : String(error);
        throw new LlmError("transport", `LLM endpoint unreachable at ${endpoint}: ${reason}`, {
          cause: error,
        });
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw mapHttpError(payload, response.status);
      }

      const text = readMessageText(payload);
      if (text === null) {
        throw new LlmError("invalid_response", "LLM response contained no message text", {
          status: response.status,
        });
      }

      const responseModel = readModel(payload);
      return {
        text,
        model: typeof responseModel === "string" ? responseModel : options.model,
        usage: readUsage(payload),
      };
    },
  };
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

function readMessageText(payload: unknown): string | null {
  if (!isRecord(payload) || !Array.isArray(payload.choices)) {
    return null;
  }
  const first: unknown = payload.choices[0];
  if (!isRecord(first) || !isRecord(first.message)) {
    return null;
  }
  const content = first.message.content;
  return typeof content === "string" && content.trim().length > 0 ? content : null;
}

function readModel(payload: unknown): unknown {
  return isRecord(payload) ? payload.model : undefined;
}

function readUsage(
  payload: unknown,
): { inputTokens: number | null; outputTokens: number | null } | null {
  if (!isRecord(payload) || !isRecord(payload.usage)) {
    return null;
  }
  const input = payload.usage.prompt_tokens;
  const output = payload.usage.completion_tokens;
  return {
    inputTokens: typeof input === "number" ? input : null,
    outputTokens: typeof output === "number" ? output : null,
  };
}

function mapHttpError(payload: unknown, status: number): LlmError {
  const message =
    isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === "string"
      ? payload.error.message
      : `LLM request failed (HTTP ${status})`;

  if (status === 401 || status === 403) {
    return new LlmError("auth", message, { status });
  }
  if (status === 404) {
    return new LlmError("model_not_found", message, { status });
  }
  if (status === 429) {
    return new LlmError("rate_limit", message, { status });
  }
  return new LlmError("unavailable", message, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
