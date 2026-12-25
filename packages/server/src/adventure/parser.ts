import matter from "gray-matter";
import { parseDocument } from "yaml";

import {
  ADVENTURE_FORMAT,
  ADVENTURE_VERSION,
  AdventureCheckSchema,
  AdventureKnownRelationsYamlSchema,
  AdventureCheckYamlSchema,
  AdventureEnemyYamlSchema,
  AdventureFactsYamlSchema,
  AdventureLocationSchema,
  AdventureLocationYamlSchema,
  AdventureMetaSchema,
  AdventureNpcYamlSchema,
  AdventureSceneYamlSchema,
  DomainIdSchema,
  type AdventureCheck,
  type AdventureLocation,
  type AdventureMeta,
  type AdventurePublicRelation,
  type Fact,
  type Npc,
  type Statblock,
  type Scene,
} from "@virtual-dm/shared";

/** One non-fatal problem found while reading an adventure file. */
export interface AdventureWarning {
  /** 1-based line in the source markdown. */
  line: number;
  message: string;
}

/** The runtime view of one parsed adventure file. */
export interface ParsedAdventure {
  meta: AdventureMeta;
  scenes: Scene[];
  npcs: Npc[];
  facts: Fact[];
  locations: AdventureLocation[];
  checks: AdventureCheck[];
  /** Enemy statblocks from `type: enemy` blocks (§16 Stufe 3). */
  statblocks: Statblock[];
  /** Explicitly public starting relations from `type: knownRelations` blocks. */
  knownRelations: AdventurePublicRelation[];
  warnings: AdventureWarning[];
}

/** Raised when the file is not an adventure at all or is structurally broken. */
export class AdventureParseError extends Error {
  constructor(message: string, line?: number) {
    super(line === undefined ? message : `${message} (line ${line})`);
    this.name = "AdventureParseError";
  }
}

interface Section {
  level: number;
  title: string;
  /** 1-based line of the heading. */
  line: number;
  yaml: string | null;
  /** 1-based line of the first line inside the YAML fence. */
  yamlLine: number;
  prose: string;
}

const META_KEYS = new Set(["format", "version", "title", "system", "language", "start"]);
const SCENE_KEYS = new Set([
  "type",
  "id",
  "name",
  "location",
  "locationId",
  "objective",
  "mood",
  "present",
  "enemies",
  "secrets",
  "beats",
]);

const ENEMY_KEYS = new Set(["type", "id", "name", "ac", "hp", "initiativeBonus", "attacks", "description"]);
const ENEMY_ATTACK_KEYS = new Set(["id", "name", "toHit", "damage", "range"]);
const BEAT_KEYS = new Set([
  "id",
  "summary",
  "required",
  "trigger",
  "unlockFacts",
  "stallTurns",
  "stallNpcAction",
  "stallNpcId",
]);
const BEAT_TRIGGER_KEYS = new Set(["type", "factId", "phrases"]);
const NPC_KEYS = new Set([
  "type",
  "id",
  "name",
  "img",
  "foundryActorId",
  "ogas",
  "knowledge",
  "relationships",
  "secrets",
  "locationId",
  "present",
]);
const OGAS_KEYS = new Set(["occupation", "goal", "attitude", "stake"]);
const KNOWLEDGE_KEYS = new Set(["fact", "state", "source"]);
const RELATIONSHIP_KEYS = new Set(["to", "affinity", "kind", "label", "notes"]);
const LOCATION_KEYS = new Set([
  "type",
  "id",
  "name",
  "description",
  "parentId",
  "exits",
  "hiddenFacts",
  "searchDc",
]);
const EXIT_KEYS = new Set(["to", "label", "requiresFactId", "dc"]);
const HIDDEN_FACT_KEYS = new Set(["factId", "searchDc", "skill"]);
const FACTS_KEYS = new Set(["type", "items"]);
const FACT_KEYS = new Set(["id", "text", "truth", "secret"]);
const CHECK_KEYS = new Set(["type", "id", "kind", "skill", "ability", "dc", "reason"]);
const KNOWN_RELATIONS_KEYS = new Set(["type", "relations"]);
const KNOWN_RELATION_KEYS = new Set(["from", "to", "label", "attitude", "public"]);

