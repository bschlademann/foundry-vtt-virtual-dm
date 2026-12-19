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
const transport = {
  sendTo: (clientId: string, message: ServerMessage) => hub.sendTo(clientId, message),
  broadcast: (message: ServerMessage) => hub.broadcast(message),
};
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
  listQuests: () => store.listQuests(),
  saveQuest: (quest) => store.saveQuest(quest),
  readHistory: () => store.readHistory(),
  saveHistory: (entries) => store.saveHistory(entries),
  logger,
  language: config.language,
});

hub.onConnect((client) => {
  orchestrator.sendSceneState(client.id);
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

    default:
      bridge.handle(client.id, message);
  }
});
hub.onDisconnect((client) => {
  bridge.onDisconnect(client.id);
});

await orchestrator.load();
orchestrator.sendSceneState();

logger.info(
  `WebSocket hub listening on ws://127.0.0.1:${hub.port} ` +
    `(adapter ${llm.name}, provider ${config.modelProvider}, model ${config.model})`,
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
