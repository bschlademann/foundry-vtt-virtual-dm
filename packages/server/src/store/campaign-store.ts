import { appendFile, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  AdventureLocationSchema,
  CAMPAIGN_SCHEMA_VERSION,
  CampaignSchema,
  CombatEncounterSchema,
  DiscoveryLedgerSchema,
  DomainIdSchema,
  FactSchema,
  NpcProfileSchema,
  NpcSchema,
  PcRecordSchema,
  PlayerNotesFileSchema,
  QuestSchema,
  SceneSchema,
  type AdventureLocation,
  type Campaign,
  type CombatEncounter,
  type DiscoveryLedger,
  type Fact,
  type Npc,
  type NpcProfile,
  type PcRecord,
  type PlayerNotesFile,
  type Quest,
  type Scene,
} from "@virtual-dm/shared";

import { writeJsonAtomic, writeTextAtomic } from "./atomic";

/** Raised when campaign data on disk is missing, unreadable or invalid. */
export class StoreError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StoreError";
  }
}

export interface CampaignStoreOptions {
  /** Campaign folder, for example `campaigns/fluesterwald`. */
  rootDir: string;
  /** Injectable clock for JSONL log names and timestamps. */
  now?: () => Date;
}

type Parser<T> = (value: unknown) => T;

interface EntityKind<T> {
  directory: string;
  label: string;
  parse: Parser<T>;
  getId: (value: T) => string;
}

const NPC_KIND: EntityKind<Npc> = {
  directory: "npcs",
  label: "NPC",
  parse: (value) => NpcSchema.parse(value),
  getId: (value) => value.id,
};

const PC_KIND: EntityKind<PcRecord> = {
  directory: "actors",
  label: "PC",
  parse: (value) => PcRecordSchema.parse(value),
  getId: (value) => value.id,
};

const SCENE_KIND: EntityKind<Scene> = {
  directory: "scenes",
  label: "scene",
  parse: (value) => SceneSchema.parse(value),
  getId: (value) => value.id,
};

const FACT_KIND: EntityKind<Fact> = {
  directory: "facts",
  label: "fact",
  parse: (value) => FactSchema.parse(value),
  getId: (value) => value.id,
};

const PROFILE_KIND: EntityKind<NpcProfile> = {
  directory: "profiles",
  label: "NPC profile",
  parse: (value) => NpcProfileSchema.parse(value),
  getId: (value) => value.npcId,
};

const QUEST_KIND: EntityKind<Quest> = {
  directory: "quests",
  label: "quest",
  parse: (value) => QuestSchema.parse(value),
  getId: (value) => value.id,
};

const LOCATION_KIND: EntityKind<AdventureLocation> = {
  directory: "locations",
  label: "location",
  parse: (value) => AdventureLocationSchema.parse(value),
  getId: (value) => value.id,
};

const DISCOVERY_KIND: EntityKind<DiscoveryLedger> = {
  directory: "discoveries",
  label: "discovery ledger",
  parse: (value) => DiscoveryLedgerSchema.parse(value),
  getId: (value) => value.pcId,
};

const LAYOUT_DIRECTORIES = [
  "npcs",
  "actors",
  "scenes",
  "facts",
  "profiles",
  "quests",
  "locations",
  "discoveries",
  "combat",
  "log",
] as const;

/**
 * Migrations run in order from the stored version up to
 * `CAMPAIGN_SCHEMA_VERSION`. Version 1 is the initial format, so the table is
 * empty for now; adding a version 2 means adding the 1 -> 2 step here.
 */
type CampaignMigration = (data: Record<string, unknown>) => Record<string, unknown>;

const CAMPAIGN_MIGRATIONS: Record<number, CampaignMigration> = {};

export interface CampaignStore {
  readonly rootDir: string;
  ensureLayout(): Promise<void>;

  getCampaign(): Promise<Campaign | null>;
  saveCampaign(campaign: Campaign): Promise<Campaign>;

