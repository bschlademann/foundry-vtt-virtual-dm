import { loadConfig } from "./config";
import { loadDotEnv } from "./env";
import { startHub } from "./hub";
import { createLogger } from "./logger";

loadDotEnv();

const config = loadConfig();
const logger = createLogger(config.logLevel);

if (config.token.length === 0) {
  logger.error("TOKEN is not set. Copy .env.example to .env, choose a token, and restart.");
  process.exit(1);
}

const hub = await startHub({ port: config.port, token: config.token, logger });

logger.info(
  `WebSocket hub listening on ws://127.0.0.1:${hub.port} ` +
    `(provider ${config.modelProvider}, model ${config.model})`,
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down`);
  await hub.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
