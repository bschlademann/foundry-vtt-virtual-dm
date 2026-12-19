import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";

import { silentLogger, type Logger } from "../logger";
import { emotionForSpeaker } from "./text";
import type { Synthesizer } from "./types";

const WORKER_SCRIPT = fileURLToPath(new URL("../../scripts/piper_synth.py", import.meta.url));

/**
 * Build the exact Python launch used by the worker. UTF-8 is forced twice on
 * purpose: `-X utf8` / `PYTHONUTF8` cover the process, and the helper itself
 * reconfigures its streams in case it is started directly.
 */
export function piperLaunchOptions(
  options: Pick<PiperOptions, "model">,
  env: NodeJS.ProcessEnv = process.env,
): { args: string[]; env: NodeJS.ProcessEnv } {
  return {
    args: ["-X", "utf8", "-u", WORKER_SCRIPT, options.model],
    env: { ...env, PYTHONUTF8: "1" },
  };
}

export interface PiperOptions {
  /** Python executable that has piper-tts installed. */
  python: string;
  /** Absolute path to the .onnx voice model. */
  model: string;
  timeoutMs: number;
  /** Seconds of silence between synthesized sentences. */
  sentenceSilence: number;
  /** Speech tempo multiplier; 1 keeps the model default. */
  lengthScale: number;
  logger?: Logger;
}

/** Build one JSON line for the long-lived Python worker. */
export function piperRequest(
  id: string,
  text: string,
  emotion: string,
  options: Pick<PiperOptions, "sentenceSilence" | "lengthScale">,
): string {
  return `${JSON.stringify({
    id,
    text,
    emotion,
    sentence_silence: options.sentenceSilence,
    length_scale: options.lengthScale,
  })}\n`;
}

interface PendingRequest {
  resolve(audio: Buffer): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Long-lived Piper worker. The Python process loads the ONNX model once and
 * answers JSON lines on stdin, so narration stays offline and reasonably fast.
 */
export function createPiperSynthesizer(options: PiperOptions): Synthesizer {
  const logger = options.logger ?? silentLogger;
  const pending = new Map<string, PendingRequest>();

  let child: ChildProcessWithoutNullStreams | null = null;
  let stdoutBuffer = "";
  let requestCounter = 0;
  let disposed = false;

  const failPending = (error: Error): void => {
    for (const [, request] of pending) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  };

  const onStdout = (chunk: Buffer): void => {
    stdoutBuffer += chunk.toString("utf8");
    const lines = stdoutBuffer.split("\n");
    stdoutBuffer = lines.pop() ?? "";

    for (const line of lines) {
      if (line.trim().length === 0) {
        continue;
      }
      try {
        const response = JSON.parse(line) as { id?: unknown; audio?: unknown; error?: unknown };
        const id = typeof response.id === "string" ? response.id : "";
        const request = pending.get(id);
        if (request === undefined) {
          continue;
        }
        pending.delete(id);
        clearTimeout(request.timer);
        if (typeof response.error === "string") {
          request.reject(new Error(response.error));
        } else if (typeof response.audio === "string") {
          request.resolve(Buffer.from(response.audio, "base64"));
        } else {
          request.reject(new Error("Piper returned neither audio nor an error."));
        }
      } catch (error) {
        logger.warn("Could not parse Piper worker output", error);
      }
    }
  };

  const ensureChild = (): ChildProcessWithoutNullStreams => {
    if (child !== null) {
      return child;
    }
    if (disposed) {
      throw new Error("Piper synthesizer is closed.");
    }

    const launch = piperLaunchOptions(options);
    const process = spawn(options.python, launch.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: launch.env,
    });
    process.stdout.on("data", onStdout);
    process.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text.length > 0) {
        logger.debug(`Piper: ${text.slice(0, 500)}`);
      }
    });
    process.once("exit", (code) => {
      if (child === process) {
        child = null;
        stdoutBuffer = "";
      }
      const error = new Error(`Piper worker exited (code ${code ?? "unknown"}).`);
      failPending(error);
      if (code !== 0 && code !== null) {
        logger.warn(error.message);
      }
    });
    process.once("error", (error) => {
      if (child === process) {
        child = null;
        stdoutBuffer = "";
      }
      failPending(error);
      logger.warn("Could not start Piper worker", error);
    });

    child = process;
    logger.info(`Piper worker started (${options.model})`);
    return process;
  };

  return {
    name: "piper",

    async synthesize(text: string, speaker: string): Promise<Buffer | null> {
      const clean = text.trim();
      if (clean.length === 0) {
        return null;
      }

      const process = ensureChild();
      const id = `p${(requestCounter += 1)}`;
      const emotion = emotionForSpeaker(speaker);

      return await new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Piper synthesis timed out after ${options.timeoutMs} ms.`));
        }, options.timeoutMs);
        timer.unref?.();

        pending.set(id, { resolve, reject, timer });
        const line = piperRequest(id, clean, emotion, options);
        process.stdin.write(line, (error) => {
          if (error) {
            pending.delete(id);
            clearTimeout(timer);
            reject(error);
          }
        });
      });
    },

    async close(): Promise<void> {
      disposed = true;
      failPending(new Error("Piper synthesizer is closed."));
      const process = child;
      child = null;
      if (process !== null && process.exitCode === null) {
        process.stdin.end();
        process.kill();
      }
    },
  };
}
