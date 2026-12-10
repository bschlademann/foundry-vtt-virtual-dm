import { describe, expect, it } from "vitest";

import { LlmError } from "./errors";
import { buildOpenCodePrompt, createOpenCodeAdapter } from "./opencode";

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
  system: "You are the DM. Reply with JSON.",
  messages: [{ role: "user" as const, content: "Ich betrete die Taverne." }],
};

describe("buildOpenCodePrompt", () => {
  it("prepends the system prompt and labels the history", () => {
    const prompt = buildOpenCodePrompt({
      system: "SYSTEM RULES",
      messages: [
        { role: "user", content: "Aktion 1" },
        { role: "assistant", content: "Antwort 1" },
        { role: "user", content: "Aktion 2" },
      ],
    });

    expect(prompt).toContain("# System instructions\nSYSTEM RULES");
    expect(prompt).toContain("## Player / user\nAktion 1");
    expect(prompt).toContain("## Assistant (previous reply)\nAntwort 1");
    expect(prompt).toContain("Aktion 2");
    expect(prompt).toContain("exactly one JSON object");
  });
});

describe("createOpenCodeAdapter", () => {
  it("posts the prompt to the generate endpoint with basic auth", async () => {
    const calls: FetchCall[] = [];
    const adapter = createOpenCodeAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899/",
      password: "pw",
      fetch: respond({ data: { text: '{"narration":"Hallo"}' } }, 200, calls),
    });

    const completion = await adapter.complete(request);

    expect(completion.text).toBe('{"narration":"Hallo"}');
    expect(completion.model).toBe("big-pickle");
    expect(calls).toHaveLength(1);

    const call = calls[0] as FetchCall;
    expect(call.url).toBe("http://127.0.0.1:4899/api/experimental/generate/text");
    expect(call.init.method).toBe("POST");

    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from("opencode:pw").toString("base64")}`);
    expect(headers["x-opencode-directory"]).toBe(process.cwd());

    const body = JSON.parse(String(call.init.body)) as {
      model: { id: string; providerID: string };
      prompt: string;
    };
    expect(body.model).toEqual({ id: "big-pickle", providerID: "opencode" });
    expect(body.prompt).toContain("You are the DM. Reply with JSON.");
    expect(body.prompt).toContain("Ich betrete die Taverne.");
  });

  it("maps a rate limit with retry hint", async () => {
    const adapter = createOpenCodeAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: respond(
        {
          _tag: "ProviderRequestError",
          providerID: "opencode",
          reason: "rate_limit",
          message: "Free usage limit reached.",
          status: 429,
          retryAfterMs: 4_347_000,
        },
        502,
      ),
    });

    const error = await adapter.complete(request).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).kind).toBe("rate_limit");
    expect((error as LlmError).status).toBe(429);
    expect((error as LlmError).retryAfterMs).toBe(4_347_000);
    expect((error as LlmError).retryable).toBe(true);
  });

  it("maps auth failures", async () => {
    const adapter = createOpenCodeAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: respond({ _tag: "UnauthorizedError", message: "Authentication required" }, 401),
    });

    const error = (await adapter.complete(request).catch((caught: unknown) => caught)) as LlmError;

    expect(error.kind).toBe("auth");
    expect(error.retryable).toBe(false);
  });

  it("rejects a response without text", async () => {
    const adapter = createOpenCodeAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: respond({ data: {} }),
    });

    const error = (await adapter.complete(request).catch((caught: unknown) => caught)) as LlmError;

    expect(error.kind).toBe("invalid_response");
  });

  it("maps network failures to transport errors", async () => {
    const adapter = createOpenCodeAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });

    const error = (await adapter.complete(request).catch((caught: unknown) => caught)) as LlmError;

    expect(error.kind).toBe("transport");
    expect(error.message).toContain("unreachable");
  });

  it("uses an injected server resolver instead of discovery", async () => {
    const calls: FetchCall[] = [];
    const adapter = createOpenCodeAdapter({
      model: "big-pickle",
      resolveServer: async () => ({
        url: "http://127.0.0.1:1234",
        password: null,
        source: "explicit",
      }),
      fetch: respond({ data: { text: "{}" } }, 200, calls),
    });

    await adapter.complete(request);

    expect((calls[0] as FetchCall).url).toBe(
      "http://127.0.0.1:1234/api/experimental/generate/text",
    );
    expect((calls[0] as FetchCall).init.headers).not.toHaveProperty("Authorization");
  });
});
