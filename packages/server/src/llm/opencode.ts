import { LlmError } from "./errors";
import {
  assertOpenCodeReply,
  buildOpenCodePrompt,
  createOpenCodeClient,
  readGeneratedText,
  type OpenCodeClientOptions,
} from "./opencode-client";
import type { LlmAdapter } from "./types";

export type OpenCodeAdapterOptions = OpenCodeClientOptions;

export { buildOpenCodePrompt };

/**
 * Big Pickle (and any other OpenCode model) through the stateless
 * `/api/experimental/generate/text` endpoint.
 *
 * That endpoint answers one prompt with one assistant text, but OpenCode's
 * gateway also applies its free-API limit to it. The session-backed adapter is
 * therefore the default; this one stays available via `OPENCODE_MODE=generate`.
 */
export function createOpenCodeAdapter(options: OpenCodeAdapterOptions): LlmAdapter {
  const client = createOpenCodeClient(options);

  return {
    name: "opencode",
    async complete(request) {
      const reply = await client.post(
        "/api/experimental/generate/text",
        {
          model: { id: client.model, providerID: client.providerId },
          prompt: buildOpenCodePrompt(request),
        },
        request.signal,
      );
      assertOpenCodeReply(reply);

      const text = readGeneratedText(reply.payload);
      if (text === null) {
        throw new LlmError("invalid_response", "OpenCode response contained no text", {
          status: reply.status,
        });
      }

      return { text, model: client.model, usage: null };
    },
  };
}
