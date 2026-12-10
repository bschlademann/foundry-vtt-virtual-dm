import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface OpenCodeServer {
  url: string;
  password: string | null;
  source: "env" | "service" | "explicit";
}

export interface DiscoverOpenCodeServerOptions {
  env?: Record<string, string | undefined>;
  homeDir?: string;
  /** Injected in tests; defaults to `opencode service status`. */
  execStatus?: () => Promise<string>;
  readTextFile?: (path: string) => Promise<string>;
  /** Explicit password wins over env and service.json. */
  password?: string;
}

/**
 * Find the local OpenCode server.
 *
 * Priority: explicit `OPENCODE_URL` env, then the running desktop service
 * reported by `opencode service status`. The service password lives in
 * `~/.config/opencode/service.json`; `OPENCODE_PASSWORD` overrides it.
 */
export async function discoverOpenCodeServer(
  options: DiscoverOpenCodeServerOptions = {},
): Promise<OpenCodeServer> {
  const env = options.env ?? process.env;

  if (env.OPENCODE_URL !== undefined && env.OPENCODE_URL.trim().length > 0) {
    return {
      url: normalizeBaseUrl(env.OPENCODE_URL),
      password: options.password ?? env.OPENCODE_PASSWORD ?? null,
      source: "env",
    };
  }

  const status = await (options.execStatus ?? runOpencodeStatus)();
  const url = extractServerUrl(status);
  if (url === null) {
    throw new Error(
      "Could not discover the OpenCode server. Start it with `opencode serve` and set " +
        "OPENCODE_URL (for example http://127.0.0.1:4096).",
    );
  }

  const password =
    options.password ??
    env.OPENCODE_PASSWORD ??
    (await readServicePassword(options.homeDir, options.readTextFile));

  return { url, password, source: "service" };
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** `opencode service status` prints a single URL line. */
export function extractServerUrl(output: string): string | null {
  const matches = output.replace(/\u001B\[[0-9;]*m/g, "").match(/https?:\/\/[^\s]+/g);
  return matches === null || matches.length === 0
    ? null
    : normalizeBaseUrl(matches[matches.length - 1] as string);
}

async function readServicePassword(
  homeDir: string | undefined,
  readTextFile: ((path: string) => Promise<string>) | undefined,
): Promise<string | null> {
  const reader = readTextFile ?? ((path: string) => readFile(path, "utf8"));
  const path = join(homeDir ?? homedir(), ".config", "opencode", "service.json");

  try {
    const raw = await reader(path);
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && typeof parsed.password === "string" && parsed.password.length > 0) {
      return parsed.password;
    }
  } catch {
    // No service file, unreadable, or invalid JSON: run without auth and let
    // the server answer 401 with a clearer error.
  }

  return null;
}

function runOpencodeStatus(): Promise<string> {
  return new Promise((resolve, reject) => {
    // npm shims are .cmd files on Windows, so go through cmd.exe explicitly
    // rather than enabling `shell: true` (which would not escape arguments).
    const isWindows = process.platform === "win32";
    const command = isWindows ? (process.env.ComSpec ?? "cmd.exe") : "opencode";
    const args = isWindows ? ["/d", "/s", "/c", "opencode service status"] : ["service", "status"];

    execFile(command, args, { timeout: 8_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(
          new Error(`\`opencode service status\` failed: ${stderr.trim() || error.message}`.trim()),
        );
        return;
      }
      resolve(stdout);
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
