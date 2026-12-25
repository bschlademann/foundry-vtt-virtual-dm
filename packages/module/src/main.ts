import {
  parseComposerInput,
  resolveComposerTargets,
  type CheckDecisionChoice,
  type CombatActionKind,
  type CombatEncounter,
  type KnownNpc,
  type KnownQuestLink,
  type RollCheckMessage,
  type SceneNpc,
  type ServerMessage,
  type UpdateNpcJournalMessage,
} from "@virtual-dm/shared";

import { buildActorImport, listCharacterActors, type ActorOption } from "./actor";
import { postChatLine } from "./chat";
import { VirtualDmPanel } from "./panel";
import { rollAbilityCheck, rollSkillCheck } from "./rolls";
import { getSettings, MODULE_ID, MODULE_VERSION, registerSettings } from "./settings";
import { VirtualDmSocket, type ConnectionState } from "./socket";
import { playTtsAudio, speakText } from "./tts";

const CHECK_SKILL = "per" as const;
const CHECK_DC = 14;

let panel: VirtualDmPanel | null = null;
let socket: VirtualDmSocket | null = null;
let clientSignature = "";

let currentState: ConnectionState = "disconnected";
let currentDetail: string | undefined;
let currentLatency: number | null = null;

let actors: ActorOption[] = [];
let selectedActorId = "";
let pcLabel: string | null = null;
let sceneTitle: string | null = null;
let sceneLocationName: string | null = null;
let sceneDiscoveries: string[] = [];
let sceneNpcs: SceneNpc[] = [];
let knownNpcs: KnownNpc[] = [];
let questCatalog: KnownQuestLink[] = [];
let combat: CombatEncounter | null = null;
let myCombatantId: string | null = null;

function log(line: string, speaker?: string): void {
  console.log(`${MODULE_ID} | ${line}`);
  if (speaker === undefined) {
    panel?.appendLog(line);
    return;
  }
  panel?.appendLog(line, speaker);
}

function refreshPanel(): void {
  if (!panel) {
    return;
  }
  panel.update({
    state: currentState,
    ...(currentDetail !== undefined ? { detail: currentDetail } : {}),
    url: getSettings().serverUrl,
    latencyMs: currentLatency,
    actors,
    selectedActorId,
    pcLabel,
    sceneTitle,
    sceneLocationName,
    sceneDiscoveries,
    sceneNpcs,
    knownNpcs,
    questCatalog,
    combat,
    myCombatantId,
  });
}

function refreshActors(): void {
  actors = listCharacterActors();
  if (!actors.some((actor) => actor.id === selectedActorId)) {
    selectedActorId = game.user.character?.id ?? actors[0]?.id ?? "";
  }
  refreshPanel();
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
      playerId: game.user.id,
      foundryVersion: game.version,
      systemId: game.system.id,
      systemVersion: game.system.version,
    },
    handlers: {
      onStateChange: (state, detail) => {
        currentState = state;
        currentDetail = detail;
        refreshPanel();
      },
      onLatency: (ms) => {
        currentLatency = ms;
        refreshPanel();
      },
      onLog: log,
      onMessage: handleServerMessage,
    },
  });

  clientSignature = signature;
  return socket;
}

function importActor(actorId: string): void {
  const actor = game.actors.get(actorId);
  if (!actor) {
    log("Charakter nicht gefunden. Bitte die Actor-Liste neu laden.");
    refreshActors();
    return;
  }

  const client = ensureClient();
  if (!client.connected) {
    log("Nicht verbunden – PC-Import nicht gesendet.");
    return;
  }

  const payload = buildActorImport(actor);
  const sent = client.send({
    type: "actorImport",
    actorId: payload.actorId,
    sheet: payload.sheet,
    raw: payload.raw,
  });

  if (!sent) {
    log("PC-Import konnte nicht gesendet werden.");
    return;
  }

  selectedActorId = actor.id;
  myCombatantId = `pc-${actor.id.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120)}`;
  pcLabel = `${payload.sheet.name} – Stufe ${payload.sheet.level}`;
  log(`PC-Import gesendet: ${payload.sheet.name}.`);
  refreshPanel();
}

