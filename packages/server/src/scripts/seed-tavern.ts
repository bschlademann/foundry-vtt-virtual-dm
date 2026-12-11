import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../config";
import { loadDotEnv } from "../env";
import { createCampaignStore } from "../store/campaign-store";

/**
 * Seed the configured campaign folder with the tavern fixture.
 *
 * Handy for the M5/M6 manual test: the server needs `campaign.json` and
 * `adventure.md` before the orchestrator can open a scene.
 */
const envPath = loadDotEnv();
const config = loadConfig(process.env, {
  baseDir: envPath === null ? process.cwd() : dirname(envPath),
});

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(here, "..", "adventure", "fixtures", "taverne.md");
const markdown = await readFile(fixturePath, "utf8");

const store = createCampaignStore({ rootDir: config.campaignDir });
await store.ensureLayout();

const existing = await store.getCampaign();
if (existing === null) {
  await store.saveCampaign({
    schemaVersion: 1,
    id: "fluesterwald",
    name: "Der Flüsterwald",
    system: "dnd5e",
    systemVersion: "5.x",
    foundryVersion: "14.371",
    currentSceneId: "taverne",
    createdAt: new Date().toISOString(),
  });
}

await store.saveAdventure(markdown);

console.log(`Seeded tavern adventure into ${store.rootDir}`);
console.log("Start the server and press F5 in Foundry after rebuilding the module.");
