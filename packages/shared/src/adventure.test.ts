import { describe, expect, it } from "vitest";

import {
  AdventureCheckYamlSchema,
  AdventureMetaSchema,
  AdventureNpcYamlSchema,
  AdventureSceneYamlSchema,
} from "./adventure";

describe("AdventureMetaSchema", () => {
  it("parses the documented frontmatter", () => {
    const meta = AdventureMetaSchema.parse({
      format: "virtual-dm-adventure",
      version: 1,
      title: "Der Flüsterwald",
      start: "taverne",
    });

    expect(meta.system).toBe("dnd5e");
    expect(meta.language).toBe("de");
  });

  it("rejects foreign frontmatter", () => {
    expect(
      AdventureMetaSchema.safeParse({
        format: "other",
        version: 1,
        title: "x",
        start: "taverne",
      }).success,
    ).toBe(false);
  });
});

describe("adventure YAML blocks", () => {
  it("maps scene defaults", () => {
    const scene = AdventureSceneYamlSchema.parse({ type: "scene", id: "taverne" });

    expect(scene.present).toEqual([]);
    expect(scene.objective).toBe("");
  });

  it("maps NPC knowledge and relationship defaults", () => {
    const npc = AdventureNpcYamlSchema.parse({
      type: "npc",
      id: "brok",
      ogas: { occupation: "Söldner" },
      knowledge: [{ fact: "karawane-ziel" }],
      relationships: [{ to: "pc" }],
    });

    expect(npc.knowledge[0]?.state).toBe("knows");
    expect(npc.relationships[0]?.affinity).toBe(0);
    expect(npc.relationships[0]?.kind).toBe("other");
  });

  it("requires the matching key for a check", () => {
    expect(
      AdventureCheckYamlSchema.safeParse({
        type: "check",
        id: "brok-einschuechtern",
        kind: "skill",
        skill: "itm",
        dc: 14,
      }).success,
    ).toBe(true);

    expect(
      AdventureCheckYamlSchema.safeParse({
        type: "check",
        id: "brok-einschuechtern",
        kind: "skill",
        ability: "cha",
        dc: 14,
      }).success,
    ).toBe(false);
  });
});