/**
 * Parse the Markdown adventure format from plan §5 without building a full
 * Markdown AST.
 *
 * Structural problems (no frontmatter, broken YAML, unsupported version) throw.
 * Authoring problems (unknown fields, dangling references, unknown entity
 * types) are collected as warnings so one bad block does not discard the file.
 */
export function parseAdventure(markdown: string): ParsedAdventure {
  const parsedMatter = readFrontmatter(markdown);
  const warnings: AdventureWarning[] = [];

  warnUnknownKeys(parsedMatter.data, META_KEYS, "frontmatter", 1, warnings);

  const metaResult = AdventureMetaSchema.safeParse(parsedMatter.data);
  if (!metaResult.success) {
    throw new AdventureParseError(
      `Invalid adventure frontmatter: ${formatIssues(metaResult.error.issues)}`,
    );
  }
  const meta = metaResult.data;

  if (meta.version !== ADVENTURE_VERSION) {
    throw new AdventureParseError(
      `Unsupported adventure version ${meta.version}; this server understands version ${ADVENTURE_VERSION}.`,
    );
  }

  const content = parsedMatter.content;
  const frontmatterLines = countNewlines(markdown.slice(0, markdown.length - content.length));
  const sections = splitSections(content.split(/\r?\n/), frontmatterLines, warnings);

  const scenes: Scene[] = [];
  const npcs: Npc[] = [];
  const facts: Fact[] = [];
  const locations: AdventureLocation[] = [];
  const checks: AdventureCheck[] = [];
  const statblocks: Statblock[] = [];
  const knownRelations: AdventurePublicRelation[] = [];

  const sceneIds = new Set<string>();
  const npcIds = new Set<string>();
  const factIds = new Set<string>();
  const locationIds = new Set<string>();
  const checkIds = new Set<string>();
  const statblockIds = new Set<string>();

  const sceneLines = new Map<string, number>();
  const npcLines = new Map<string, number>();

  let currentScene: Scene | null = null;

  for (const section of sections) {
    if (section.level === 1) {
      currentScene = null;
      const data = readSectionYaml(section, warnings);
      if (data === null) {
        continue;
      }
      if (!isRecord(data) || data.type !== "scene") {
        warnings.push({
          line: section.line,
          message: "A level-1 section needs a YAML block with `type: scene`; section skipped.",
        });
        continue;
      }

      warnUnknownKeys(data, SCENE_KEYS, "scene", section.line, warnings);
      if (Array.isArray((data as Record<string, unknown>).beats)) {
        for (const [index, entry] of ((data as Record<string, unknown>).beats as unknown[]).entries()) {
          warnUnknownKeys(entry, BEAT_KEYS, `beats[${index}]`, section.line, warnings);
          if (isRecord(entry) && isRecord(entry.trigger)) {
            warnUnknownKeys(entry.trigger, BEAT_TRIGGER_KEYS, `beats[${index}].trigger`, section.line, warnings);
          }
        }
      }
      const result = AdventureSceneYamlSchema.safeParse(data);
      if (!result.success) {
        warnings.push({
          line: section.line,
          message: `Scene is invalid: ${formatIssues(result.error.issues)}`,
        });
        continue;
      }

      const yaml = result.data;
      if (sceneIds.has(yaml.id)) {
        warnings.push({ line: section.line, message: `Duplicate scene id "${yaml.id}" skipped.` });
        continue;
      }

      const scene: Scene = {
        id: yaml.id,
        name: yaml.name ?? section.title,
        location: yaml.location ?? "",
        locationId: yaml.locationId ?? null,
        objective: yaml.objective,
        mood: yaml.mood,
        description: section.prose,
        presentNpcIds: yaml.present,
        presentEnemyIds: yaml.enemies,
        secrets: yaml.secrets,
        beats: yaml.beats.map((beat) => ({
          id: beat.id,
          summary: beat.summary,
          required: beat.required,
          trigger: beat.trigger,
          unlockFactIds: beat.unlockFacts,
          stallTurns: beat.stallTurns ?? null,
          stallNpcAction: beat.stallNpcAction ?? "",
          stallNpcId: beat.stallNpcId ?? null,
        })),
        ended: false,
      };

      scenes.push(scene);
      sceneIds.add(scene.id);
      sceneLines.set(scene.id, section.line);
      currentScene = scene;
      continue;
    }

    if (section.level === 2) {
      const data = readSectionYaml(section, warnings);
      if (data === null) {
        continue;
      }
      if (!isRecord(data) || typeof data.type !== "string") {
        warnings.push({
          line: section.line,
          message: "A level-2 section needs a YAML block with a `type` field; section skipped.",
        });
        continue;
      }

      switch (data.type) {
        case "npc":
          parseNpcSection(data, section, currentScene, npcIds, npcLines, warnings, npcs);
          break;

        case "facts":
          parseFactsSection(data, section, factIds, warnings, facts);
          break;

        case "location":
          parseLocationSection(data, section, locationIds, warnings, locations);
          break;

        case "check":
          parseCheckSection(data, section, checkIds, warnings, checks);
          break;

        case "enemy":
          parseEnemySection(data, section, statblockIds, warnings, statblocks);
          break;

        case "knownRelations":
          warnUnknownKeys(data, KNOWN_RELATIONS_KEYS, "knownRelations", section.line, warnings);
          if (Array.isArray(data.relations)) {
            for (const [index, entry] of (data.relations as unknown[]).entries()) {
              warnUnknownKeys(entry, KNOWN_RELATION_KEYS, `relations[${index}]`, section.line, warnings);
            }
          }
          {
            const result = AdventureKnownRelationsYamlSchema.safeParse(data);
            if (!result.success) {
              warnings.push({
                line: section.line,
                message: `Public starting relations are invalid: ${formatIssues(result.error.issues)}`,
              });
              break;
            }
            for (const relation of result.data.relations) {
              if (relation.public !== true) {
                warnings.push({
                  line: section.line,
                  message: `Non-public starting relation "${relation.from} -> ${relation.to}" is ignored.`,
                });
                continue;
              }
              knownRelations.push(relation);
            }
          }
          break;

        default:
          warnings.push({
            line: section.line,
            message: `Unknown entity type "${data.type}" skipped.`,
          });
          break;
      }
      continue;
    }

    warnings.push({
      line: section.line,
      message: `Heading level ${section.level} is not part of the adventure format; ignored.`,
    });
  }

  validateReferences({
    meta,
    scenes,
    npcs,
    knownRelations,
    locations,
    statblockIds,
    sceneIds,
    npcIds,
    factIds,
    locationIds,
    sceneLines,
    npcLines,
    warnings,
  });

  return { meta, scenes, npcs, facts, locations, checks, statblocks, knownRelations, warnings };
}

