import { VirtualDmPanel } from "./panel";
import { getSettings, MODULE_ID, MODULE_VERSION, registerSettings } from "./settings";
import { VirtualDmSocket, type ConnectionState } from "./socket";

let panel: VirtualDmPanel | null = null;
let socket: VirtualDmSocket | null = null;
let clientSignature = "";

let currentState: ConnectionState = "disconnected";
let currentDetail: string | undefined;
let currentLatency: number | null = null;

function log(line: string): void {
  console.log(`${MODULE_ID} | ${line}`);
  panel?.appendLog(line);
}

function refreshStatus(): void {
  panel?.updateStatus({
    state: currentState,
    ...(currentDetail !== undefined ? { detail: currentDetail } : {}),
    url: getSettings().serverUrl,
    latencyMs: currentLatency,
  });
}

function ensureClient(): VirtualDmSocket {
  const settings = getSettings();
  const signature = `${settings.serverUrl}\u0000${settings.token}`;

  if (socket && signature === clientSignature) {
    return socket;
  }

  socket?.disconnect();

  socket = new VirtualDmSocket({
    url: settings.serverUrl,
    token: settings.token,
    client: {
      name: "foundry-module",
      version: MODULE_VERSION,
      foundryVersion: game.version,
      systemId: game.system.id,
      systemVersion: game.system.version,
    },
    handlers: {
      onStateChange: (state, detail) => {
        currentState = state;
        currentDetail = detail;
        refreshStatus();
      },
      onLatency: (ms) => {
        currentLatency = ms;
        refreshStatus();
      },
      onLog: log,
    },
  });

  clientSignature = signature;
  return socket;
}

function ensurePanel(): VirtualDmPanel {
  if (panel) {
    return panel;
  }

  panel = new VirtualDmPanel();
  panel.setHandlers({
    connect: () => {
      ensureClient().connect();
    },
    disconnect: () => {
      socket?.disconnect();
    },
    send: (text) => {
      log(`[Du] ${text}`);
      log("Spieleraktionen werden erst in M5 an den Orchestrator angebunden.");
    },
  });
  refreshStatus();
  return panel;
}

function openPanel(): void {
  const current = ensurePanel();
  if (!current.rendered) {
    void current.render(true);
  }
}

function togglePanel(): void {
  const current = ensurePanel();
  if (current.rendered) {
    void current.close();
  } else {
    openPanel();
  }
}

Hooks.once("init", () => {
  registerSettings();

  game.keybindings.register(MODULE_ID, "toggle-panel", {
    name: "Virtual DM: Panel öffnen/schließen",
    hint: "Zeigt oder versteckt das Virtual-DM-Panel.",
    editable: [{ key: "KeyV", modifiers: ["Alt"] }],
    onDown: () => {
      togglePanel();
      return true;
    },
  });

  console.log(`${MODULE_ID} | Initialized`);
});

Hooks.once("ready", () => {
  const settings = getSettings();
  if (!settings.autoConnect) {
    return;
  }

  openPanel();

  if (settings.token.length === 0) {
    log("Kein Token gesetzt. Bitte in den Moduleinstellungen eintragen.");
    return;
  }

  ensureClient().connect();
});
