import { loadConfig } from "./config";
import { createBridge } from "./bridge";
import { loadDotEnv } from "./env";
import { startHub } from "./hub";
import { createLlmAdapter } from "./llm/factory";
import { createLogger } from "./logger";

loadDotEnv();

const config = loadConfig();
const logger = createLogger(config.logLevel);
const llm = createLlmAdapter(config);

if (config.token.length === 0) {
  logger.error("TOKEN is not set. Copy .env.example to .env, choose a token, and restart.");
  process.exit(1);
}

const hub = await startHub({ port: config.port, token: config.token, logger });
const bridge = createBridge({
  transport: {
    sendTo: (clientId, message) => hub.sendTo(clientId, message),
    broadcast: (message) => hub.broadcast(message),
  },
  logger,
});

hub.onMessage((client, message) => {
  bridge.handle(client.id, message);
});
hub.onDisconnect((client) => {
  bridge.onDisconnect(client.id);
});

logger.info(
  `WebSocket hub listening on ws://127.0.0.1:${hub.port} ` +
    `(adapter ${llm.name}, provider ${config.modelProvider}, model ${config.model})`,
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down`);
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
