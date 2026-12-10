import {
  PROTOCOL_VERSION,
  ServerMessageSchema,
  type ClientInfo,
  type ClientMessage,
  type ServerMessage,
} from "@virtual-dm/shared";

export type ConnectionState = "disconnected" | "connecting" | "reconnecting" | "connected";

export interface SocketHandlers {
  onStateChange(state: ConnectionState, detail?: string): void;
  onLog(line: string): void;
  onMessage?(message: ServerMessage): void;
  onLatency?(ms: number): void;
}

export interface SocketOptions {
  url: string;
  token: string;
  client: ClientInfo;
  handlers: SocketHandlers;
}

const PING_INTERVAL_MS = 20_000;
const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 8_000;

/**
 * WebSocket client for the virtual-DM server.
 *
 * Handles the hello handshake, app-level ping/pong, latency measurement and
 * exponential-backoff reconnects. It never reconnects after an authentication
 * failure, so a wrong token does not hammer the server.
 */
export class VirtualDmSocket {
  readonly #options: SocketOptions;

  #socket: WebSocket | null = null;
  #running = false;
  #attempt = 0;
  #latencyMs: number | null = null;
  #ready = false;

  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #connectTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SocketOptions) {
    this.#options = options;
  }

  get latencyMs(): number | null {
    return this.#latencyMs;
  }

  get connected(): boolean {
    return this.#ready;
  }

  /** Send a protocol message; returns false when not authenticated yet. */
  send(message: ClientMessage): boolean {
    if (!this.#ready) {
      return false;
    }
    return this.#send(message);
  }

  connect(): void {
    if (this.#running) {
      return;
    }
    this.#running = true;
    this.#attempt = 0;
    this.#open();
  }

  disconnect(): void {
    this.#running = false;
    this.#attempt = 0;
    this.#ready = false;
    this.#clearTimers();

    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      socket.onclose = null;
      socket.close();
    }

    this.#setState("disconnected");
    this.#options.handlers.onLog("Verbindung getrennt.");
  }

  #open(): void {
    const token = this.#options.token.trim();
    if (token.length === 0) {
      this.#running = false;
      this.#setState("disconnected", "Kein Token gesetzt");
      this.#options.handlers.onLog(
        "Kein Token gesetzt. Bitte in den Moduleinstellungen eintragen und speichern.",
      );
      return;
    }

    this.#setState(this.#attempt === 0 ? "connecting" : "reconnecting");
    this.#options.handlers.onLog(`Verbinde mit ${this.#options.url} …`);

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.#options.url);
    } catch {
      this.#options.handlers.onLog("Ungültige Server-URL.");
      this.#scheduleReconnect();
      return;
    }

    this.#socket = socket;

    this.#connectTimer = setTimeout(() => {
      if (socket.readyState !== WebSocket.OPEN) {
        this.#options.handlers.onLog("Zeitüberschreitung beim Verbindungsaufbau.");
        socket.close();
      }
    }, CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      this.#clearConnectTimer();
      this.#options.handlers.onLog("Verbindung offen, authentifiziere …");
      this.#send({
        type: "hello",
        protocol: PROTOCOL_VERSION,
        token,
        client: this.#options.client,
      });
    };

    socket.onmessage = (event) => {
      this.#handleMessage(event.data);
    };

    socket.onerror = () => {
      this.#options.handlers.onLog("WebSocket-Fehler.");
    };

    socket.onclose = (event) => {
      this.#clearConnectTimer();
      this.#stopPing();
      this.#ready = false;
      if (this.#socket === socket) {
        this.#socket = null;
      }
      if (!this.#running) {
        return;
      }
      this.#options.handlers.onLog(`Verbindung getrennt (Code ${event.code}).`);
      this.#scheduleReconnect();
    };
  }

  #handleMessage(data: unknown): void {
    if (typeof data !== "string") {
      this.#options.handlers.onLog("Unerwartete Binärnachricht vom Server.");
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      this.#options.handlers.onLog("Ungültige JSON-Nachricht vom Server.");
      return;
    }

    const parsed = ServerMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.#options.handlers.onLog("Server-Nachricht passt nicht zum Protokoll.");
      return;
    }

    const message: ServerMessage = parsed.data;
    this.#options.handlers.onMessage?.(message);

    switch (message.type) {
      case "welcome":
        this.#attempt = 0;
        this.#latencyMs = null;
        this.#ready = true;
        this.#setState("connected");
        this.#options.handlers.onLog(
          `Verbunden (Server ${message.serverVersion}, Protokoll ${message.protocol}).`,
        );
        this.#startPing();
        break;

      case "pong": {
        const latency = Math.max(0, Date.now() - message.at);
        this.#latencyMs = latency;
        this.#options.handlers.onLatency?.(latency);
        break;
      }

      case "error":
        this.#options.handlers.onLog(`Server meldet Fehler [${message.code}]: ${message.message}`);
        if (message.code === "unauthorized") {
          this.#running = false;
          this.#ready = false;
          this.#setState("disconnected", "Token abgelehnt");
        }
        break;
    }
  }

  #send(message: ClientMessage): boolean {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
  }

  #scheduleReconnect(): void {
    this.#stopPing();
    this.#clearReconnectTimer();

    const delay = Math.min(MIN_RECONNECT_MS * 2 ** this.#attempt, MAX_RECONNECT_MS);
    this.#attempt += 1;

    this.#setState("reconnecting", `Nächster Versuch in ${Math.round(delay / 1000)} s`);
    this.#options.handlers.onLog(`Neuer Versuch in ${Math.round(delay / 1000)} s …`);

    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      if (this.#running) {
        this.#open();
      }
    }, delay);
  }

  #startPing(): void {
    this.#stopPing();
    this.#pingTimer = setInterval(() => {
      this.#send({ type: "ping", at: Date.now() });
    }, PING_INTERVAL_MS);
  }

  #stopPing(): void {
    if (this.#pingTimer !== null) {
      clearInterval(this.#pingTimer);
      this.#pingTimer = null;
    }
  }

  #clearConnectTimer(): void {
    if (this.#connectTimer !== null) {
      clearTimeout(this.#connectTimer);
      this.#connectTimer = null;
    }
  }

  #clearReconnectTimer(): void {
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
  }

  #clearTimers(): void {
    this.#clearConnectTimer();
    this.#clearReconnectTimer();
    this.#stopPing();
  }

  #setState(state: ConnectionState, detail?: string): void {
    this.#options.handlers.onStateChange(state, detail);
  }
}
