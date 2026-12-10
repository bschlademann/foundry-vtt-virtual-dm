import { loadConfig } from "./config";

const config = loadConfig();

console.log(
  `virtual-dm server scaffold ready (port ${config.port}, provider ${config.modelProvider}, model ${config.model})`,
);
console.log("The WebSocket bridge and orchestrator are not implemented yet (M1+).");
