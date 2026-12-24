import {
  ABILITY_LABELS_DE,
  SKILL_LABELS_DE,
  clampDc,
  resolveInfluence,
  type AbilityKey,
  type ChatDelivery,
  type InfluenceFeasibility,
  type InfluenceInteraction,
  type InfluenceRisk,
  type Npc,
  type PcSheet,
  type RollMode,
  type Scene,
  type SkillKey,
  TurnSchema,
  type TurnInput,
} from "@virtual-dm/shared";

export const DM_ALIAS = "Spielleiter";

const PHYSICAL_VIOLENCE =
  /(schlag(e|en|t|st)?|schläg|stoß(e|en|t)?|stoss|stöß|stich(e|en|t)?|steche|erwürg|würg(e|en|t)?|angreif|greif(t|e|en)?\s+.+\s+an|überfall|überfäll|prügel|trete|tritt|fusstritt|faust|verletz|umbring|töte|tötet|erschiess|erschieß|schiess|schieß|abdrück)/i;
const IMMEDIATE_VIOLENT_THREAT =
  /(ich\s+(werde|würde)\s+.+\s+(umbringen|töten|schlagen|verletzen)|wenn\s+du\s+.+\s+(nicht\s+)?(schlage|töte|verletze|umbringe))/i;
const SOCIAL_SKILLS = new Set(["per", "dec", "itm", "prf", "ani"]);

/** Physical attacks and immediate violent threats are not social `influence` requests. */
export function isPhysicalViolence(text: string): boolean {
  return PHYSICAL_VIOLENCE.test(text) || IMMEDIATE_VIOLENT_THREAT.test(text);
}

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
  /** Server-adjudicated roll mode; the panel only offers roll/cancel. */
  mode: RollMode;
}

/** Server-resolved social request; the model's proposal is never authoritative. */
export interface AcceptedInfluence {
  npc: Npc;
  interaction: InfluenceInteraction;
  feasibility: InfluenceFeasibility;
  risk: InfluenceRisk;
  dc: number | null;
}

/** A model turn after server-side validation; never trusted as-is. */
export interface AcceptedTurn {
  narration: string;
  dialogue: AcceptedDialogue[];
  check: AcceptedCheck | null;
  influence: AcceptedInfluence | null;
  warnings: string[];
}

/**
 * Filter the model's proposal against the scene and the dice rules.
 *
 * Unknown NPCs are dropped instead of failing the whole turn, the DC is clamped
 * to 5–30, and the check is forced onto the imported PC. Social requests are
 * classified deterministically from the NPC's disposition and the risk; only
 * `hesitant` requests produce a check offer.
 */
export function acceptTurn(
  input: TurnInput,
  scene: Scene,
  npcs: Npc[],
  pcId?: string,
  playerAction?: string | null,
): AcceptedTurn {
  const turn = TurnSchema.parse(input);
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
        mode: turn.check.rollMode ?? "normal",
      };
    }
  }

  let influence: AcceptedInfluence | null = null;
  const proposal = turn.influence;
  if (playerAction != null && isPhysicalViolence(playerAction)) {
    if (proposal != null) {
      warnings.push(
        "Dropped influence for a physical attack/violent threat; influence is social-only.",
      );
    }
    if (check !== null && check.skill !== null && SOCIAL_SKILLS.has(check.skill)) {
      warnings.push(`Dropped social ${check.skill} check for a physical attack.`);
      check = null;
    }
  } else if (proposal !== undefined && proposal !== null) {
    const npc = byId.get(proposal.npcId);
    if (npc === undefined || !present.has(proposal.npcId)) {
      warnings.push(`Dropped influence request for NPC "${proposal.npcId}" who is not present.`);
    } else {
      const edge = npc.relationships.find((relationship) => relationship.toId === pcId);
      const disposition = edge?.disposition ?? "indifferent";
      const resolved = resolveInfluence(disposition, proposal.risk);
      if (resolved.feasibility !== proposal.feasibility) {
        warnings.push(
          `Overrode proposed influence ${proposal.feasibility} with ${resolved.feasibility} ` +
            `for ${disposition}/${proposal.risk}.`,
        );
      }
      influence = {
        npc,
        interaction: proposal.interaction,
        feasibility: resolved.feasibility,
        risk: proposal.risk,
        dc: resolved.dc,
      };

      if (resolved.feasibility !== "hesitant") {
        if (check !== null) {
          warnings.push(`Dropped check for ${resolved.feasibility} influence request.`);
        }
        check = null;
      } else {
        const label = SKILL_LABELS_DE[proposal.interaction];
        const proposedReason = proposal.reason?.trim() ?? "";
        const checkReason = turn.check?.reason.trim() ?? "";
        const reason = proposedReason || checkReason || `${label} gegen SG ${resolved.dc}`;
        if (turn.check?.skill !== proposal.interaction) {
          warnings.push(`Set influence skill to ${proposal.interaction}.`);
        }
        if (turn.check?.dc !== resolved.dc) {
          warnings.push(`Set influence DC to ${resolved.dc}.`);
        }
        check = {
          kind: "skill",
          skill: proposal.interaction,
          ability: null,
          dc: resolved.dc as number,
          label,
          reason,
          mode: turn.check?.rollMode ?? "normal",
        };
      }
    }
  }

  return { narration: turn.narration.trim(), dialogue, check, influence, warnings };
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
