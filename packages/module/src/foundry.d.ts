/**
 * Minimal ambient declarations for the Foundry globals used so far.
 *
 * Only what the module actually touches is declared here. The real Foundry API
 * types can be adopted later once we depend on them more heavily (M1/M2).
 */

declare const Hooks: {
  once(hook: string, callback: (...args: unknown[]) => void): void;
  on(hook: string, callback: (...args: unknown[]) => void): void;
};

declare const game: {
  system: { id: string; version: string };
  modules: Map<string, { active: boolean }>;
};
