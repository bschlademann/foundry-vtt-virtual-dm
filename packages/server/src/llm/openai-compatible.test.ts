import { describe, expect, it } from "vitest";

import { LlmError } from "./errors";
import { createOpenAICompatibleAdapter } from "./openai-compatible";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function respond(payload: unknown, status = 200, calls: FetchCall[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

const request = {
  system: "SYSTEM",
  messages: [{ role: "user" as const, content: "Hallo" }],
  temperature: 0.4,
};

describe("createOpenAICompatibleAdapter", () => {
  it("sends system and history to /chat/completions", async () => {
    const calls: FetchCall[] = [];
    const adapter = createOpenAICompatibleAdapter({
      baseUrl: "http://127.0.0.1:11434/v1/",
      model: "qwen3:4b",
      apiKey: "key",
      fetch: respond(
        {
          model: "qwen3:4b",
          choices: [{ message: { content: '{"narration":"Servus"}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 8 },
        },
        200,
        calls,
      ),
    });

    const completion = await adapter.complete(request);
    const call = calls[0] as FetchCall;

    expect(call.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect((call.init.headers as Record<string, string>).Authorization).toBe("Bearer key");

    const body = JSON.parse(String(call.init.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      temperature: number;
      response_format: { type: string };
    };
    expect(body.model).toBe("qwen3:4b");
    expect(body.messages[0]).toEqual({ role: "system", content: "SYSTEM" });
    expect(body.messages[1]).toEqual({ role: "user", content: "Hallo" });
    expect(body.temperature).toBe(0.4);
    expect(body.response_format).toEqual({ type: "json_object" });

    expect(completion.text).toBe('{"narration":"Servus"}');
    expect(completion.usage).toEqual({ inputTokens: 12, outputTokens: 8 });
  });

  it("can omit JSON mode for servers that reject it", async () => {
    const calls: FetchCall[] = [];
    const adapter = createOpenAICompatibleAdapter({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:4b",
      jsonMode: false,
      fetch: respond({ choices: [{ message: { content: "{}" } }] }, 200, calls),
    });

    await adapter.complete(request);

    const body = JSON.parse(String((calls[0] as FetchCall).init.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty("response_format");
  });

  it("maps HTTP 429 to a retryable rate limit", async () => {
    const adapter = createOpenAICompatibleAdapter({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:4b",
      fetch: respond({ error: { message: "Too many requests" } }, 429),
    });

    const error = (await adapter.complete(request).catch((caught: unknown) => caught)) as LlmError;

    expect(error.kind).toBe("rate_limit");
    expect(error.retryable).toBe(true);
    expect(error.message).toBe("Too many requests");
  });

  it("rejects an empty completion", async () => {
    const adapter = createOpenAICompatibleAdapter({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:4b",
      fetch: respond({ choices: [{ message: { content: "" } }] }),
    });

    const error = (await adapter.complete(request).catch((caught: unknown) => caught)) as LlmError;

    expect(error.kind).toBe("invalid_response");
  });
});
