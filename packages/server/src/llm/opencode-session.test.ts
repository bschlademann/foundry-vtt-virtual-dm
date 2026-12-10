import { describe, expect, it } from "vitest";

import { LlmError } from "./errors";
import { createOpenCodeSessionAdapter } from "./opencode-session";

interface RecordedCall {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
}

type Route = (call: RecordedCall) => Response | Promise<Response>;

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function routedFetch(route: Route, calls: RecordedCall[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
    const call: RecordedCall = {
      url: String(input),
      method: init?.method ?? "GET",
      body:
        init?.body === undefined
          ? null
          : (JSON.parse(String(init.body)) as Record<string, unknown>),
      headers: rawHeaders,
    };
    calls.push(call);
    return route(call);
  }) as unknown as typeof fetch;
}

const request = {
  system: "You are the DM. Reply with JSON.",
  messages: [{ role: "user" as const, content: "Ich betrete die Taverne." }],
};

describe("createOpenCodeSessionAdapter", () => {
  it("creates one session and generates through it", async () => {
    const calls: RecordedCall[] = [];
    const adapter = createOpenCodeSessionAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899/",
      password: "pw",
      directory: "C:\\campaign",
      fetch: routedFetch((call) => {
        if (call.url.endsWith("/api/session")) {
          return json({ data: { id: "ses_test" } });
        }
        return json({
          data: {
            text: '{"narration":"Hallo"}',
            tokens: { input: 42, output: 7, reasoning: 1 },
            cost: 0,
          },
        });
      }, calls),
    });

    const completion = await adapter.complete(request);

    expect(completion.text).toBe('{"narration":"Hallo"}');
    expect(completion.model).toBe("big-pickle");
    expect(completion.usage).toEqual({ inputTokens: 42, outputTokens: 7 });

    expect(calls).toHaveLength(2);
    const create = calls[0] as RecordedCall;
    expect(create.method).toBe("POST");
    expect(create.url).toBe("http://127.0.0.1:4899/api/session");
    expect(create.body).toMatchObject({
      title: "virtual-dm",
      agent: "plan",
      model: { id: "big-pickle", providerID: "opencode" },
      location: { directory: "C:\\campaign" },
    });
    expect(create.headers.Authorization).toBe(
      `Basic ${Buffer.from("opencode:pw").toString("base64")}`,
    );
    expect(create.headers["x-opencode-directory"]).toBe("C:\\campaign");

    const generate = calls[1] as RecordedCall;
    expect(generate.url).toBe("http://127.0.0.1:4899/api/session/ses_test/generate");
    expect(String(generate.body?.prompt)).toContain("You are the DM. Reply with JSON.");
    expect(String(generate.body?.prompt)).toContain("Ich betrete die Taverne.");
  });

  it("reuses the session for later turns", async () => {
    const calls: RecordedCall[] = [];
    const adapter = createOpenCodeSessionAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: routedFetch((call) => {
        return call.url.endsWith("/api/session")
          ? json({ data: { id: "ses_test" } })
          : json({ data: { text: '{"narration":"Hallo"}' } });
      }, calls),
    });

    await adapter.complete(request);
    await adapter.complete(request);

    const creates = calls.filter((call) => call.url.endsWith("/api/session"));
    const generates = calls.filter((call) => call.url.includes("/generate"));
    expect(creates).toHaveLength(1);
    expect(generates).toHaveLength(2);
  });

  it("recreates an evicted session once", async () => {
    const calls: RecordedCall[] = [];
    let sessions = 0;
    const adapter = createOpenCodeSessionAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: routedFetch((call) => {
        if (call.url.endsWith("/api/session")) {
          sessions += 1;
          return json({ data: { id: `ses_${sessions}` } });
        }
        if (call.url.includes("/ses_1/generate")) {
          return json({ _tag: "SessionNotFoundError", message: "Session not found" }, 404);
        }
        return json({ data: { text: '{"narration":"Hallo"}' } });
      }, calls),
    });

    const completion = await adapter.complete(request);

    expect(completion.text).toBe('{"narration":"Hallo"}');
    expect(sessions).toBe(2);
    expect(calls.map((call) => call.url)).toEqual([
      "http://127.0.0.1:4899/api/session",
      "http://127.0.0.1:4899/api/session/ses_1/generate",
      "http://127.0.0.1:4899/api/session",
      "http://127.0.0.1:4899/api/session/ses_2/generate",
    ]);
  });

  it("maps provider errors", async () => {
    const adapter = createOpenCodeSessionAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: routedFetch((call) => {
        if (call.url.endsWith("/api/session")) {
          return json({ data: { id: "ses_test" } });
        }
        return json(
          {
            _tag: "ProviderRequestError",
            providerID: "opencode",
            reason: "rate_limit",
            message: "Free usage limit reached.",
            status: 429,
            retryAfterMs: 4_347_000,
          },
          502,
        );
      }, []),
    });

    const error = (await adapter.complete(request).catch((caught: unknown) => caught)) as LlmError;

    expect(error).toBeInstanceOf(LlmError);
    expect(error.kind).toBe("rate_limit");
    expect(error.retryAfterMs).toBe(4_347_000);
  });

  it("rejects a response without text", async () => {
    const adapter = createOpenCodeSessionAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: routedFetch((call) => {
        return call.url.endsWith("/api/session")
          ? json({ data: { id: "ses_test" } })
          : json({ data: {} });
      }, []),
    });

    const error = (await adapter.complete(request).catch((caught: unknown) => caught)) as LlmError;

    expect(error.kind).toBe("invalid_response");
  });

  it("deletes the session on close", async () => {
    const calls: RecordedCall[] = [];
    const adapter = createOpenCodeSessionAdapter({
      model: "big-pickle",
      baseUrl: "http://127.0.0.1:4899",
      fetch: routedFetch((call) => {
        if (call.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        return call.url.endsWith("/api/session")
          ? json({ data: { id: "ses_test" } })
          : json({ data: { text: '{"narration":"Hallo"}' } });
      }, calls),
    });

    await adapter.complete(request);
    await adapter.close?.();

    const deletion = calls.find((call) => call.method === "DELETE");
    expect(deletion?.url).toBe("http://127.0.0.1:4899/api/session/ses_test");
  });
});
