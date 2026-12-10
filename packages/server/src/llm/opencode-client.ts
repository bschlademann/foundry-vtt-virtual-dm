import { LlmError } from "./errors";
import {
  discoverOpenCodeServer,
  normalizeBaseUrl,
  type DiscoverOpenCodeServerOptions,
  type OpenCodeServer,
} from "./opencode-server";
import type { LlmRequest } from "./types";

export interface OpenCodeClientOptions {
  model: string;
  /** Usually "opencode" for Big Pickle. */
  providerId?: string;
  baseUrl?: string;
  password?: string;
  /** Project location the OpenCode server resolves models/config against. */
  directory?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Injected in tests to skip service discovery. */
  resolveServer?: () => Promise<OpenCodeServer>;
  discoverOptions?: DiscoverOpenCodeServerOptions;
}

export interface OpenCodeReply {
  ok: boolean;
  status: number;
  payload: unknown;
}

export interface OpenCodeClient {
  readonly model: string;
  readonly providerId: string;
  readonly directory: string;
  post(path: string, body: unknown, signal?: AbortSignal): Promise<OpenCodeReply>;
  delete(path: string): Promise<void>;
}

export const DEFAULT_OPENCODE_PROVIDER_ID = "opencode";
export const DEFAULT_OPENCODE_TIMEOUT_MS = 120_000;

/**
 * Authenticated HTTP client for a local OpenCode server.
 *
 * Shared by the stateless `generate/text` adapter and the session-backed
 * adapter, so discovery, auth headers, timeouts and error mapping cannot drift
 * apart. The OpenCode service resolves its model catalogue per project
 * location, hence the `x-opencode-directory` header on every request.
 */
export function createOpenCodeClient(options: OpenCodeClientOptions): OpenCodeClient {
  const providerId = options.providerId ?? DEFAULT_OPENCODE_PROVIDER_ID;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OPENCODE_TIMEOUT_MS;
  const fetchImpl = options.fetch ?? fetch;
  const directory = options.directory ?? process.cwd();

  let discovered: Promise<OpenCodeServer> | null = null;
  const resolveServer = async (): Promise<OpenCodeServer> => {
    if (options.baseUrl !== undefined && options.baseUrl.trim().length > 0) {
      return {
        url: normalizeBaseUrl(options.baseUrl),
        password: options.password ?? process.env.OPENCODE_PASSWORD ?? null,
        source: "explicit",
      };
    }
    if (options.resolveServer !== undefined) {
      return options.resolveServer();
    }
    discovered ??= discoverOpenCodeServer({
      ...options.discoverOptions,
      ...(options.password !== undefined ? { password: options.password } : {}),
    });
    return discovered;
  };

  const send = async (
    method: "POST" | "DELETE",
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<OpenCodeReply> => {
    const server = await resolveServer();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-opencode-directory": directory,
    };
    if (server.password !== null) {
      const credentials = Buffer.from(`opencode:${server.password}`, "utf8").toString("base64");
      headers.Authorization = `Basic ${credentials}`;
    }

    let response: Response;
    try {
      response = await fetchImpl(`${server.url}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: combineSignal(signal, timeoutMs),
      });
    } catch (error) {
      if (signal?.aborted === true) {
        throw new LlmError("cancelled", "LLM request was cancelled", { cause: error });
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new LlmError("transport", `OpenCode server unreachable at ${server.url}: ${reason}`, {
        cause: error,
      });
    }

    const payload: unknown = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, payload };
  };

  return {
    model: options.model,
    providerId,
    directory,
    post: (path, body, signal) => send("POST", path, body, signal),
    async delete(path) {
      // Best effort: a session that cannot be deleted is harmless, the server
      // cleans it up on the next start.
      await send("DELETE", path, undefined, undefined).catch(() => undefined);
    },
  };
}

/** Throw the mapped `LlmError` unless the server answered with data. */
export function assertOpenCodeReply(reply: OpenCodeReply): unknown {
  if (!reply.ok || isErrorPayload(reply.payload)) {
    throw mapOpenCodeError(reply.payload, reply.status);
  }
  return reply.payload;
}

/** True when the request failed because the session is gone (evicted/restarted). */
export function isMissingSession(reply: OpenCodeReply): boolean {
  if (reply.status === 404) {
    return true;
  }
  if (!isRecord(reply.payload)) {
    return false;
  }
  return (
    reply.payload._tag === "SessionNotFoundError" || reply.payload._tag === "LocationNotFoundError"
  );
}

/** Flatten system prompt and history into the single prompt the API expects. */
export function buildOpenCodePrompt(request: LlmRequest): string {
  const parts = ["# System instructions", request.system.trim(), "", "# Conversation"];

  for (const message of request.messages) {
    const heading = message.role === "user" ? "## Player / user" : "## Assistant (previous reply)";
    parts.push("", heading, message.content.trim());
  }

  parts.push(
    "",
    "## Task",
    "Reply with exactly one JSON object that follows the schema above. " +
      "No markdown fences, no commentary.",
  );

  return parts.join("\n");
}

export function readGeneratedText(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    return null;
  }
  const text = payload.data.text;
  if (typeof text !== "string" || text.trim().length === 0) {
    return null;
  }
  return text;
}

export function mapOpenCodeError(payload: unknown, httpStatus: number): LlmError {
  if (!isRecord(payload)) {
    return new LlmError("unavailable", `OpenCode request failed (HTTP ${httpStatus})`, {
      status: httpStatus,
    });
  }

  const tag = typeof payload._tag === "string" ? payload._tag : "UnknownError";
  const message =
    typeof payload.message === "string" && payload.message.length > 0
      ? payload.message
      : `OpenCode request failed (${tag})`;
  const status = typeof payload.status === "number" ? payload.status : httpStatus;

  switch (tag) {
    case "UnauthorizedError":
      return new LlmError("auth", message, { status });
    case "ModelNotFoundError":
    case "ProviderNotFoundError":
      return new LlmError("model_not_found", message, { status });
    case "ProviderRequestError": {
      const reason = typeof payload.reason === "string" ? payload.reason : "";
      if (reason === "rate_limit") {
        return new LlmError("rate_limit", message, {
          status,
          retryAfterMs: typeof payload.retryAfterMs === "number" ? payload.retryAfterMs : null,
        });
      }
      if (reason === "authentication") {
        return new LlmError("auth", message, { status });
      }
      return new LlmError("unavailable", message, { status });
    }
    default:
      return new LlmError("unavailable", message, { status });
  }
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

function isErrorPayload(payload: unknown): boolean {
  return isRecord(payload) && typeof payload._tag === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