/**
 * Resolve the `pc` relationship placeholder to the imported character's id.
 * The parser itself stays Foundry-independent.
 */
export function resolvePcReferences(adventure: ParsedAdventure, pcId: string): ParsedAdventure {
  if (!DomainIdSchema.safeParse(pcId).success) {
    throw new AdventureParseError(`Invalid PC id "${pcId}".`);
  }

  return {
    ...adventure,
    npcs: adventure.npcs.map((npc) => ({
      ...npc,
      relationships: npc.relationships.map((edge) =>
        edge.toId === "pc" ? { ...edge, toId: pcId } : edge,
      ),
    })),
  };
}

function readFrontmatter(markdown: string): ReturnType<typeof matter> {
  if (!/^---\r?\n/.test(markdown)) {
    throw new AdventureParseError(
      "Adventure markdown must start with YAML frontmatter delimited by ---.",
    );
  }

  let parsed: ReturnType<typeof matter>;
  try {
    parsed = matter(markdown);
  } catch (error) {
    throw new AdventureParseError(`Invalid YAML frontmatter: ${errorMessage(error)}`);
  }

  if (parsed.data.format !== ADVENTURE_FORMAT) {
    throw new AdventureParseError(
      `Not a virtual-dm adventure: frontmatter format must be "${ADVENTURE_FORMAT}".`,
    );
  }

  return parsed;
}

