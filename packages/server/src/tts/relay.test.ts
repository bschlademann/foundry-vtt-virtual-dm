import type { ServerMessage, TtsAudioMessage } from "@virtual-dm/shared";
import { describe, expect, it, vi } from "vitest";

import { createTtsRelay, type RelayTransport } from "./relay";
import type { Synthesizer } from "./types";

function fakeSynthesizer(): Synthesizer {
  return {
    name: "fake",
    synthesize: vi.fn(async (text: string) => Buffer.from(`WAV:${text}`, "utf8")),
    close: vi.fn(async () => {}),
  };
}

function fakeTransport(): RelayTransport & {
  sent: Array<{ clientId: string; message: ServerMessage }>;
  broadcasted: ServerMessage[];
} {
  const sent: Array<{ clientId: string; message: ServerMessage }> = [];
  const broadcasted: ServerMessage[] = [];
  return {
    sent,
    broadcasted,
    sendTo: (clientId, message) => {
      sent.push({ clientId, message });
      return true;
    },
    broadcast: (message) => {
      broadcasted.push(message);
      return 1;
    },
  };
}

function spoken(message: ServerMessage): string {
  const audio = message as TtsAudioMessage;
  return Buffer.from(audio.audio, "base64").toString("utf8");
}

const chat: ServerMessage = {
  type: "postChat",
  messages: [
    {
      speaker: { alias: "Erzähler", actorId: null, img: null },
      content: "<p>Die Taverne riecht nach <em>heißem</em> Wein.</p>",
    },
    {
      speaker: { alias: "Brok", actorId: "npc-brok", img: null },
      content: "<p>Was willst du?</p>",
    },
  ],
};

describe("createTtsRelay", () => {
  it("speaks only public chat text, in order", async () => {
    const transport = fakeTransport();
    const synthesizer = fakeSynthesizer();
    const relay = createTtsRelay({ transport, synthesizer });

    relay.queue("client-1", chat);
    relay.queue("client-1", { type: "notice", text: "PC importiert: Aelin" });
    await relay.idle();

    const audio = transport.sent.map(({ message }) => message);
    expect(audio).toHaveLength(2);
    expect(audio.every((message) => message.type === "ttsAudio")).toBe(true);
    expect(spoken(audio[0] as ServerMessage)).toBe("WAV:Die Taverne riecht nach heißem Wein.");
    expect(spoken(audio[1] as ServerMessage)).toBe("WAV:Was willst du?");
    expect((audio[1] as TtsAudioMessage).speaker).toBe("Brok");
  });

  it("honors a custom chunk limit", async () => {
    const transport = fakeTransport();
    const relay = createTtsRelay({
      transport,
      synthesizer: fakeSynthesizer(),
      maxChars: 30,
    });

    relay.queue("client-1", {
      type: "dmAnswer",
      text: "Erster Satz. Zweiter Satz! Dritter Satz?",
    });
    await relay.idle();

    expect(transport.sent.length).toBeGreaterThan(1);
    for (const { message } of transport.sent) {
      expect(spoken(message).replace(/^WAV:/, "").length).toBeLessThanOrEqual(30);
    }
  });

  it("speaks out-of-character answers as the Spielleiter", async () => {
    const transport = fakeTransport();
    const relay = createTtsRelay({ transport, synthesizer: fakeSynthesizer() });

    relay.queue("client-1", { type: "dmAnswer", text: "Vorteil heißt 2d20." });
    await relay.idle();

    expect(transport.sent).toHaveLength(1);
    expect((transport.sent[0]?.message as TtsAudioMessage).speaker).toBe("Spielleiter");
    expect(spoken(transport.sent[0]?.message as ServerMessage)).toBe("WAV:Vorteil heißt 2d20.");
  });

  it("broadcasts one audio message for a broadcast chat line", async () => {
    const transport = fakeTransport();
    const relay = createTtsRelay({ transport, synthesizer: fakeSynthesizer() });

    relay.queueBroadcast({
      type: "postChat",
      messages: [
        { speaker: { alias: "Erzähler", actorId: null, img: null }, content: "<p>Es regnet.</p>" },
      ],
    });
    await relay.idle();

    expect(transport.sent).toHaveLength(0);
    expect(transport.broadcasted).toHaveLength(1);
    expect(spoken(transport.broadcasted[0] as ServerMessage)).toBe("WAV:Es regnet.");
  });

  it("caches repeated lines instead of synthesizing them twice", async () => {
    const transport = fakeTransport();
    const synthesizer = fakeSynthesizer();
    const relay = createTtsRelay({ transport, synthesizer });

    relay.queue("client-1", {
      type: "dmAnswer",
      text: "Vorteil heißt 2d20.",
    });
    relay.queue("client-1", {
      type: "dmAnswer",
      text: "Vorteil heißt 2d20.",
    });
    await relay.idle();

    expect(synthesizer.synthesize).toHaveBeenCalledTimes(1);
    expect(transport.sent).toHaveLength(2);
  });

  it("does nothing when disabled", async () => {
    const transport = fakeTransport();
    const synthesizer = fakeSynthesizer();
    const relay = createTtsRelay({ transport, synthesizer, enabled: false });

    relay.queue("client-1", chat);
    await relay.idle();

    expect(synthesizer.synthesize).not.toHaveBeenCalled();
    expect(transport.sent).toHaveLength(0);
  });

  it("splits and retries an oversized synthesized chunk", async () => {
    const transport = fakeTransport();
    const synthesizer = fakeSynthesizer();
    // Simulate Piper producing an oversized WAV for a long chunk only.
    vi.mocked(synthesizer.synthesize).mockImplementation(async (text: string) => {
      const audio = `WAV:${text}`.repeat(4000);
      return Buffer.from(audio, "utf8");
    });
    const relay = createTtsRelay({ transport, synthesizer, maxChars: 60 });
    const text = "Erster Satz mit vielen Wörtern. Zweiter Satz mit vielen Wörtern. Dritter Satz.";

    relay.queue("client-1", { type: "dmAnswer", text });
    await relay.idle();

    expect(transport.sent.length).toBeGreaterThan(1);
    for (const { message } of transport.sent) {
      expect(spoken(message).startsWith("WAV:")).toBe(true);
    }
    expect(transport.sent.map(({ message }) => spoken(message))).not.toContain(`WAV:${text}`);
  });

  it("splits and retries a failed synthesis", async () => {
    const transport = fakeTransport();
    const synthesizer = fakeSynthesizer();
    vi.mocked(synthesizer.synthesize).mockImplementation(async (text: string) => {
      if (text.length > 40) throw new Error("piper overload");
      return Buffer.from(`WAV:${text}`, "utf8");
    });
    const relay = createTtsRelay({ transport, synthesizer, maxChars: 30 });

    relay.queue("client-1", {
      type: "dmAnswer",
      text: "Ein langer Satz mit vielen Wörtern. Noch ein langer Satz mit vielen Wörtern.",
    });
    await relay.idle();

    expect(transport.sent.length).toBeGreaterThan(1);
    for (const { message } of transport.sent) {
      expect(spoken(message).startsWith("WAV:")).toBe(true);
    }
  });
});