  getPc(id: string): Promise<PcRecord | null>;
  savePc(pc: PcRecord): Promise<PcRecord>;
  listPcs(): Promise<PcRecord[]>;

  getNpc(id: string): Promise<Npc | null>;
  saveNpc(npc: Npc): Promise<Npc>;
  listNpcs(): Promise<Npc[]>;

  getScene(id: string): Promise<Scene | null>;
  saveScene(scene: Scene): Promise<Scene>;
  listScenes(): Promise<Scene[]>;

  getFact(id: string): Promise<Fact | null>;
  saveFact(fact: Fact): Promise<Fact>;
  listFacts(): Promise<Fact[]>;

  /** PC-visible, public NPC journal and quest links (M9). */
  getProfile(npcId: string): Promise<NpcProfile | null>;
  saveProfile(profile: NpcProfile): Promise<NpcProfile>;
  listProfiles(): Promise<NpcProfile[]>;

  getQuest(id: string): Promise<Quest | null>;
  saveQuest(quest: Quest): Promise<Quest>;
  listQuests(): Promise<Quest[]>;

  /** Exploration location state (§16 Stufe 1). */
  getLocation(id: string): Promise<AdventureLocation | null>;
  saveLocation(location: AdventureLocation): Promise<AdventureLocation>;
  listLocations(): Promise<AdventureLocation[]>;

  /** Per-PC discovery ledger and investigation clock (§16 Stufe 2). */
  getDiscoveryLedger(pcId: string): Promise<DiscoveryLedger | null>;
  saveDiscoveryLedger(ledger: DiscoveryLedger): Promise<DiscoveryLedger>;

  /** Player-private NPC notes, separated from the public NPC profile. */
  getPlayerNotes(): Promise<PlayerNotesFile>;
  savePlayerNotes(notes: PlayerNotesFile): Promise<PlayerNotesFile>;

  /** Active server-owned combat encounter (§16 Stufe 3); null clears it. */
  getEncounter(): Promise<CombatEncounter | null>;
  saveEncounter(encounter: CombatEncounter | null): Promise<void>;

  readAdventure(): Promise<string | null>;
  saveAdventure(markdown: string): Promise<void>;

  /** Compact public turn history (ring buffer). */
  readHistory<T = unknown>(): Promise<T[]>;
  saveHistory(entries: unknown[]): Promise<void>;

  /** Append one JSON line to `log/YYYY-MM-DD.jsonl`; returns the file path. */
  appendLog(entry: Record<string, unknown>): Promise<string>;
}

/**
 * File-backed campaign store.
 *
 * Layout (see plan §8.5):
 *   campaign.json, adventure.md, npcs/<id>.json, actors/<id>.json,
 *   scenes/<id>.json, facts/<id>.json, profiles/<npcId>.json,
 *   quests/<id>.json, player-notes.json, log/YYYY-MM-DD.jsonl
 *
 * JSON writes are atomic. Every read re-validates its schema, so a hand-edited
 * file cannot quietly poison the orchestrator's state.
 */
