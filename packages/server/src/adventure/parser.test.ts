import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { AdventureParseError, parseAdventure, resolvePcReferences } from "./parser";

async function tavernFixture(): Promise<string> {
  return readFile(new URL("./fixtures/taverne.md", import.meta.url), "utf8");
}

function adventure(body: string, start = "taverne"): string {
  return [
    "---",
    "format: virtual-dm-adventure",
    "version: 1",
    'title: "Testabenteuer"',
    "system: dnd5e",
    "language: de",
    `start: ${start}`,
    "---",
    "",
    body,
  ].join("\n");
}

function tavernSceneYaml(extra: string[] = []): string[] {
  return ["# Taverne", "", "```yaml", "type: scene", "id: taverne", ...extra, "```"];
}

describe("parseAdventure", () => {
  it("parses the tavern fixture without warnings", async () => {
    const adventure = parseAdventure(await tavernFixture());

    expect(adventure.warnings).toEqual([]);
    expect(adventure.meta).toMatchObject({
      title: "Der Flüsterwald",
      system: "dnd5e",
      language: "de",
      start: "taverne",
    });

    expect(adventure.scenes).toHaveLength(1);
    const scene = adventure.scenes[0]!;
    expect(scene).toMatchObject({
      id: "taverne",
      name: "Taverne „Zum Grünen Drachen“",
      presentNpcIds: ["brok", "mara", "vael"],
      ended: false,
    });
    expect(scene.description).toContain("Der Regen prasselt");
    expect(scene.secrets[0]).toContain("Vael");

    expect(adventure.npcs.map((npc) => npc.id)).toEqual(["brok", "mara", "vael"]);
    const brok = adventure.npcs.find((npc) => npc.id === "brok")!;
    expect(brok.ogas.occupation).toContain("Söldner");
    expect(brok.description).toContain("Brok sitzt");
    expect(brok).toMatchObject({ locationId: "taverne", present: true });
    expect(brok.knowledge).toEqual([
      {
        npcId: "brok",
        factId: "karawane-ziel",
        state: "knows",
        source: "selbst gesehen",
      },
    ]);
    expect(brok.relationships[0]).toMatchObject({
      fromId: "brok",
      toId: "pc",
      affinity: -2,
      kind: "rivalry",
    });

    expect(adventure.facts).toHaveLength(2);
    expect(adventure.facts[0]).toMatchObject({
      id: "karawane-ziel",
      truth: true,
      secret: true,
    });
  });

  it("resolves the pc placeholder without mutating the parsed adventure", async () => {
    const adventure = parseAdventure(await tavernFixture());
    const resolved = resolvePcReferences(adventure, "pc-aelin");

    expect(resolved.npcs[0]?.relationships[0]?.toId).toBe("pc-aelin");
    expect(adventure.npcs[0]?.relationships[0]?.toId).toBe("pc");
    expect(() => resolvePcReferences(adventure, "../bad")).toThrow(AdventureParseError);
  });

  it("parses location and check entities", () => {
    const body = [
      ...tavernSceneYaml(),
      "",
      "## Ort: Hinterzimmer",
      "",
      "```yaml",
      "type: location",
      "id: hinterzimmer",
      "parentId: taverne",
      "```",
      "",
      "Ein stickiger Raum mit einer verschlossenen Tür.",
      "",
      "## Check: Brok einschüchtern",
      "",
      "```yaml",
      "type: check",
      "id: brok-einschuechtern",
      "kind: skill",
      "skill: itm",
      "dc: 14",
      'reason: "Brok einschüchtern"',
      "```",
    ].join("\n");

    const parsed = parseAdventure(adventure(body));

    expect(parsed.warnings).toEqual([]);
    expect(parsed.locations).toEqual([
      {
        id: "hinterzimmer",
        name: "Hinterzimmer",
        description: "Ein stickiger Raum mit einer verschlossenen Tür.",
        parentId: "taverne",
        exits: [],
        hiddenFacts: [],
        discovered: [],
      },
    ]);
    expect(parsed.checks[0]).toMatchObject({
      id: "brok-einschuechtern",
      kind: "skill",
      skill: "itm",
      dc: 14,
    });
  });

  it("parses exploration exits, hidden facts and scene location references", () => {
    const body = [
      "# Waldweg",
      "",
      "```yaml",
      "type: scene",
      "id: waldweg-szene",
      "locationId: waldweg",
      "present: []",
      "```",
      "",
      "## Ort: Waldweg",
      "",
      "```yaml",
      "type: location",
      "id: waldweg",
      "searchDc: 11",
      "exits:",
      '  - { to: thornwald, label: "zum Dorf", dc: 12 }',
      '  - { to: huette, requiresFactId: "f-schluessel" }',
      "hiddenFacts:",
      '  - { factId: "f-brief", searchDc: 15, skill: per }',
      "```",
      "",
      "Ein verschneiter Pfad.",
      "",
      "## Ort: Thornwald",
      "",
      "```yaml",
      "type: location",
      "id: thornwald",
      "```",
      "",
      "## Ort: Hütte",
      "",
      "```yaml",
      "type: location",
      "id: huette",
      "```",
      "",
      "## Fakten",
      "",
      "```yaml",
      "type: facts",
      "items:",
      '  - { id: "f-brief", text: "Ein Brief liegt unter dem Baum.", truth: true, secret: true }',
      '  - { id: "f-schluessel", text: "Der Schlüssel wurde gefunden." }',
      "```",
    ].join("\n");

    const parsed = parseAdventure(adventure(body, "waldweg-szene"));

    expect(parsed.warnings).toEqual([]);
    expect(parsed.scenes[0]?.locationId).toBe("waldweg");
    expect(parsed.locations[0]).toMatchObject({
      id: "waldweg",
      searchDc: 11,
      exits: [
        { to: "thornwald", label: "zum Dorf", dc: 12 },
        { to: "huette", requiresFactId: "f-schluessel" },
      ],
      hiddenFacts: [{ factId: "f-brief", searchDc: 15, skill: "per" }],
      discovered: [],
    });
  });

  it("warns on invalid exploration references", () => {
    const body = [
      ...tavernSceneYaml(),
      "",
      "## Ort: Waldweg",
      "",
      "```yaml",
      "type: location",
      "id: waldweg",
      "parentId: unbekannt",
      "exits:",
      "  - { to: nirgendwo }",
      '  - { to: waldweg, requiresFactId: "f-fehlt" }',
      "hiddenFacts:",
      '  - { factId: "f-fehlt", searchDc: 15 }',
      "```",
    ].join("\n");

    const parsed = parseAdventure(adventure(body));

    expect(parsed.warnings.map((warning) => warning.message)).toEqual(
      expect.arrayContaining([
        'Location "waldweg" references unknown parent "unbekannt".',
        'Location "waldweg" has an exit to unknown location "nirgendwo".',
        'Location "waldweg" exit requires unknown fact "f-fehlt".',
        'Location "waldweg" hides unknown fact "f-fehlt".',
      ]),
    );
  });

  it("parses explicitly public starting relations", () => {
    const body = [
      ...tavernSceneYaml(),
      "",
      "## NPC: Brok",
      "",
      "```yaml",
      "type: npc",
      "id: brok",
      'ogas: { occupation: "Söldner", goal: "Lohn", attitude: "kühl", stake: "Karawane" }',
      "```",
      "",
      "## NPC: Vael",
      "",
      "```yaml",
      "type: npc",
      "id: vael",
      'ogas: { occupation: "Wirt", goal: "Ruhe", attitude: "freundlich", stake: "Taverne" }',
      "```",
      "",
      "## Bekannte Startbeziehungen",
      "",
      "```yaml",
      "type: knownRelations",
      "relations:",
      '  - { from: brok, to: pc, label: "misstraut dem Fremden", attitude: suspicious }',
      '  - { from: brok, to: vael, label: "arbeitet mit ihm", attitude: friendly }',
      "```",
    ].join("\n");

    const parsed = parseAdventure(adventure(body));

    expect(parsed.warnings).toEqual([]);
    expect(parsed.knownRelations).toEqual([
      { from: "brok", to: "pc", label: "misstraut dem Fremden", attitude: "suspicious", public: true },
      { from: "brok", to: "vael", label: "arbeitet mit ihm", attitude: "friendly", public: true },
    ]);
  });

  it("warns on public starting relations with unknown or non-public fields", () => {
    const body = [
      ...tavernSceneYaml(),
      "",
      "## NPC: Brok",
      "",
      "```yaml",
      "type: npc",
      "id: brok",
      'ogas: { occupation: "Söldner", goal: "Lohn", attitude: "kühl", stake: "Karawane" }',
      "```",
      "",
      "```yaml",
      "type: knownRelations",
      "relations:",
      '  - { from: brok, to: ghost, label: "geheim", public: false }',
      "```",
    ].join("\n");

    const parsed = parseAdventure(adventure(body));

    expect(parsed.knownRelations).toEqual([]);
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it("keeps parsing and reports unknown fields, types and dangling references", () => {
    const body = [
      ...tavernSceneYaml(["present: [brok, ghost]", "mystery: true"]),
      "",
      "Der Regen fällt.",
      "",
      "## NPC: Brok",
      "",
      "```yaml",
      "type: npc",
      "id: brok",
      "ogas:",
      '  occupation: "Söldner"',
      '  goal: "Geld"',
      '  attitude: "Mürrisch"',
      '  stake: "Ruf"',
      "knowledge:",
      "  - fact: missing-fact",
      "relationships:",
      "  - to: stranger",
      "favorite: ale",
      "```",
      "",
      "## Monster: Etwas",
      "",
      "```yaml",
      "type: monster",
      "id: etwas",
      "```",
      "",
      "## Fakten",
      "",
      "```yaml",
      "type: facts",
      "items:",
      "  - id: known-fact",
      "    text: Wahr",
      "```",
    ].join("\n");

    const parsed = parseAdventure(adventure(body));
    const messages = parsed.warnings.map((warning) => warning.message);

    expect(parsed.scenes).toHaveLength(1);
    expect(parsed.npcs).toHaveLength(1);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Unknown field "mystery" in scene'),
        expect.stringContaining('Unknown field "favorite" in NPC'),
        expect.stringContaining('unknown NPC "ghost"'),
        expect.stringContaining('unknown fact "missing-fact"'),
        expect.stringContaining('unknown id "stranger"'),
        expect.stringContaining('Unknown entity type "monster"'),
      ]),
    );
    expect(parsed.warnings.every((warning) => warning.line > 0)).toBe(true);
  });

  it("rejects files without adventure frontmatter", () => {
    expect(() => parseAdventure("# Nur Markdown")).toThrow(/frontmatter/);

    expect(() =>
      parseAdventure(
        [
          "---",
          "format: other",
          "version: 1",
          'title: "X"',
          "start: taverne",
          "---",
          "",
          "# X",
        ].join("\n"),
      ),
    ).toThrow(/Not a virtual-dm adventure/);
  });

  it("rejects an unsupported adventure version", () => {
    expect(() =>
      parseAdventure(
        [
          "---",
          "format: virtual-dm-adventure",
          "version: 2",
          'title: "X"',
          "start: taverne",
          "---",
          "",
          "# X",
        ].join("\n"),
      ),
    ).toThrow(/Unsupported adventure version/);
  });

  it("rejects broken YAML with a line number", () => {
    const body = [...tavernSceneYaml(["present: [brok"])].join("\n");

    expect(() => parseAdventure(adventure(body))).toThrow(/Invalid YAML/);
  });

  it("parses enemy statblocks and scene enemy references", () => {
    const body = [
      ...tavernSceneYaml(["enemies: [bandit]"]),
      "",
      "## Gegner: Waldräuber",
      "",
      "```yaml",
      "type: enemy",
      "id: bandit",
      "name: Waldräuber",
      "ac: 12",
      "hp: 11",
      "initiativeBonus: 0",
      "attacks:",
      '  - { id: klinge, name: Klinge, toHit: 3, damage: "1d6+1" }',
      "```",
      "",
      "Ein bewaffneter Räuber.",
    ].join("\n");

    const parsed = parseAdventure(adventure(body));

    expect(parsed.warnings).toEqual([]);
    expect(parsed.scenes[0]?.presentEnemyIds).toEqual(["bandit"]);
    expect(parsed.statblocks).toEqual([
      {
        id: "bandit",
        name: "Waldräuber",
        ac: 12,
        hp: 11,
        initiativeBonus: 0,
        attacks: [{ id: "klinge", name: "Klinge", toHit: 3, damage: "1d6+1", range: 5 }],
        description: "Ein bewaffneter Räuber.",
      },
    ]);
  });

  it("warns about unknown enemy references in a scene", () => {
    const parsed = parseAdventure(adventure([...tavernSceneYaml(["enemies: [geist]"])].join("\n")));

    expect(parsed.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('unknown enemy "geist"'),
        }),
      ]),
    );
  });

  it("warns when the start scene does not exist", () => {
    const parsed = parseAdventure(adventure([...tavernSceneYaml()].join("\n"), "somewhere-else"));

    expect(parsed.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          line: 1,
          message: expect.stringContaining('start scene "somewhere-else" does not exist'),
        }),
      ]),
    );
  });
});
