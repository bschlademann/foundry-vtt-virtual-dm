export const MODULE_ID = "virtual-dm";
export const MODULE_VERSION = "0.1.0";

export type TtsMode = "piper" | "system" | "off";

export interface ModuleSettings {
  serverUrl: string;
  token: string;
  autoConnect: boolean;
  ttsEnabled: boolean;
  ttsMode: TtsMode;
}

export function registerSettings(): void {
  game.settings.register(MODULE_ID, "serverUrl", {
    name: "Virtual DM: Server-URL",
    hint: "WebSocket-Adresse des lokalen Virtual-DM-Servers.",
    scope: "client",
    config: true,
    type: String,
    default: "ws://127.0.0.1:8787",
  });

  game.settings.register(MODULE_ID, "token", {
    name: "Virtual DM: Token",
    hint: "Muss dem TOKEN in der .env des Servers entsprechen.",
    scope: "client",
    config: true,
    type: String,
    default: "",
  });

  game.settings.register(MODULE_ID, "autoConnect", {
    name: "Virtual DM: Automatisch verbinden",
    hint: "Öffnet das Panel beim Start und verbindet mit dem Server.",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, "ttsEnabled", {
    name: "Virtual DM: Vorlesen (TTS)",
    hint: "Liest Erzählung, NPC-Dialog und OOC-Antworten vor.",
    scope: "client",
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, "ttsMode", {
    name: "Virtual DM: TTS-Quelle",
    hint: "Piper nutzt das lokale Offline-Modell des Servers. Systemstimmen fallen auf die Web Speech API zurück.",
    scope: "client",
    config: true,
    type: String,
    choices: {
      piper: "Piper (offline, Server)",
      system: "Systemstimmen (Web Speech)",
      off: "Aus",
    },
    default: "piper",
  });
}

export function getSettings(): ModuleSettings {
  return {
    serverUrl: String(game.settings.get(MODULE_ID, "serverUrl") ?? "").trim(),
    token: String(game.settings.get(MODULE_ID, "token") ?? "").trim(),
    autoConnect: Boolean(game.settings.get(MODULE_ID, "autoConnect")),
    ttsEnabled: Boolean(game.settings.get(MODULE_ID, "ttsEnabled")),
    ttsMode: parseTtsMode(game.settings.get(MODULE_ID, "ttsMode")),
  };
}

function parseTtsMode(value: unknown): TtsMode {
  return value === "system" || value === "off" ? value : "piper";
}