export function createCampaignStore(options: CampaignStoreOptions): CampaignStore {
  const rootDir = resolve(options.rootDir);
  const now = options.now ?? (() => new Date());

  const campaignPath = join(rootDir, "campaign.json");
  const adventurePath = join(rootDir, "adventure.md");
  const historyPath = join(rootDir, "history.json");
  const playerNotesPath = join(rootDir, "player-notes.json");
  const encounterPath = join(rootDir, "combat", "encounter.json");

  const ensureLayout = async (): Promise<void> => {
    await Promise.all(
      [rootDir, ...LAYOUT_DIRECTORIES.map((directory) => join(rootDir, directory))].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
  };

  const saveEntity = async <T>(kind: EntityKind<T>, value: T): Promise<T> => {
    const parsed = validate(kind.parse, value, kind.label);
    const filePath = entityPath(rootDir, kind.directory, kind.getId(parsed));
    await writeJsonAtomic(filePath, parsed);
    return parsed;
  };

  const getEntity = async <T>(kind: EntityKind<T>, id: string): Promise<T | null> => {
    const filePath = entityPath(rootDir, kind.directory, id);
    const raw = await readJson(filePath);
    if (raw === null) {
      return null;
    }
    return validate(kind.parse, raw, `${kind.label} "${id}"`);
  };

  const listEntities = async <T>(kind: EntityKind<T>): Promise<T[]> => {
    const directory = join(rootDir, kind.directory);
    const names = await listJsonFiles(directory);
    const values: T[] = [];

    for (const name of names) {
      const raw = await readJson(join(directory, name));
      if (raw === null) {
        // Deleted between readdir and read; nothing to load.
        continue;
      }
      values.push(validate(kind.parse, raw, `${kind.label} "${name.slice(0, -5)}"`));
    }

    return values;
  };

  return {
    rootDir,

    ensureLayout,

    async getCampaign() {
      const raw = await readJson(campaignPath);
      if (raw === null) {
        return null;
      }
      return validate(
        (value) => CampaignSchema.parse(value),
        migrateCampaign(raw),
        "campaign.json",
      );
    },

    async saveCampaign(campaign) {
      const parsed = validate((value) => CampaignSchema.parse(value), campaign, "campaign.json");
      await ensureLayout();
      await writeJsonAtomic(campaignPath, parsed);
      return parsed;
    },

    getPc: (id) => getEntity(PC_KIND, id),
    savePc: (pc) => saveEntity(PC_KIND, pc),
    listPcs: () => listEntities(PC_KIND),

    getNpc: (id) => getEntity(NPC_KIND, id),
    saveNpc: (npc) => saveEntity(NPC_KIND, npc),
    listNpcs: () => listEntities(NPC_KIND),

    getScene: (id) => getEntity(SCENE_KIND, id),
    saveScene: (scene) => saveEntity(SCENE_KIND, scene),
    listScenes: () => listEntities(SCENE_KIND),

    getFact: (id) => getEntity(FACT_KIND, id),
    saveFact: (fact) => saveEntity(FACT_KIND, fact),
    listFacts: () => listEntities(FACT_KIND),

    getProfile: (npcId) => getEntity(PROFILE_KIND, npcId),
    saveProfile: (profile) => saveEntity(PROFILE_KIND, profile),
    listProfiles: () => listEntities(PROFILE_KIND),

    getQuest: (id) => getEntity(QUEST_KIND, id),
    saveQuest: (quest) => saveEntity(QUEST_KIND, quest),
    listQuests: () => listEntities(QUEST_KIND),
    getLocation: (id) => getEntity(LOCATION_KIND, id),
    saveLocation: (location) => saveEntity(LOCATION_KIND, location),
    listLocations: () => listEntities(LOCATION_KIND),
    getDiscoveryLedger: (pcId) => getEntity(DISCOVERY_KIND, pcId),
    saveDiscoveryLedger: (ledger) => saveEntity(DISCOVERY_KIND, ledger),

    async getPlayerNotes() {
      const raw = await readJson(playerNotesPath);
      if (raw === null) return PlayerNotesFileSchema.parse({});
      return validate((value) => PlayerNotesFileSchema.parse(value), raw, "player-notes.json");
    },

    async savePlayerNotes(notes) {
      const parsed = validate((value) => PlayerNotesFileSchema.parse(value), notes, "player-notes.json");
      await ensureLayout();
      await writeJsonAtomic(playerNotesPath, parsed);
      return parsed;
    },

    async getEncounter() {
      const raw = await readJson(encounterPath);
      if (raw === null) return null;
      return validate((value) => CombatEncounterSchema.parse(value), raw, "combat/encounter.json");
    },

    async saveEncounter(encounter) {
      await ensureLayout();
      if (encounter === null) {
        await rm(encounterPath, { force: true });
        return;
      }
      const parsed = validate(
        (value) => CombatEncounterSchema.parse(value),
        encounter,
        "combat/encounter.json",
      );
      await writeJsonAtomic(encounterPath, parsed);
    },

    async readAdventure() {
      try {
        return await readFile(adventurePath, "utf8");
      } catch (error) {
        if (isErrno(error, "ENOENT")) {
          return null;
        }
        throw new StoreError(`Could not read ${adventurePath}.`, { cause: error });
      }
    },

    async saveAdventure(markdown) {
      await ensureLayout();
      await writeTextAtomic(adventurePath, markdown);
    },

    async readHistory<T>() {
      const raw = await readJson(historyPath);
      if (raw === null) return [];
      if (!Array.isArray(raw)) {
        throw new StoreError("history.json must contain a JSON array.");
      }
      return raw as T[];
    },

    async saveHistory(entries) {
      await ensureLayout();
      await writeJsonAtomic(historyPath, entries);
    },

    async appendLog(entry) {
      await ensureLayout();
      const at = now().toISOString();
      const filePath = join(rootDir, "log", `${at.slice(0, 10)}.jsonl`);
      const line = `${JSON.stringify({ at, ...entry })}\n`;
      await appendFile(filePath, line, "utf8");
      return filePath;
    },
  };
}

function validate<T>(parse: Parser<T>, value: unknown, label: string): T {
  try {
    return parse(value);
  } catch (error) {
    throw new StoreError(`${label} does not match the schema: ${formatIssues(error)}`, {
      cause: error,
    });
  }
}

function entityPath(rootDir: string, directory: string, id: string): string {
  const parsed = DomainIdSchema.safeParse(id);
  if (!parsed.success) {
    throw new StoreError(`Invalid id for ${directory}: ${JSON.stringify(id)}`);
  }
  return join(rootDir, directory, `${parsed.data}.json`);
}

async function readJson(filePath: string): Promise<unknown | null> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      return null;
    }
    throw new StoreError(`Could not read ${filePath}.`, { cause: error });
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new StoreError(`Invalid JSON in ${filePath}.`, { cause: error });
  }
}

