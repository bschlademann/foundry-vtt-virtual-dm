import { describe, expect, it } from "vitest";

import { piperLaunchOptions, piperRequest } from "./piper";

describe("piperLaunchOptions", () => {
  it("forces UTF-8 for the Python worker", () => {
    const model = "C:\\voices\\thörsten.onnx";
    const launch = piperLaunchOptions({ model }, { PYTHONUTF8: "0" });

    expect(launch.args).toEqual([
      "-X",
      "utf8",
      "-u",
      expect.stringContaining("piper_synth.py"),
      model,
    ]);
    expect(launch.env.PYTHONUTF8).toBe("1");
  });

  it("does not mutate the supplied environment", () => {
    const env = { PYTHONUTF8: "0" };
    const launch = piperLaunchOptions({ model: "voice.onnx" }, env);

    expect(launch.env).not.toBe(env);
    expect(env.PYTHONUTF8).toBe("0");
  });
});

describe("piperRequest", () => {
  it("sends prosody settings to the worker", () => {
    const line = piperRequest("p1", "Erster Satz. Zweiter Satz!", "neutral", {
      sentenceSilence: 0.3,
      lengthScale: 1.05,
    });

    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({
      id: "p1",
      text: "Erster Satz. Zweiter Satz!",
      emotion: "neutral",
      sentence_silence: 0.3,
      length_scale: 1.05,
    });
  });
});
