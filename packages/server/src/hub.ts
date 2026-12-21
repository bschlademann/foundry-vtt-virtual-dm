import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";

import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  type ClientInfo,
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

/** An authenticated connection, handed to message handlers. */
export interface HubClient {
  readonly id: string;
  readonly info: ClientInfo;
  /** Returns false when the socket is no longer open. */
  send(message: ServerMessage): boolean;
}

export type MessageHandler = (client: HubClient, message: ClientMessage) => void;
export type ConnectHandler = (client: HubClient) => void;
export type DisconnectHandler = (client: HubClient) => void;

export interface Hub {
  /** Actual bound port (useful when options.port was 0). */
  readonly port: number;
  readonly clientCount: number;
  sendTo(clientId: string, message: ServerMessage): boolean;
  /** Sends to every authenticated client, returns the number of recipients. */
  broadcast(message: ServerMessage): number;
  /** Currently connected client ids (needed for per-client private payloads). */
  listClientIds(): string[];
  /** Stable client metadata, e.g. the Foundry player id for note ownership. */
  getClientInfo(clientId: string): ClientInfo | null;
  onMessage(handler: MessageHandler): void;
  /** Fires after a successful hello, before any later client message. */
  onConnect(handler: ConnectHandler): void;
  onDisconnect(handler: DisconnectHandler): void;
  close(): Promise<void>;
}

const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_HELLO_TIMEOUT_MS = 10_000;
// Full character imports include actor.toObject(), which is easily a few
// hundred kilobytes for a mid-level PC.
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

interface SocketState {
  authorized: boolean;
  alive: boolean;
  helloTimeout: ReturnType<typeof setTimeout> | null;
  remote: string;
  client: HubClient | null;
}

/**
 * Start the authenticated WebSocket hub.
 *
 * The first message on every connection must be a valid `hello` with the shared
 * token. Afterwards `ping` is answered here and everything else is forwarded to
 * the registered message handlers.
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
  const clients = new Map<string, { socket: WebSocket; client: HubClient }>();
  const messageHandlers: MessageHandler[] = [];
  const connectHandlers: ConnectHandler[] = [];
  const disconnectHandlers: DisconnectHandler[] = [];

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

  const send = (socket: WebSocket, message: ServerMessage): boolean => {
    if (socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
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
      client: null,
    };
    states.set(socket, state);

    state.helloTimeout = setTimeout(() => {
      if (!state.authorized) {
        fail(socket, state, "protocol", "Handshake timeout: send hello first.");
      }
    }, options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS);
    state.helloTimeout.unref?.();

    logger.debug(`Connection opened from ${remote}`);

    const authorize = (info: ClientInfo): HubClient => {
      const client: HubClient = {
        id: `cli_${crypto.randomUUID()}`,
        info,
        send: (message) => send(socket, message),
      };
      state.client = client;
      clients.set(client.id, { socket, client });
      return client;
    };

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
        const client = authorize(message.client);
        send(socket, {
          type: "welcome",
          protocol: PROTOCOL_VERSION,
          serverVersion,
          campaignId,
        });
        logger.info(
          `Client "${message.client.name} ${message.client.version}" connected from ${remote}`,
        );
        logger.debug(`Assigned client id ${client.id}`);
        for (const handler of connectHandlers) {
          try {
            handler(client);
          } catch (error) {
            logger.error("Connect handler failed", error);
          }
        }
        return;
      }

      const client = state.client;
      if (client === null) {
        fail(socket, state, "internal", "Connection lost its client state.");
        return;
      }

      if (message.type === "hello") {
        fail(socket, state, "protocol", "This connection is already authenticated.");
        return;
      }

      if (message.type === "ping") {
        send(socket, { type: "pong", at: message.at });
        return;
      }

      logger.debug(`Received ${message.type} from ${client.id}`);
      for (const handler of messageHandlers) {
        try {
          handler(client, message);
        } catch (error) {
          logger.error(`Message handler failed for ${message.type}`, error);
        }
      }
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
      const client = state.client;
      if (client !== null) {
        clients.delete(client.id);
        for (const handler of disconnectHandlers) {
          try {
            handler(client);
          } catch (error) {
            logger.error("Disconnect handler failed", error);
          }
        }
      }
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
      return clients.size;
    },
    sendTo(clientId, message) {
      const entry = clients.get(clientId);
      if (!entry) {
        return false;
      }
      return send(entry.socket, message);
    },
    broadcast(message) {
      let delivered = 0;
      for (const { socket } of clients.values()) {
        if (send(socket, message)) {
          delivered += 1;
        }
      }
      return delivered;
    },
    listClientIds() {
      return [...clients.keys()];
    },
    getClientInfo(clientId) {
      return clients.get(clientId)?.client.info ?? null;
    },
    onMessage(handler) {
      messageHandlers.push(handler);
    },
    onConnect(handler) {
      connectHandlers.push(handler);
    },
    onDisconnect(handler) {
      disconnectHandlers.push(handler);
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
