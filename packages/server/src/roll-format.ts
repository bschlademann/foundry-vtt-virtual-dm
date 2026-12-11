import type { ChatDelivery } from "@virtual-dm/shared";

import type { RollOutcome } from "./bridge";

const DM_ALIAS = "Spielleiter";

/**
 * Describe what the dice actually showed, not just the verdict.
 *
 * The table should be able to audit a check without leaving the virtual-DM log:
 * the faces, the modifier, the total and (for advantage/disadvantage) both d20
 * results. Foundry still posts its own dice card; this is the readable summary
 * posted by the DM.
 */
export function describeRoll(outcome: RollOutcome): string {
  const faces = outcome.dice.length > 0 ? outcome.dice : outcome.die === null ? [] : [outcome.die];
  const mode =
    outcome.mode === "advantage" ? "Vorteil" : outcome.mode === "disadvantage" ? "Nachteil" : null;

  const math =
    outcome.die !== null && outcome.modifier !== null
      ? `${outcome.die} ${outcome.modifier >= 0 ? "+" : "−"} ${Math.abs(outcome.modifier)} = ${outcome.total}`
      : `${outcome.total}`;

  if (mode !== null && faces.length > 1) {
    return `Wurf ${faces.join(", ")} (${mode}), gewertet ${math}`;
  }
  if (outcome.die === null) {
    return `Ergebnis ${outcome.total}`;
  }
  return `Wurf ${math}`;
}

/** One-line summary for the rolling history window. */
export function formatCheckOutcome(outcome: RollOutcome): string {
  return (
    `${outcome.label}: ${describeRoll(outcome)} gegen SG ${outcome.dc} – ` +
    `${outcome.success ? "Erfolg" : "Misserfolg"}`
  );
}

/** Chat line with the full roll detail plus the model's reason, when present. */
export function buildCheckDelivery(
  outcome: RollOutcome,
  reason: string | null = null,
): ChatDelivery {
  const verdict = outcome.success ? "Erfolg" : "Misserfolg";
  const trimmed = reason?.trim() ?? "";
  const reasonLine =
    trimmed.length > 0 ? `<p class="vdm-check-reason"><em>${escapeHtml(trimmed)}</em></p>` : "";

  return {
    speaker: { alias: DM_ALIAS, actorId: null, img: null },
    content:
      `<p><strong>${escapeHtml(outcome.label)}</strong> — ` +
      `${escapeHtml(describeRoll(outcome))} gegen SG ${outcome.dc}: ` +
      `<strong>${verdict}</strong>.</p>${reasonLine}`,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