function splitSections(
  lines: string[],
  lineOffset: number,
  warnings: AdventureWarning[],
): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  let prose: string[] = [];
  let fence: { kind: "yaml" | "other"; lines: string[]; line: number } | null = null;

  const flushProse = (): void => {
    if (current !== null) {
      current.prose = prose.join("\n").trim();
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    const rawLine = lineOffset + index + 1;

    if (fence !== null) {
      if (/^```/.test(trimmed)) {
        if (fence.kind === "yaml" && current !== null && current.yaml === null) {
          current.yaml = fence.lines.join("\n");
          current.yamlLine = fence.line + 1;
        }
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }

    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading !== null) {
      flushProse();
      current = {
        level: heading[1]!.length,
        title: heading[2]!,
        line: rawLine,
        yaml: null,
        yamlLine: 0,
        prose: "",
      };
      sections.push(current);
      prose = [];
      continue;
    }

    if (/^```ya?ml\s*$/i.test(trimmed)) {
      if (current === null) {
        warnings.push({ line: rawLine, message: "YAML block without a heading ignored." });
        fence = { kind: "other", lines: [], line: rawLine };
      } else if (current.yaml !== null) {
        warnings.push({
          line: rawLine,
          message: "More than one YAML block in a section; only the first is used.",
        });
        fence = { kind: "other", lines: [], line: rawLine };
      } else {
        fence = { kind: "yaml", lines: [], line: rawLine };
      }
      continue;
    }

    if (/^```/.test(trimmed)) {
      // Other fenced code blocks are not part of the mini-format; keep their
      // contents out of the prose instead of interpreting headings inside them.
      fence = { kind: "other", lines: [], line: rawLine };
      continue;
    }

    if (current !== null) {
      prose.push(line);
    } else if (trimmed.length > 0) {
      warnings.push({ line: rawLine, message: "Text before the first heading ignored." });
    }
  }

  if (fence !== null) {
    throw new AdventureParseError("Unclosed code fence.", fence.line);
  }
  flushProse();

  return sections;
}

function readSectionYaml(section: Section, warnings: AdventureWarning[]): unknown | null {
  if (section.yaml === null) {
    warnings.push({
      line: section.line,
      message: "Section has no ```yaml block; section skipped.",
    });
    return null;
  }
  if (section.yaml.trim().length === 0) {
    warnings.push({ line: section.line, message: "Empty YAML block; section skipped." });
    return null;
  }

  return parseYaml(section.yaml, section.yamlLine);
}

function parseYaml(text: string, firstLine: number): unknown {
  let document: ReturnType<typeof parseDocument>;
  try {
    document = parseDocument(text, { prettyErrors: false });
  } catch (error) {
    throw new AdventureParseError(`Invalid YAML: ${errorMessage(error)}`, firstLine);
  }

  if (document.errors.length > 0) {
    const error = document.errors[0]!;
    const relativeLine = error.linePos?.[0]?.line;
    const line = relativeLine === undefined ? firstLine : firstLine + relativeLine - 1;
    throw new AdventureParseError(`Invalid YAML: ${error.message}`, line);
  }

  return document.toJS();
}

function parseNpcSection(
  data: Record<string, unknown>,
  section: Section,
  currentScene: Scene | null,
  npcIds: Set<string>,
  npcLines: Map<string, number>,
  warnings: AdventureWarning[],
  npcs: Npc[],
): void {
  warnUnknownKeys(data, NPC_KEYS, "NPC", section.line, warnings);
  if (isRecord(data.ogas)) {
    warnUnknownKeys(data.ogas, OGAS_KEYS, "ogas", section.line, warnings);
  }
  if (Array.isArray(data.knowledge)) {
    data.knowledge.forEach((entry, index) =>
      warnUnknownKeys(entry, KNOWLEDGE_KEYS, `knowledge[${index}]`, section.line, warnings),
    );
  }
  if (Array.isArray(data.relationships)) {
    data.relationships.forEach((entry, index) =>
      warnUnknownKeys(entry, RELATIONSHIP_KEYS, `relationships[${index}]`, section.line, warnings),
    );
  }

  const result = AdventureNpcYamlSchema.safeParse(data);
  if (!result.success) {
    warnings.push({
      line: section.line,
      message: `NPC is invalid: ${formatIssues(result.error.issues)}`,
    });
    return;
  }

  const yaml = result.data;
  if (npcIds.has(yaml.id)) {
    warnings.push({ line: section.line, message: `Duplicate NPC id "${yaml.id}" skipped.` });
    return;
  }

  for (const [key, value] of Object.entries(yaml.ogas)) {
    if (value.trim().length === 0) {
      warnings.push({
        line: section.line,
        message: `NPC "${yaml.id}" has an empty OGAS field "${key}".`,
      });
    }
  }

  const npc: Npc = {
    id: yaml.id,
    name: yaml.name ?? headingName(section.title, "NPC"),
    img: yaml.img ?? null,
    foundryActorId: yaml.foundryActorId ?? null,
    ogas: yaml.ogas,
    description: section.prose,
    secrets: yaml.secrets,
    locationId: yaml.locationId ?? currentScene?.id ?? null,
    present: yaml.present ?? currentScene?.presentNpcIds.includes(yaml.id) ?? false,
    knowledge: yaml.knowledge.map((entry) => ({
      npcId: yaml.id,
      factId: entry.fact,
      state: entry.state,
      ...(entry.source === undefined ? {} : { source: entry.source }),
    })),
    relationships: yaml.relationships.map((edge) => ({
      fromId: yaml.id,
      toId: edge.to,
      disposition: "indifferent",
      affinity: edge.affinity,
      kind: edge.kind,
      label: edge.label,
      notes: edge.notes ?? "",
      history: [],
    })),
  };

  npcs.push(npc);
  npcIds.add(npc.id);
  npcLines.set(npc.id, section.line);
}

