import type { ServerMessage, TtsAudioMessage } from "@virtual-dm/shared";

import { silentLogger, type Logger } from "../logger";
import { DEFAULT_MAX_CHARS, emotionForSpeaker, plainTextFromChat, splitTtsText } from "./text";
import type { Synthesizer } from "./types";

export interface RelayTransport {
  sendTo(clientId: string, message: ServerMessage): boolean;
  broadcast(message: ServerMessage): number;
}

export interface TtsRelayOptions {
  transport: RelayTransport;
  synthesizer: Synthesizer;
  enabled?: boolean;
  maxChars?: number;
  cacheLimit?: number;
  logger?: Logger;
  randomId?: () => string;
}

export interface TtsRelay {
  /** Speak the public parts of a message to one client. */
  queue(clientId: string, message: ServerMessage): void;
  /** Speak the public parts of a message once to every client. */
  queueBroadcast(message: ServerMessage): void;
  /** Resolves when all queued synthesis jobs have finished. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

interface VoiceLine {
  speaker: string;
  text: string;
}

/** Keep frames comfortably below the hub's 2 MiB WebSocket payload cap. */
const MAX_AUDIO_BASE64 = 1_400_000;
const DEFAULT_CACHE_LIMIT = 200;
const MIN_CHUNK_CHARS = 120;

/**
 * Turns already-public chat lines into ordered audio messages.
 *
 * The relay never inspects private state; it only sees messages the hub was
 * about to deliver anyway. Audio generation is serialized so playback order
 * matches chat order even when several NPCs speak in one turn.
 */
export function createTtsRelay(options: TtsRelayOptions): TtsRelay {
  const logger = options.logger ?? silentLogger;
  const enabled = options.enabled ?? true;
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const cacheLimit = options.cacheLimit ?? DEFAULT_CACHE_LIMIT;
  const randomId = options.randomId ?? (() => crypto.randomUUID());

  const cache = new Map<string, Buffer>();
  let chain: Promise<void> = Promise.resolve();

  const enqueue = (task: () => Promise<void>): void => {
    chain = chain
      .then(task, task)
      .catch((error: unknown) => logger.error("TTS relay task failed", error));
  };

  const linesFor = (message: ServerMessage): VoiceLine[] => {
    if (message.type === "dmAnswer") {
      return [{ speaker: "Spielleiter", text: message.text }];
    }
    if (message.type === "postChat") {
      return message.messages.map((delivery) => ({
        speaker: delivery.speaker.alias,
        text: plainTextFromChat(delivery.content),
      }));
    }
    return [];
  };

  const deliverAudio = (
    target: { type: "client"; clientId: string } | { type: "broadcast" },
    line: VoiceLine,
    wav: Buffer,
  ): void => {
    const audio = wav.toString("base64");
    if (audio.length > MAX_AUDIO_BASE64) {
      logger.warn(`Skipping oversized TTS audio (${audio.length} base64 chars)`);
      return;
    }
    const message: TtsAudioMessage = {
      type: "ttsAudio",
      id: `tts_${randomId()}`,
      speaker: line.speaker,
      mimeType: "audio/wav",
      audio,
    };
    if (target.type === "client") {
      options.transport.sendTo(target.clientId, message);
    } else {
      options.transport.broadcast(message);
    }
  };

  const sendAudio = async (
    target: { type: "client"; clientId: string } | { type: "broadcast" },
    line: VoiceLine,
    chunk: string,
  ): Promise<void> => {
    const text = chunk.trim();
    if (text.length === 0) return;

    const emotion = emotionForSpeaker(line.speaker);
    const key = `${emotion}\u0000${text}`;
    const cached = cache.get(key);
    let wav: Buffer | null = cached ?? null;

    if (cached === undefined) {
      try {
        wav = await options.synthesizer.synthesize(text, line.speaker);
      } catch (error) {
        if (text.length > MIN_CHUNK_CHARS) {
          const parts = splitTtsText(text, Math.max(MIN_CHUNK_CHARS, Math.floor(text.length / 2)));
          if (parts.length > 1) {
            for (const part of parts) {
              await sendAudio(target, line, part);
            }
            return;
          }
        }
        throw error;
      }
      if (wav !== null) {
        cache.delete(key);
        cache.set(key, wav);
        while (cache.size > cacheLimit) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) {
            break;
          }
          cache.delete(oldest);
        }
      }
    }
    if (wav === null || wav.length === 0) {
      return;
    }

    const audio = wav.toString("base64");
    if (audio.length > MAX_AUDIO_BASE64) {
      if (text.length > MIN_CHUNK_CHARS) {
        const parts = splitTtsText(text, Math.max(MIN_CHUNK_CHARS, Math.floor(text.length / 2)));
        if (parts.length > 1) {
          logger.warn(
            `TTS audio too large (${audio.length} base64 chars), splitting "${line.speaker}" chunk into ${parts.length} parts`,
          );
          for (const part of parts) {
            await sendAudio(target, line, part);
          }
          return;
        }
      }
      logger.warn(`Skipping oversized TTS audio (${audio.length} base64 chars)`);
      return;
    }

    deliverAudio(target, line, wav);
  };

  const speak = async (
    target: { type: "client"; clientId: string } | { type: "broadcast" },
    lines: VoiceLine[],
  ): Promise<void> => {
    for (const line of lines) {
      for (const chunk of splitTtsText(line.text, maxChars)) {
        try {
          await sendAudio(target, line, chunk);
        } catch (error) {
          logger.warn(`TTS failed for ${line.speaker}:`, error);
        }
      }
    }
  };

  return {
    queue(clientId, message) {
      if (!enabled) {
        return;
      }
      const lines = linesFor(message);
      if (lines.length === 0) {
        return;
      }
      enqueue(() => speak({ type: "client", clientId }, lines));
    },

    queueBroadcast(message) {
      if (!enabled) {
        return;
      }
      const lines = linesFor(message);
      if (lines.length === 0) {
        return;
      }
      enqueue(() => speak({ type: "broadcast" }, lines));
    },

    async idle() {
      await chain;
    },

    async close() {
      await chain;
      await options.synthesizer.close();
    },
  };
}
