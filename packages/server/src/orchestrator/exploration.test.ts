import type { AdventureLocation, Fact } from "@virtual-dm/shared";
import { describe, expect, it } from "vitest";

import {
  applyExplorationSuccess,
  availableExits,
  availableHiddenFacts,
  clockAdjustedDc,
  clockProgress,
  detectExplorationIntent,
} from "./exploration";

const waldweg: AdventureLocation = {
  id: "waldweg",
  name: "Waldweg",
  description: "Ein schneebedeckter Pfad zwischen Kiefern.",
  parentId: null,
  exits: [
    { to: "thornwald", label: "zum Dorf Thornwald", dc: 12 },
    { to: "huette", label: "zur alten Hütte", requiresFactId: "f-schluessel" },
  ],
  hiddenFacts: [{ factId: "f-brief", searchDc: 15, skill: "per" }],
  searchDc: 11,
  discovered: [],
};

const thornwald: AdventureLocation = {
  id: "thornwald",
  name: "Thornwald",
  description: "Ein kleines Dorf im Schnee.",
  parentId: null,
  exits: [],
  hiddenFacts: [],
  discovered: [],
};

const huette: AdventureLocation = {
  id: "huette",
  name: "Alte Hütte",
  description: "Verlassen.",
  parentId: null,
  exits: [],
  hiddenFacts: [],
  discovered: [],
};

const locations = [waldweg, thornwald, huette];

const fact: Fact = {
  id: "f-brief",
  text: "Unter dem umgestürzten Baum liegt ein verschlüsselter Brief.",
  truth: true,
  secret: true,
};

const freshLocations = (): AdventureLocation[] =>
  locations.map((location) => ({ ...location, exits: [...location.exits], hiddenFacts: [...location.hiddenFacts], discovered: [...location.discovered] }));

describe("Exploration Light", () => {
  it("exposes only exits whose required fact is established", () => {
    const locked = availableExits(waldweg, new Set());
    expect(locked.map((exit) => exit.to)).toEqual(["thornwald"]);
    const unlocked = availableExits(waldweg, new Set(["f-schluessel"]));
    expect(unlocked.map((exit) => exit.to)).toEqual(["thornwald", "huette"]);
  });

  it("hides discovered and gated hidden facts", () => {
    expect(availableHiddenFacts(waldweg).map((entry) => entry.factId)).toEqual(["f-brief"]);
    expect(availableHiddenFacts(waldweg, new Set(["f-brief"]))).toEqual([]);
    waldweg.discovered = ["f-brief"];
    expect(availableHiddenFacts(waldweg)).toEqual([]);
    waldweg.discovered = [];
  });

  it("resolves a movement to the authored exit DC without leaking hidden facts", () => {
    const intent = detectExplorationIntent(
      "Ich gehe zum Dorf Thornwald.",
      freshLocations(),
      "waldweg",
      new Set(),
    );
    expect(intent).toMatchObject({
      type: "move",
      locationId: "waldweg",
      targetLocationId: "thornwald",
      skill: "per",
      dc: 12,
    });
    expect(intent?.reason).not.toContain(fact.text);
  });

  it("ignores locked exits until the required fact is public", () => {
    const intent = detectExplorationIntent(
      "Ich gehe zur alten Hütte.",
      freshLocations(),
      "waldweg",
      new Set(),
    );
    expect(intent).toBeNull();
    const unlocked = detectExplorationIntent(
      "Ich gehe zur alten Hütte.",
      freshLocations(),
      "waldweg",
      new Set(["f-schluessel"]),
    );
    expect(unlocked?.targetLocationId).toBe("huette");
  });

  it("resolves a search to SG 15 Wahrnehmung with a spoiler-safe reason", () => {
    const intent = detectExplorationIntent(
      "Ich durchsuche den Waldweg nach Hinweisen.",
      freshLocations(),
      "waldweg",
      new Set(),
    );
    expect(intent).toMatchObject({
      type: "search",
      locationId: "waldweg",
      factId: "f-brief",
      skill: "per",
      dc: 15,
    });
    expect(intent?.reason).not.toContain("Brief");
    expect(intent?.reason).not.toContain("verschlüsselt");
  });

  it("lowers the search DC with failed attempts (investigation clock)", () => {
    expect(clockProgress(0)).toBe(0);
    expect(clockProgress(2)).toBe(2);
    expect(clockProgress(9)).toBe(3);
    expect(clockAdjustedDc(15, 0)).toBe(15);
    expect(clockAdjustedDc(15, 1)).toBe(13);
    expect(clockAdjustedDc(15, 3)).toBe(9);
    expect(clockAdjustedDc(6, 5)).toBe(5);

    const intent = detectExplorationIntent(
      "Ich durchsuche den Waldweg.",
      freshLocations(),
      "waldweg",
      new Set(),
      new Set(),
      [],
      2,
    );
    expect(intent?.dc).toBe(11);
  });

  it("does not offer a search for a gated hidden fact or a social conversation", () => {
    expect(
      detectExplorationIntent(
        "Ich durchsuche den Waldweg.",
        freshLocations(),
        "waldweg",
        new Set(),
        new Set(["f-brief"]),
      ),
    ).toBeNull();
    expect(
      detectExplorationIntent(
        "Ich suche das Gespräch mit Brok.",
        freshLocations(),
        "waldweg",
        new Set(),
        new Set(),
        ["Brok"],
      ),
    ).toBeNull();
  });

  it("applies a successful search once and a successful move only to an available exit", () => {
    const state = freshLocations();
    const search = detectExplorationIntent("Ich untersuche den Waldweg.", state, "waldweg", new Set())!;
    const discovery = applyExplorationSuccess(search, state, [fact]);
    expect(discovery.discoveredFactIds).toEqual(["f-brief"]);
    expect(discovery.revealedFacts).toEqual([fact]);
    expect(state[0]?.discovered).toEqual(["f-brief"]);
    expect(applyExplorationSuccess(search, state, [fact]).discoveredFactIds).toEqual([]);

    const move = detectExplorationIntent("Ich gehe zum Dorf Thornwald.", state, "waldweg", new Set())!;
    expect(applyExplorationSuccess(move, state, [fact]).movedTo).toBe("thornwald");
    const lockedMove: typeof move = { ...move, targetLocationId: "huette" };
    expect(applyExplorationSuccess(lockedMove, state, [fact]).movedTo).toBeNull();
  });
});