function parseFactsSection(
  data: Record<string, unknown>,
  section: Section,
  factIds: Set<string>,
  warnings: AdventureWarning[],
  facts: Fact[],
): void {
  warnUnknownKeys(data, FACTS_KEYS, "facts", section.line, warnings);
  if (Array.isArray(data.items)) {
    data.items.forEach((entry, index) =>
      warnUnknownKeys(entry, FACT_KEYS, `facts[${index}]`, section.line, warnings),
    );
  }

  const result = AdventureFactsYamlSchema.safeParse(data);
  if (!result.success) {
    warnings.push({
      line: section.line,
      message: `Facts block is invalid: ${formatIssues(result.error.issues)}`,
    });
    return;
  }

  if (section.prose.length > 0) {
    warnings.push({
      line: section.line,
      message: "Prose in a facts section is ignored.",
    });
  }

  for (const fact of result.data.items) {
    if (factIds.has(fact.id)) {
      warnings.push({ line: section.line, message: `Duplicate fact id "${fact.id}" skipped.` });
      continue;
    }
    facts.push(fact);
    factIds.add(fact.id);
  }
}

function parseLocationSection(
  data: Record<string, unknown>,
  section: Section,
  locationIds: Set<string>,
  warnings: AdventureWarning[],
  locations: AdventureLocation[],
): void {
  warnUnknownKeys(data, LOCATION_KEYS, "location", section.line, warnings);
  if (Array.isArray(data.exits)) {
    data.exits.forEach((entry, index) =>
      warnUnknownKeys(entry, EXIT_KEYS, `exits[${index}]`, section.line, warnings),
    );
  }
  if (Array.isArray(data.hiddenFacts)) {
    data.hiddenFacts.forEach((entry, index) =>
      warnUnknownKeys(entry, HIDDEN_FACT_KEYS, `hiddenFacts[${index}]`, section.line, warnings),
    );
  }

  const result = AdventureLocationYamlSchema.safeParse(data);
  if (!result.success) {
    warnings.push({
      line: section.line,
      message: `Location is invalid: ${formatIssues(result.error.issues)}`,
    });
    return;
  }

  const yaml = result.data;
  if (locationIds.has(yaml.id)) {
    warnings.push({ line: section.line, message: `Duplicate location id "${yaml.id}" skipped.` });
    return;
  }

  const location = AdventureLocationSchema.parse({
    id: yaml.id,
    name: yaml.name ?? headingName(section.title, "Ort"),
    description: yaml.description ?? section.prose,
    parentId: yaml.parentId ?? null,
    exits: yaml.exits,
    hiddenFacts: yaml.hiddenFacts,
    ...(yaml.searchDc === undefined ? {} : { searchDc: yaml.searchDc }),
    discovered: [],
  });

  locations.push(location);
  locationIds.add(location.id);
}