async function listJsonFiles(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      return [];
    }
    throw new StoreError(`Could not list ${directory}.`, { cause: error });
  }

  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
}

function migrateCampaign(raw: unknown): unknown {
  if (!isRecord(raw)) {
    throw new StoreError("campaign.json must contain a JSON object.");
  }

  const storedVersion = raw.schemaVersion ?? 1;
  if (typeof storedVersion !== "number" || !Number.isInteger(storedVersion) || storedVersion < 1) {
    throw new StoreError(`Invalid campaign schemaVersion: ${String(storedVersion)}.`);
  }

  if (storedVersion > CAMPAIGN_SCHEMA_VERSION) {
    throw new StoreError(
      `campaign.json uses schema version ${storedVersion}, but this server only understands ` +
        `up to version ${CAMPAIGN_SCHEMA_VERSION}. Update the server.`,
    );
  }

  let data: Record<string, unknown> = { ...raw, schemaVersion: storedVersion };
  for (let version = storedVersion; version < CAMPAIGN_SCHEMA_VERSION; version += 1) {
    const migrate = CAMPAIGN_MIGRATIONS[version];
    if (migrate === undefined) {
      throw new StoreError(
        `No migration from campaign schema version ${version} to ${version + 1}.`,
      );
    }
    data = migrate(data);
  }

  return data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrno(error: unknown, code: string): boolean {
  return (
    error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === code
  );
}

interface IssueLike {
  path?: ReadonlyArray<PropertyKey>;
  message?: string;
}

function formatIssues(error: unknown): string {
  if (isRecord(error) && Array.isArray(error.issues)) {
    return (error.issues as IssueLike[])
      .slice(0, 5)
      .map((issue) => {
        const path = (issue.path ?? []).map(String).join(".") || "(root)";
        return `${path}: ${issue.message ?? "invalid"}`;
      })
      .join("; ");
  }

  return error instanceof Error ? error.message : String(error);
}
