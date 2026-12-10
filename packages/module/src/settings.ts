export const MODULE_ID = "virtual-dm";
export const MODULE_VERSION = "0.1.0";

export interface ModuleSettings {
  serverUrl: string;
  token: string;
  autoConnect: boolean;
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
}

export function getSettings(): ModuleSettings {
  return {
    serverUrl: String(game.settings.get(MODULE_ID, "serverUrl") ?? "").trim(),
    token: String(game.settings.get(MODULE_ID, "token") ?? "").trim(),
    autoConnect: Boolean(game.settings.get(MODULE_ID, "autoConnect")),
  };
}