function parseCheckSection(
  data: Record<string, unknown>,
  section: Section,
  checkIds: Set<string>,
  warnings: AdventureWarning[],
  checks: AdventureCheck[],
): void {
  warnUnknownKeys(data, CHECK_KEYS, "check", section.line, warnings);

  const result = AdventureCheckYamlSchema.safeParse(data);
  if (!result.success) {
    warnings.push({
      line: section.line,
      message: `Check is invalid: ${formatIssues(result.error.issues)}`,
    });
    return;
  }

  const { type: _type, ...rest } = result.data;
  if (checkIds.has(rest.id)) {
    warnings.push({ line: section.line, message: `Duplicate check id "${rest.id}" skipped.` });
    return;
  }

  if (rest.dc < 5 || rest.dc > 30) {
    warnings.push({
      line: section.line,
      message: `Check "${rest.id}" has DC ${rest.dc}; the server clamps it to 5–30.`,
    });
  }

  const check = AdventureCheckSchema.parse(rest);
  checks.push(check);
  checkIds.add(check.id);
}

function parseEnemySection(
  data: Record<string, unknown>,
  section: Section,
  statblockIds: Set<string>,
  warnings: AdventureWarning[],
  statblocks: Statblock[],
): void {
  warnUnknownKeys(data, ENEMY_KEYS, "enemy", section.line, warnings);
  if (Array.isArray(data.attacks)) {
    for (const [index, entry] of (data.attacks as unknown[]).entries()) {
      warnUnknownKeys(entry, ENEMY_ATTACK_KEYS, `attacks[${index}]`, section.line, warnings);
    }
  }
  const { type: _type, ...rest } = data;
  const result = AdventureEnemyYamlSchema.omit({ type: true }).safeParse(rest);
  if (!result.success) {
    warnings.push({
      line: section.line,
      message: `Enemy is invalid: ${formatIssues(result.error.issues)}`,
    });
    return;
  }
  if (statblockIds.has(result.data.id)) {
    warnings.push({
      line: section.line,
      message: `Duplicate enemy id "${result.data.id}" skipped.`,
    });
    return;
  }
  const attackIds = new Set<string>();
  for (const attack of result.data.attacks) {
    if (attackIds.has(attack.id)) {
      warnings.push({
        line: section.line,
        message: `Enemy "${result.data.id}" has duplicate attack id "${attack.id}".`,
      });
    }
    attackIds.add(attack.id);
  }
  statblocks.push({
    ...result.data,
    description: result.data.description || section.prose,
  });
  statblockIds.add(result.data.id);
}

interface ReferenceContext {
  meta: AdventureMeta;
  scenes: Scene[];
  npcs: Npc[];
  knownRelations: AdventurePublicRelation[];
  locations: AdventureLocation[];
  statblockIds: Set<string>;
  sceneIds: Set<string>;
  npcIds: Set<string>;
  factIds: Set<string>;
  locationIds: Set<string>;
  sceneLines: Map<string, number>;
  npcLines: Map<string, number>;
  warnings: AdventureWarning[];
}

