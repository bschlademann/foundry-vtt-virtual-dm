import { describe, expect, it } from "vitest";

import {
  CampaignSchema,
  DomainIdSchema,
  FactSchema,
  NpcProfileSchema,
  NpcSchema,
  QuestSchema,
  RelationshipSchema,
  SceneSchema,
} from "./domain";

const createdAt = "2026-12-10T18:00:00Z";

describe("DomainIdSchema", () => {
  it("accepts ids that are safe as file names", () => {
    expect(DomainIdSchema.safeParse("brok").success).toBe(true);
    expect(DomainIdSchema.safeParse("pc-aelin").success).toBe(true);
    expect(DomainIdSchema.safeParse("karawane_ziel.2").success).toBe(true);
  });

  it("rejects path separators and dotfiles", () => {
    expect(DomainIdSchema.safeParse("../evil").success).toBe(false);
    expect(DomainIdSchema.safeParse("npcs/brok").success).toBe(false);
    expect(DomainIdSchema.safeParse(".hidden").success).toBe(false);
    expect(DomainIdSchema.safeParse("").success).toBe(false);
  });
});

describe("CampaignSchema", () => {
  it("fills the documented defaults", () => {
    const campaign = CampaignSchema.parse({
      id: "fluesterwald",
      name: "Der Flüsterwald",
      createdAt,
    });

    expect(campaign.schemaVersion).toBe(1);
    expect(campaign.system).toBe("dnd5e");
    expect(campaign.systemVersion).toBe("5.x");
    expect(campaign.foundryVersion).toBe("14.371");
    expect(campaign.currentSceneId).toBeNull();
  });
});

describe("RelationshipSchema", () => {
  it("defaults affinity, kind and history", () => {
    const relationship = RelationshipSchema.parse({ fromId: "brok", toId: "pc" });

    expect(relationship.affinity).toBe(0);
    expect(relationship.kind).toBe("other");
    expect(relationship.label).toBe("");
    expect(relationship.history).toEqual([]);
  });

  it("keeps affinity inside -10..10", () => {
    expect(
      RelationshipSchema.safeParse({ fromId: "brok", toId: "pc", affinity: -10 }).success,
    ).toBe(true);
    expect(RelationshipSchema.safeParse({ fromId: "brok", toId: "pc", affinity: 10 }).success).toBe(
      true,
    );
    expect(RelationshipSchema.safeParse({ fromId: "brok", toId: "pc", affinity: 11 }).success).toBe(
      false,
    );
  });
});

describe("NpcSchema", () => {
  it("parses a minimal NPC with empty OGAS fields", () => {
    const npc = NpcSchema.parse({ id: "brok", name: "Brok", ogas: {} });

    expect(npc.present).toBe(false);
    expect(npc.locationId).toBeNull();
    expect(npc.knowledge).toEqual([]);
    expect(npc.relationships).toEqual([]);
  });

  it("rejects knowledge that belongs to another NPC", () => {
    const result = NpcSchema.safeParse({
      id: "brok",
      name: "Brok",
      ogas: {},
      knowledge: [{ npcId: "mara", factId: "karawane-ziel", state: "knows" }],
    });

    expect(result.success).toBe(false);
  });

  it("rejects outgoing relationships from another NPC", () => {
    const result = NpcSchema.safeParse({
      id: "brok",
      name: "Brok",
      ogas: {},
      relationships: [{ fromId: "mara", toId: "pc" }],
    });

    expect(result.success).toBe(false);
  });
});

describe("FactSchema and SceneSchema", () => {
  it("defaults a fact to true and not secret", () => {
    const fact = FactSchema.parse({
      id: "karawane-ziel",
      text: "Die Karawane wollte nach Thornwald.",
    });

    expect(fact.truth).toBe(true);
    expect(fact.secret).toBe(false);
  });

  it("defaults scene collections and flags", () => {
    const scene = SceneSchema.parse({ id: "taverne", name: "Taverne" });

    expect(scene.presentNpcIds).toEqual([]);
    expect(scene.secrets).toEqual([]);
    expect(scene.ended).toBe(false);
  });
});

describe("NpcProfileSchema and QuestSchema", () => {
  it("defaults a public NPC profile", () => {
    const profile = NpcProfileSchema.parse({ npcId: "brok" });

    expect(profile).toMatchObject({
      npcId: "brok",
      appearance: "",
      aliases: [],
      firstSeen: null,
      lastSeen: null,
      knowledge: [],
      questIds: [],
    });
  });

  it("defaults a quest to open without links", () => {
    const quest = QuestSchema.parse({ id: "q-karawane", title: "Wohin fuhr die Karawane?" });

    expect(quest.status).toBe("open");
    expect(quest.summary).toBe("");
    expect(quest.npcIds).toEqual([]);
    expect(quest.sceneId).toBeNull();
  });

  it("rejects invalid quest status and unsafe ids", () => {
    expect(
      QuestSchema.safeParse({ id: "q", title: "Test", status: "paused" }).success,
    ).toBe(false);
    expect(
      NpcProfileSchema.safeParse({ npcId: "../brok", appearance: "Zwerg" }).success,
    ).toBe(false);
  });
});
