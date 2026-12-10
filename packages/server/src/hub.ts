import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";

import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  type ClientMessage,
  type ErrorCode,
  type ServerMessage,
} from "@virtual-dm/shared";
import { WebSocket, WebSocketServer } from "ws";

import { silentLogger, type Logger } from "./logger";
import { isAllowedOrigin } from "./origin";

export interface HubOptions {
  /** Port to bind; pass 0 for an ephemeral port (used in tests). */
  port: number;
  /** Interface to bind, defaults to loopback only. */
  host?: string;
  /** Shared secret the module must present in its hello message. */
  token: string;
  serverVersion?: string;
  campaignId?: string | null;
  logger?: Logger;
  heartbeatMs?: number;
  helloTimeoutMs?: number;
}

export interface Hub {
  /** Actual bound port (useful when options.port was 0). */
  readonly port: number;
  readonly clientCount: number;
  close(): Promise<void>;
}

const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_HELLO_TIMEOUT_MS = 10_000;
const MAX_PAYLOAD_BYTES = 64 * 1024;

interface SocketState {
  authorized: boolean;
  alive: boolean;
  helloTimeout: ReturnType<typeof setTimeout> | null;
  remote: string;
}

/**
 * Start the authenticated WebSocket hub.
 *
 * The first message on every connection must be a valid `hello` with the shared
 * token. Only after the handshake are `ping` messages accepted and answered.
 */
export async function startHub(options: HubOptions): Promise<Hub> {
  if (options.token.length === 0) {
    throw new Error("TOKEN is required: refusing to start the hub without authentication.");
  }

  const host = options.host ?? "127.0.0.1";
  const logger = options.logger ?? silentLogger;
  const serverVersion = options.serverVersion ?? "0.1.0";
  const campaignId = options.campaignId ?? null;

  const wss = new WebSocketServer({ host, port: options.port, maxPayload: MAX_PAYLOAD_BYTES });
  const states = new WeakMap<WebSocket, SocketState>();

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    wss.once("error", onError);
    wss.once("listening", () => {
      wss.off("error", onError);
      resolve();
    });
  });

  const address = wss.address();
  const port =
    address !== null && typeof address !== "string" ? (address as AddressInfo).port : options.port;

  const send = (socket: WebSocket, message: ServerMessage): void => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };

  const fail = (socket: WebSocket, state: SocketState, code: ErrorCode, message: string): void => {
    send(socket, { type: "error", code, message });
    clearHelloTimeout(state);
    socket.close(1008, code);
  };

  wss.on("connection", (socket, request) => {
    const origin = request.headers.origin;

    if (!isAllowedOrigin(origin)) {
      logger.warn(`Rejected connection from origin ${origin ?? "(none)"}`);
      socket.close(1008, "Origin not allowed");
      return;
    }

    const remote = request.socket.remoteAddress ?? "unknown";
    const state: SocketState = {
      authorized: false,
      alive: true,
      helloTimeout: null,
      remote,
    };
    states.set(socket, state);

    state.helloTimeout = setTimeout(() => {
      if (!state.authorized) {
        fail(socket, state, "protocol", "Handshake timeout: send hello first.");
      }
    }, options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS);
    state.helloTimeout.unref?.();

    logger.debug(`Connection opened from ${remote}`);

    const handleRawMessage = (raw: string): void => {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        fail(socket, state, "protocol", "Message is not valid JSON.");
        return;
      }

      const parsed = ClientMessageSchema.safeParse(json);
      if (!parsed.success) {
        const detail = describeIssues(parsed.error.issues);
        logger.warn(`Protocol mismatch from ${remote}: ${detail}`);
        fail(socket, state, "protocol", `Message does not match the protocol schema (${detail}).`);
        return;
      }

      const message: ClientMessage = parsed.data;

      if (!state.authorized) {
        if (message.type !== "hello") {
          fail(socket, state, "protocol", "Send hello before any other message.");
          return;
        }
        if (message.token.length === 0) {
          logger.warn(`Rejected hello from ${remote}: no token provided`);
          fail(
            socket,
            state,
            "unauthorized",
            "No token provided. Enter the server token in the module settings and save.",
          );
          return;
        }

        if (!tokensMatch(message.token, options.token)) {
          logger.warn(`Rejected hello from ${remote}: invalid token`);
          fail(socket, state, "unauthorized", "Invalid token.");
          return;
        }

        state.authorized = true;
        clearHelloTimeout(state);
        send(socket, {
          type: "welcome",
          protocol: PROTOCOL_VERSION,
          serverVersion,
          campaignId,
        });
        logger.info(
          `Client "${message.client.name} ${message.client.version}" connected from ${remote}`,
        );
        return;
      }

      if (message.type === "ping") {
        send(socket, { type: "pong", at: message.at });
        return;
      }

      fail(socket, state, "protocol", "Unexpected message after handshake.");
    };

    socket.on("pong", () => {
      state.alive = true;
    });

    socket.on("message", (data) => {
      state.alive = true;
      handleRawMessage(String(data));
    });

    socket.on("error", (error) => {
      logger.warn(`Socket error from ${remote}: ${error.message}`);
    });

    socket.on("close", (code) => {
      clearHelloTimeout(state);
      logger.debug(`Connection from ${remote} closed (${code})`);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      const state = states.get(socket);
      if (!state) {
        continue;
      }
      if (!state.alive) {
        logger.warn(`Terminating unresponsive client ${state.remote}`);
        socket.terminate();
        continue;
      }
      state.alive = false;
      socket.ping();
    }
  }, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  heartbeat.unref?.();

  let closed = false;

  return {
    port,
    get clientCount() {
      return wss.clients.size;
    },
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      clearInterval(heartbeat);
      for (const socket of wss.clients) {
        socket.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      logger.info("WebSocket hub closed");
    },
  };
}

function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function clearHelloTimeout(state: SocketState): void {
  if (state.helloTimeout !== null) {
    clearTimeout(state.helloTimeout);
    state.helloTimeout = null;
  }
}

interface IssueLike {
  path: ReadonlyArray<PropertyKey>;
  code: string;
}

/**
 * Turn zod issues into a short "path: code" list. Values are never included, so
 * the token cannot leak into logs even when validation fails.
 */
function describeIssues(issues: ReadonlyArray<IssueLike>): string {
  const parts = issues.slice(0, 3).map((issue) => {
    const path = issue.path.map(String).join(".") || "(root)";
    return `${path}: ${issue.code}`;
  });
  if (issues.length > 3) {
    parts.push(`+${issues.length - 3} more`);
  }
  return parts.join(", ");
}
