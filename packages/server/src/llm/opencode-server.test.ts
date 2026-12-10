import { describe, expect, it } from "vitest";

import { discoverOpenCodeServer, extractServerUrl } from "./opencode-server";

describe("extractServerUrl", () => {
  it("reads the URL printed by service status", () => {
    expect(extractServerUrl("http://127.0.0.1:28894\n")).toBe("http://127.0.0.1:28894");
  });

  it("strips ANSI color codes and trailing slashes", () => {
    expect(extractServerUrl("\u001B[32mhttp://127.0.0.1:4096/\u001B[0m\n")).toBe(
      "http://127.0.0.1:4096",
    );
  });

  it("returns null when the output has no URL", () => {
    expect(extractServerUrl("service not running")).toBeNull();
  });
});

describe("discoverOpenCodeServer", () => {
  it("prefers OPENCODE_URL and OPENCODE_PASSWORD", async () => {
    const server = await discoverOpenCodeServer({
      env: {
        OPENCODE_URL: "http://127.0.0.1:4096/",
        OPENCODE_PASSWORD: "env-pw",
      },
      execStatus: async () => {
        throw new Error("must not be called");
      },
    });

    expect(server).toEqual({
      url: "http://127.0.0.1:4096",
      password: "env-pw",
      source: "env",
    });
  });

  it("falls back to the running service and its service.json password", async () => {
    const server = await discoverOpenCodeServer({
      env: {},
      homeDir: "C:\\Users\\Test",
      execStatus: async () => "http://127.0.0.1:28894",
      readTextFile: async (path) => {
        expect(path).toContain("service.json");
        return JSON.stringify({ password: "file-pw" });
      },
    });

    expect(server).toEqual({
      url: "http://127.0.0.1:28894",
      password: "file-pw",
      source: "service",
    });
  });

  it("lets an explicit password override the service file", async () => {
    const server = await discoverOpenCodeServer({
      env: {},
      password: "explicit-pw",
      execStatus: async () => "http://127.0.0.1:28894",
      readTextFile: async () => JSON.stringify({ password: "file-pw" }),
    });

    expect(server.password).toBe("explicit-pw");
  });

  it("runs without a password when service.json is missing", async () => {
    const server = await discoverOpenCodeServer({
      env: {},
      execStatus: async () => "http://127.0.0.1:28894",
      readTextFile: async () => {
        throw new Error("ENOENT");
      },
    });

    expect(server.password).toBeNull();
  });

  it("fails with guidance when no server can be found", async () => {
    await expect(
      discoverOpenCodeServer({
        env: {},
        execStatus: async () => "not running",
      }),
    ).rejects.toThrow(/OPENCODE_URL/);
  });
});