function validateReferences(context: ReferenceContext): void {
  const {
    meta,
    scenes,
    npcs,
    knownRelations,
    locations,
    statblockIds,
    sceneIds,
    npcIds,
    factIds,
    locationIds,
    sceneLines,
    npcLines,
    warnings,
  } = context;

  if (meta.system !== "dnd5e") {
    warnings.push({
      line: 1,
      message: `Adventure system "${meta.system}" is not dnd5e; checks may not resolve.`,
    });
  }

  if (!sceneIds.has(meta.start)) {
    warnings.push({
      line: 1,
      message: `Frontmatter start scene "${meta.start}" does not exist.`,
    });
  }

  for (const scene of scenes) {
    const line = sceneLines.get(scene.id) ?? 1;
    for (const npcId of scene.presentNpcIds) {
      if (!npcIds.has(npcId)) {
        warnings.push({
          line,
          message: `Scene "${scene.id}" lists unknown NPC "${npcId}" as present.`,
        });
      }
    }
    for (const enemyId of scene.presentEnemyIds ?? []) {
      if (!statblockIds.has(enemyId)) {
        warnings.push({
          line,
          message: `Scene "${scene.id}" references unknown enemy "${enemyId}".`,
        });
      }
    }
    const seenBeatIds = new Set<string>();
    for (const beat of scene.beats ?? []) {
      if (seenBeatIds.has(beat.id)) {
        warnings.push({ line, message: `Scene "${scene.id}" has duplicate beat id "${beat.id}".` });
      }
      seenBeatIds.add(beat.id);
      if (beat.trigger.type === "fact_known" && !factIds.has(beat.trigger.factId)) {
        warnings.push({
          line,
          message: `Scene "${scene.id}" beat "${beat.id}" references unknown fact "${beat.trigger.factId}".`,
        });
      }
      for (const factId of beat.unlockFactIds ?? []) {
        if (!factIds.has(factId)) {
          warnings.push({
            line,
            message: `Scene "${scene.id}" beat "${beat.id}" unlocks unknown fact "${factId}".`,
          });
        }
      }
      if (beat.stallNpcId && !npcIds.has(beat.stallNpcId)) {
        warnings.push({
          line,
          message: `Scene "${scene.id}" beat "${beat.id}" references unknown stall NPC "${beat.stallNpcId}".`,
        });
      }
    }
  }

  for (const npc of npcs) {
    const line = npcLines.get(npc.id) ?? 1;
    for (const entry of npc.knowledge) {
      if (!factIds.has(entry.factId)) {
        warnings.push({
          line,
          message: `NPC "${npc.id}" references unknown fact "${entry.factId}".`,
        });
      }
    }
    for (const edge of npc.relationships) {
      if (edge.toId !== "pc" && !npcIds.has(edge.toId)) {
        warnings.push({
          line,
          message: `NPC "${npc.id}" has a relationship to unknown id "${edge.toId}".`,
        });
      }
    }
  }

  for (const relation of knownRelations) {
    if (!npcIds.has(relation.from)) {
      warnings.push({
        line: 1,
        message: `Public starting relation references unknown source NPC "${relation.from}".`,
      });
    }
    if (relation.to !== "pc" && !npcIds.has(relation.to)) {
      warnings.push({
        line: 1,
        message: `Public starting relation references unknown target NPC "${relation.to}".`,
      });
    }
  }

  for (const scene of scenes) {
    const line = sceneLines.get(scene.id) ?? 1;
    if (scene.locationId != null && !locationIds.has(scene.locationId)) {
      warnings.push({
        line,
        message: `Scene "${scene.id}" references unknown location "${scene.locationId}".`,
      });
    }
  }

  for (const location of locations) {
    if (
      location.parentId !== null &&
      !locationIds.has(location.parentId) &&
      !sceneIds.has(location.parentId)
    ) {
      warnings.push({
        line: 1,
        message: `Location "${location.id}" references unknown parent "${location.parentId}".`,
      });
    }
    for (const exit of location.exits) {
      if (!locationIds.has(exit.to)) {
        warnings.push({
          line: 1,
          message: `Location "${location.id}" has an exit to unknown location "${exit.to}".`,
        });
      }
      if (exit.requiresFactId !== undefined && !factIds.has(exit.requiresFactId)) {
        warnings.push({
          line: 1,
          message: `Location "${location.id}" exit requires unknown fact "${exit.requiresFactId}".`,
        });
      }
    }
    for (const hidden of location.hiddenFacts) {
      if (!factIds.has(hidden.factId)) {
        warnings.push({
          line: 1,
          message: `Location "${location.id}" hides unknown fact "${hidden.factId}".`,
        });
      }
    }
  }
}

function warnUnknownKeys(
  value: unknown,
  allowed: ReadonlySet<string>,
  label: string,
  line: number,
  warnings: AdventureWarning[],
): void {
  if (!isRecord(value)) {
    return;
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      warnings.push({ line, message: `Unknown field "${key}" in ${label}.` });
    }
  }
}

function headingName(title: string, prefix: string): string {
  const pattern = new RegExp(`^\\s*${escapeRegExp(prefix)}\\s*[:\\-–]\\s*`, "i");
  const stripped = title.replace(pattern, "").trim();
  return stripped.length > 0 ? stripped : title;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countNewlines(value: string): number {
  let count = 0;
  for (const character of value) {
    if (character === "\n") {
      count += 1;
    }
  }
  return count;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface IssueLike {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

function formatIssues(issues: ReadonlyArray<IssueLike>): string {
  return issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}
