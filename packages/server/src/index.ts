import { dirname } from "node:path";

import type { ServerMessage } from "@virtual-dm/shared";

import { createBridge } from "./bridge";
import { loadConfig } from "./config";
import { loadDotEnv } from "./env";
import { startHub } from "./hub";
import { createLlmAdapter } from "./llm/factory";
import { createLogger } from "./logger";
import { createOrchestrator } from "./orchestrator/orchestrator";
import { createCampaignStore } from "./store/campaign-store";
import { createPiperSynthesizer } from "./tts/piper";
import { createTtsRelay, type TtsRelay } from "./tts/relay";
import type { Synthesizer } from "./tts/types";

const envPath = loadDotEnv();

const config = loadConfig(process.env, {
  baseDir: envPath === null ? process.cwd() : dirname(envPath),
});
const logger = createLogger(config.logLevel);
const llm = createLlmAdapter(config);

if (config.token.length === 0) {
  logger.error("TOKEN is not set. Copy .env.example to .env, choose a token, and restart.");
  process.exit(1);
}

const hub = await startHub({ port: config.port, token: config.token, logger });
const store = createCampaignStore({ rootDir: config.campaignDir });

const ttsEnabled = config.ttsEngine !== "off";
const synthesizer: Synthesizer = ttsEnabled
  ? createPiperSynthesizer({
      python: config.ttsPython,
      model: config.ttsModel,
      timeoutMs: config.ttsTimeoutMs,
      sentenceSilence: config.ttsSentenceSilence,
      lengthScale: config.ttsLengthScale,
      logger,
    })
  : {
      name: "off",
      async synthesize() {
        return null;
      },
      async close() {},
    };

let tts: TtsRelay | null = null;
const transport = {
  sendTo: (clientId: string, message: ServerMessage) => {
    const delivered = hub.sendTo(clientId, message);
    if (delivered) {
      tts?.queue(clientId, message);
    }
    return delivered;
  },
  broadcast: (message: ServerMessage) => {
    const delivered = hub.broadcast(message);
    if (delivered > 0) {
      tts?.queueBroadcast(message);
    }
    return delivered;
  },
  listClientIds: () => hub.listClientIds(),
};
tts = createTtsRelay({
  transport,
  synthesizer,
  enabled: ttsEnabled,
  logger,
  maxChars: config.ttsMaxChars,
});
const bridge = createBridge({ transport, logger });

const orchestrator = createOrchestrator({
  adapter: llm,
  transport,
  getPc: () => bridge.pc,
  requestRoll: (clientId, request) => bridge.requestRoll(clientId, request),
  readAdventure: () => store.readAdventure(),
  appendLog: (entry) => store.appendLog(entry),
  saveNpc: (npc) => store.saveNpc(npc),
  listNpcs: () => store.listNpcs(),
  listFacts: () => store.listFacts(),
  listProfiles: () => store.listProfiles(),
  saveProfile: (profile) => store.saveProfile(profile),
  getPlayerNotes: () => store.getPlayerNotes(),
  savePlayerNotes: (notes) => store.savePlayerNotes(notes),
  noteOwnerForClient: (clientId) =>
    hub.getClientInfo(clientId)?.playerId ?? clientId,
  listQuests: () => store.listQuests(),
  saveQuest: (quest) => store.saveQuest(quest),
  getCampaign: () => store.getCampaign(),
  saveCampaign: (campaign) => store.saveCampaign(campaign),
  saveCurrentSceneId: async (sceneId) => {
    const campaign = await store.getCampaign();
    if (campaign === null) return;
    await store.saveCampaign({ ...campaign, currentSceneId: sceneId });
  },
  listLocations: () => store.listLocations(),
  saveLocation: (location) => store.saveLocation(location),
  getDiscoveryLedger: (pcId) => store.getDiscoveryLedger(pcId),
  saveDiscoveryLedger: (ledger) => store.saveDiscoveryLedger(ledger),
  getEncounter: () => store.getEncounter(),
  saveEncounter: (encounter) => store.saveEncounter(encounter),
  saveCurrentLocationId: async (locationId) => {
    const campaign = await store.getCampaign();
    if (campaign === null) return;
    await store.saveCampaign({ ...campaign, currentLocationId: locationId });
  },
  readHistory: () => store.readHistory(),
  saveHistory: (entries) => store.saveHistory(entries),
  logger,
  language: config.language,
});

hub.onConnect((client) => {
  void orchestrator.sendSceneState(client.id);
});
hub.onMessage((client, message) => {
  switch (message.type) {
    case "playerAction":
      orchestrator.handleAction(client.id, message.text);
      return;

    case "startScene":
      orchestrator.startScene(client.id);
      return;

    case "checkDecision":
      orchestrator.handleCheckDecision(client.id, message);
      return;

    case "combatAction":
      void orchestrator.handleCombatAction(client.id, message);
      return;

    case "updateNpcNote":
      void orchestrator.updateNpcNote(client.id, message.npcId, message.note);
      return;

    case "updateNpcJournal":
      void orchestrator.updateNpcJournal(client.id, message);
      return;

    default:
      bridge.handle(client.id, message);
  }
});
hub.onDisconnect((client) => {
  bridge.onDisconnect(client.id);
  orchestrator.cancelOffersForClient(client.id);
});

await orchestrator.load();
await orchestrator.sendSceneState();

logger.info(
  `WebSocket hub listening on ws://127.0.0.1:${hub.port} ` +
    `(adapter ${llm.name}, provider ${config.modelProvider}, model ${config.model}, ` +
    `tts ${ttsEnabled ? synthesizer.name : "off"})`,
);
logger.info(
  `Campaign directory ${store.rootDir} ` +
    `(${orchestrator.loaded ? "adventure.md loaded" : "no usable adventure.md yet"})`,
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down`);
  await orchestrator.idle();
  await tts?.close();
  try {
    await llm.close?.();
  } catch (error) {
    logger.warn("Closing the LLM adapter failed", error);
  }
  await hub.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
