import { LlmError } from "./errors";
import {
  assertOpenCodeReply,
  buildOpenCodePrompt,
  createOpenCodeClient,
  isMissingSession,
  readGeneratedText,
  type OpenCodeClientOptions,
} from "./opencode-client";
import type { LlmAdapter, LlmUsage } from "./types";

export interface OpenCodeSessionAdapterOptions extends OpenCodeClientOptions {
  /** OpenCode agent used for the DM session; "plan" keeps it read-only. */
  agent?: string;
  /** Title shown in the OpenCode UI. */
  title?: string;
}

export const DEFAULT_OPENCODE_AGENT = "plan";
export const DEFAULT_OPENCODE_SESSION_TITLE = "virtual-dm";

/**
 * Big Pickle through an OpenCode *session*.
 *
 * The desktop service applies its free-API limit to `/api/experimental/
 * generate/text`, but not to a session's own generation endpoint. This adapter
 * keeps one session per server run and calls `POST /api/session/{id}/generate`,
 * which is transient: it never mutates the session history, so turns cannot
 * drift into each other.
 *
 * If the service evicts or restarts the session, it is recreated once and the
 * call is retried.
 */
export function createOpenCodeSessionAdapter(options: OpenCodeSessionAdapterOptions): LlmAdapter {
  const client = createOpenCodeClient(options);
  const agent = options.agent ?? DEFAULT_OPENCODE_AGENT;
  const title = options.title ?? DEFAULT_OPENCODE_SESSION_TITLE;

  let session: Promise<string> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const createSession = async (): Promise<string> => {
    const reply = await client.post("/api/session", {
      title,
      agent,
      model: { id: client.model, providerID: client.providerId },
      location: { directory: client.directory },
    });
    const payload = assertOpenCodeReply(reply);
    const id = readSessionId(payload);
    if (id === null) {
      throw new LlmError("invalid_response", "OpenCode session response contained no id", {
        status: reply.status,
      });
    }
    return id;
  };

  const ensureSession = async (): Promise<string> => {
    session ??= createSession();
    try {
      return await session;
    } catch (error) {
      session = null;
      throw error;
    }
  };

  const dropSession = async (): Promise<void> => {
    if (session === null) {
      return;
    }
    const pending = session;
    session = null;
    try {
      await client.delete(`/api/session/${encodeURIComponent(await pending)}`);
    } catch {
      // Best effort; the OpenCode service also cleans up idle sessions.
    }
  };

  const complete = async (request: Parameters<LlmAdapter["complete"]>[0]) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const id = await ensureSession();
      const reply = await client.post(
        `/api/session/${encodeURIComponent(id)}/generate`,
        { prompt: buildOpenCodePrompt(request) },
        request.signal,
      );

      if (attempt === 0 && isMissingSession(reply)) {
        session = null;
        continue;
      }

      const payload = assertOpenCodeReply(reply);
      const text = readGeneratedText(payload);
      if (text === null) {
        throw new LlmError("invalid_response", "OpenCode session response contained no text", {
          status: reply.status,
        });
      }

      return { text, model: client.model, usage: readUsage(payload) };
    }

    throw new LlmError("unavailable", "OpenCode session disappeared during the request");
  };

  return {
    name: "opencode-session",
    // A session answers one generation at a time; serialise so two callers
    // cannot interleave inside the same session.
    complete: (request) => {
      const run = queue.then(
        () => complete(request),
        () => complete(request),
      );
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    async close() {
      await queue;
      await dropSession();
    },
  };
}

function readSessionId(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    return null;
  }
  const id = payload.data.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function readUsage(payload: unknown): LlmUsage | null {
  if (!isRecord(payload) || !isRecord(payload.data) || !isRecord(payload.data.tokens)) {
    return null;
  }
  const tokens = payload.data.tokens;
  return {
    inputTokens: typeof tokens.input === "number" ? tokens.input : null,
    outputTokens: typeof tokens.output === "number" ? tokens.output : null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