function requestCheck(): void {
  const client = socket;
  if (!client || !client.connected) {
    log("Nicht verbunden – Check nicht angefordert.");
    return;
  }

  const sent = client.send({
    type: "requestCheck",
    kind: "skill",
    skill: CHECK_SKILL,
    dc: CHECK_DC,
  });
  if (!sent) {
    log("Check konnte nicht angefordert werden.");
  }
}

function startScene(): void {
  const client = socket;
  if (!client || !client.connected) {
    log("Nicht verbunden – Szene kann nicht eröffnet werden.");
    return;
  }

  if (!client.send({ type: "startScene" })) {
    log("Szene konnte nicht eröffnet werden.");
    return;
  }

  panel?.clearCheckOffer();
  log("Szene wird eröffnet …");
}

function saveNpcNote(npcId: string, note: string): void {
  const client = socket;
  if (!client || !client.connected) {
    log("Nicht verbunden – Notiz nicht gespeichert.");
    return;
  }
  client.send({ type: "updateNpcNote", npcId, note });
}

function saveNpcJournal(edit: Omit<UpdateNpcJournalMessage, "type">): void {
  const client = socket;
  if (!client || !client.connected) {
    log("Nicht verbunden – Journal nicht gespeichert.");
    return;
  }
  client.send({ type: "updateNpcJournal", ...edit });
}

/**
 * Validate the composer line locally so the input can stay in the field when it
 * is invalid. The server parses the same line again and has the last word.
 */
function sendAction(text: string): boolean {
  const action = text.trim();
  if (action.length === 0) {
    return false;
  }

  const parsed = parseComposerInput(action);
  if (parsed.kind === "invalid") {
    log(parsed.message);
    return false;
  }

  if (parsed.kind === "speech") {
    const resolved = resolveComposerTargets(parsed.targets, sceneNpcs);
    if (resolved.kind === "invalid") {
      log(resolved.message);
      return false;
    }
  }

  const client = socket;
  if (!client || !client.connected) {
    log("Nicht verbunden – Aktion nicht gesendet.");
    return false;
  }

  if (parsed.kind === "action") {
    log(`[Du] ${parsed.text}`, "Du");
  } else if (parsed.kind === "dm") {
    log(`[Du, OOC] ${parsed.text}`, "Du");
  }
  // Speech is echoed by the server as a PC chat line, so it is only logged once.

  if (!client.send({ type: "playerAction", text: action })) {
    log("Aktion konnte nicht gesendet werden.");
    return false;
  }

  panel?.clearCheckOffer();
  return true;
}

function sendCheckDecision(requestId: string, choice: CheckDecisionChoice): boolean {
  const client = socket;
  if (!client || !client.connected) {
    log("Nicht verbunden – Würfelwahl nicht gesendet.");
    return false;
  }

  const sent = client.send({ type: "checkDecision", requestId, choice });
  if (!sent) {
    log("Würfelwahl konnte nicht gesendet werden.");
    return false;
  }

  if (choice !== "cancel") {
    log("Wurf bestätigt.");
  }
  return true;
}

