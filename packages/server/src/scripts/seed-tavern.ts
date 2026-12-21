import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../config";
import { loadDotEnv } from "../env";
import { parseAdventure } from "../adventure/parser";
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
    beatProgress: [],
    createdAt: new Date().toISOString(),
  });
}

await store.saveAdventure(markdown);

// Also materialize NPC/fact/scene JSON so M7 state changes can persist per-entity.
const adventure = parseAdventure(markdown);
for (const npc of adventure.npcs) {
  await store.saveNpc(npc);
}
for (const fact of adventure.facts) {
  await store.saveFact(fact);
}
for (const scene of adventure.scenes) {
  await store.saveScene(scene);
}

console.log(`Seeded tavern adventure into ${store.rootDir}`);
console.log(`Materialized ${adventure.npcs.length} NPCs, ${adventure.facts.length} facts, ${adventure.scenes.length} scenes as JSON.`);
console.log("Start the server and press F5 in Foundry after rebuilding the module.");
