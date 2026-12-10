import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Load the closest `.env` file starting at `startDir` and walking up a few
 * levels, so `pnpm --filter @virtual-dm/server dev` finds the repo-root file.
 *
 * Uses Node's built-in env-file loader; no extra dependency.
 */
export function loadDotEnv(startDir: string = process.cwd()): string | null {
  let dir = startDir;

  for (let depth = 0; depth < 4; depth += 1) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return null;
}
