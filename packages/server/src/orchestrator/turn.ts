import {
  ABILITY_LABELS_DE,
  SKILL_LABELS_DE,
  clampDc,
  type AbilityKey,
  type ChatDelivery,
  type Npc,
  type PcSheet,
  type Scene,
  type SkillKey,
  type Turn,
} from "@virtual-dm/shared";

import type { RollOutcome } from "../bridge";

export const DM_ALIAS = "Spielleiter";

export interface AcceptedDialogue {
  npc: Npc;
  text: string;
}

export interface AcceptedCheck {
  kind: "skill" | "ability";
  skill: SkillKey | null;
  ability: AbilityKey | null;
  dc: number;
  reason: string;
  label: string;
}

/** A model turn after server-side validation; never trusted as-is. */
export interface AcceptedTurn {
  narration: string;
  dialogue: AcceptedDialogue[];
  check: AcceptedCheck | null;
  warnings: string[];
}

/**
 * Filter the model's proposal against the scene and the dice rules.
 *
 * Unknown NPCs are dropped instead of failing the whole turn, the DC is clamped
 * to 5–30, and the check is forced onto the imported PC. State changes are not
 * applied in M5; that is M7's job.
 */
export function acceptTurn(turn: Turn, scene: Scene, npcs: Npc[]): AcceptedTurn {
  const warnings: string[] = [];
  const byId = new Map(npcs.map((npc) => [npc.id, npc]));
  const present = new Set(scene.presentNpcIds);
  const dialogue: AcceptedDialogue[] = [];

  for (const line of turn.dialogue) {
    const npc = byId.get(line.npcId);
    if (npc === undefined || !present.has(line.npcId)) {
      warnings.push(`Dropped dialogue from NPC "${line.npcId}" who is not present in the scene.`);
      continue;
    }
    const text = line.text.trim();
    if (text.length === 0) {
      continue;
    }
    dialogue.push({ npc, text });
  }

  let check: AcceptedCheck | null = null;
  if (turn.check != null) {
    const kind = turn.check.type;
    const skill: SkillKey | null = kind === "skill" ? (turn.check.skill ?? null) : null;
    const ability: AbilityKey | null = kind === "ability" ? (turn.check.ability ?? null) : null;

    if ((kind === "skill" && skill === null) || (kind === "ability" && ability === null)) {
      warnings.push(
        `Dropped ${kind} check without a valid ${kind === "skill" ? "skill" : "ability"}.`,
      );
    } else {
      const dc = clampDc(turn.check.dc);
      if (dc !== turn.check.dc) {
        warnings.push(`Clamped check DC ${turn.check.dc} to ${dc}.`);
      }
      const label =
        skill !== null ? SKILL_LABELS_DE[skill] : ABILITY_LABELS_DE[ability as AbilityKey];
      const reason = turn.check.reason.trim();
      check = {
        kind,
        skill,
        ability,
        dc,
        label,
        reason: reason.length > 0 ? reason : `${label} gegen SG ${dc}`,
      };
    }
  }

  return { narration: turn.narration.trim(), dialogue, check, warnings };
}

/** Narration first, then NPC dialogue, with an explicit speaker for each line. */
export function buildTurnDeliveries(turn: AcceptedTurn): ChatDelivery[] {
  const deliveries: ChatDelivery[] = [
    {
      speaker: { alias: DM_ALIAS, actorId: null, img: null },
      content: toChatContent(turn.narration),
    },
  ];

  for (const line of turn.dialogue) {
    deliveries.push({
      speaker: {
        alias: line.npc.name,
        actorId: line.npc.foundryActorId,
        img: line.npc.img,
      },
      content: toChatContent(line.text),
    });
  }

  return deliveries;
}

/** The player's spoken words, posted under the PC's own chat identity. */
export function buildSpeechDelivery(pc: PcSheet, actorId: string, text: string): ChatDelivery {
  return {
    speaker: { alias: pc.name, actorId, img: pc.img },
    content: toChatContent(text),
  };
}

export function buildCheckDelivery(outcome: RollOutcome): ChatDelivery {
  const verdict = outcome.success ? "Erfolg" : "Misserfolg";
  return {
    speaker: { alias: DM_ALIAS, actorId: null, img: null },
    content:
      `<p><strong>${escapeHtml(outcome.label)}</strong>: ${outcome.total} gegen SG ${outcome.dc} – ` +
      `<strong>${verdict}</strong>.</p>`,
  };
}

export function formatCheckOutcome(outcome: RollOutcome): string {
  return `${outcome.label}: ${outcome.total} gegen SG ${outcome.dc} – ${
    outcome.success ? "Erfolg" : "Misserfolg"
  }`;
}

/** Escape model prose and turn blank lines into paragraphs. */
export function toChatContent(text: string): string {
  const paragraphs = text
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .filter((paragraph) => paragraph.trim().length > 0)
    .map((paragraph) => `<p>${escapeHtml(paragraph.trim()).replace(/\r?\n/g, "<br>")}</p>`)
    .join("");
  return paragraphs.slice(0, 8000);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