async function handleRollCheck(message: RollCheckMessage): Promise<void> {
  const actor = game.actors.get(message.actorId);
  if (!actor) {
    log(`Actor ${message.actorId} nicht gefunden – Wurf abgebrochen.`);
    return;
  }

  const label = message.skill ?? message.ability ?? "Check";
  const modeLabel =
    message.mode === "advantage"
      ? " mit Vorteil"
      : message.mode === "disadvantage"
        ? " mit Nachteil"
        : "";
  log(`Würfle ${label}${modeLabel} gegen SG ${message.dc} …`);

  try {
    const outcome =
      message.kind === "skill" && message.skill !== null
        ? await rollSkillCheck(actor, message.skill, message.dc, message.mode)
        : message.ability !== null
          ? await rollAbilityCheck(actor, message.ability, message.dc, message.mode)
          : null;

    if (outcome === null) {
      log("Ungültige Wurf-Anfrage erhalten.");
      return;
    }

    const client = socket;
    const sent = client?.send({
      type: "checkResult",
      requestId: message.requestId,
      mode: message.mode,
      total: outcome.total,
      die: outcome.die,
      dice: outcome.dice,
      modifier: outcome.modifier,
      formula: outcome.formula.slice(0, 200),
      messageId: outcome.messageId,
    });

    if (sent !== true) {
      log("Wurfergebnis konnte nicht an den Server gesendet werden.");
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    log(`Wurf fehlgeschlagen: ${text}`);
    socket?.send({
      type: "checkError",
      requestId: message.requestId,
      message: text.slice(0, 500),
    });
  }
}

function sendCombatAction(action: {
  encounterId: string;
  action: CombatActionKind;
  attackId?: string;
  targetId?: string;
}): void {
  const sent = socket?.send({ type: "combatAction", ...action });
  if (sent !== true) {
    log("Kampf-Aktion konnte nicht gesendet werden.");
  }
}

function handleServerMessage(message: ServerMessage): void {
  switch (message.type) {
    case "welcome":
      log(`Angemeldet als ${game.user.name}.`);
      refreshPanel();
      return;

    case "notice":
      log(message.text);
      return;

    case "sceneState":
      sceneTitle = message.title;
      sceneLocationName = message.locationName ?? null;
      sceneDiscoveries = message.discoveries ?? [];
      sceneNpcs = message.presentNpcs;
      refreshPanel();
      return;

    case "knownNpcs":
      knownNpcs = message.npcs;
      questCatalog = message.questCatalog;
      refreshPanel();
      return;

    case "dmAnswer":
      log(`[DM, OOC] ${message.text}`, "Spielleiter");
      if (shouldUseSystemTts()) {
        speakText(message.text, "Spielleiter");
      }
      return;

    case "postChat": {
      const useSystemTts = shouldUseSystemTts();
      for (const delivery of message.messages) {
        const text = stripHtml(delivery.content);
        log(`[${delivery.speaker.alias}] ${text}`, delivery.speaker.alias);
        void postChatLine(delivery.speaker, delivery.content);
        if (useSystemTts) {
          speakText(text, delivery.speaker.alias);
        }
      }
      return;
    }

    case "ttsAudio":
      if (shouldUsePiperTts()) {
        playTtsAudio(message);
      }
      return;

    case "checkOffer":
      panel?.setCheckOffer(message);
      log(
        `Check-Angebot: ${message.label} gegen SG ${message.dc}. Wähle Normal, Vorteil oder Nachteil.`,
      );
      return;

    case "rollCheck":
      void handleRollCheck(message);
      return;

    case "combatState":
      combat = message.encounter;
      refreshPanel();
      return;

    case "combatDecision":
      log(`[Kampf] ${message.text}`, "Spielleiter");
      return;

    case "combatEnd":
      if (combat?.id === message.encounterId) {
        combat = null;
        refreshPanel();
      }
      return;

    case "pong":
    case "error":
      return;
  }
}

function shouldUseSystemTts(): boolean {
  const settings = getSettings();
  return settings.ttsEnabled && settings.ttsMode === "system";
}

function shouldUsePiperTts(): boolean {
  const settings = getSettings();
  return settings.ttsEnabled && settings.ttsMode === "piper";
}

function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/p>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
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
    send: (text) => sendAction(text),
    importActor,
    requestCheck,
    startScene,
    checkDecision: sendCheckDecision,
    saveNpcNote,
    saveNpcJournal,
    combatAction: sendCombatAction,
  });
  refreshPanel();
  return panel;
}

function openPanel(): void {
  refreshActors();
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
  refreshActors();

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
