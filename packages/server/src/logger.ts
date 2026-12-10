import type { LogLevel } from "./config";

const THRESHOLDS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

/** Minimal leveled logger so the hub can be tested with a silent instance. */
export function createLogger(level: LogLevel): Logger {
  const threshold = THRESHOLDS[level];

  const emit = (lvl: LogLevel, message: string, ...args: unknown[]): void => {
    if (THRESHOLDS[lvl] < threshold) {
      return;
    }
    const line = `[virtual-dm:${lvl}] ${message}`;
    if (lvl === "debug") {
      console.debug(line, ...args);
    } else {
      console[lvl](line, ...args);
    }
  };

  return {
    debug: (message, ...args) => emit("debug", message, ...args),
    info: (message, ...args) => emit("info", message, ...args),
    warn: (message, ...args) => emit("warn", message, ...args),
    error: (message, ...args) => emit("error", message, ...args),
  };
}

/** Logger that discards everything, for tests. */
export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};
