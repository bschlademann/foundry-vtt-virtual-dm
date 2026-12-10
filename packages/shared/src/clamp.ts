/** Clamp a numeric value into the inclusive range [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Lowest and highest difficulty class the server accepts for a check. */
export const DC_MIN = 5;
export const DC_MAX = 30;

/** Clamp a model-suggested DC into the range the server allows. */
export function clampDc(dc: number): number {
  return clamp(dc, DC_MIN, DC_MAX);
}

/** Inclusive affinity range for directed NPC relationships. */
export const AFFINITY_MIN = -10;
export const AFFINITY_MAX = 10;

/** Clamp an affinity value after applying a delta. */
export function clampAffinity(value: number): number {
  return clamp(value, AFFINITY_MIN, AFFINITY_MAX);
}
