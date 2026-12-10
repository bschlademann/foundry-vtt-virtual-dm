import type { ChatSpeaker } from "@virtual-dm/shared";

/**
 * Post a line to the Foundry chat with an explicit speaker.
 *
 * Narration uses the DM alias; NPC dialogue passes the NPC's actor id and image
 * so the chat card shows the right portrait.
 */
export async function postChatLine(speaker: ChatSpeaker, content: string): Promise<string | null> {
  try {
    const message = await ChatMessage.create({
      speaker: {
        alias: speaker.alias,
        ...(speaker.actorId !== null ? { actor: speaker.actorId } : {}),
        ...(speaker.img !== null ? { img: speaker.img } : {}),
      },
      content,
    });
    return typeof message.id === "string" ? message.id : null;
  } catch (error) {
    console.error("virtual-dm | ChatMessage.create fehlgeschlagen", error);
    return null;
  }
}
