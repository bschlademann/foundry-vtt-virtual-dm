import { z } from "zod";

/**
 * Wire protocol between the Foundry module and the virtual-DM server.
 *
 * The module is a dumb bridge: it authenticates, forwards player actions and
 * executes Foundry-side commands. The server never trusts the module and the
 * module never trusts the server, so both directions are validated.
 */

export const PROTOCOL_VERSION = 1 as const;

const versionString = z.string().min(1).max(64);

export const ClientInfoSchema = z.object({
  name: versionString,
  version: versionString,
  foundryVersion: versionString.optional(),
  systemId: versionString.optional(),
  systemVersion: versionString.optional(),
});

export type ClientInfo = z.infer<typeof ClientInfoSchema>;

export const ErrorCodeSchema = z.enum(["unauthorized", "protocol", "rate_limited", "internal"]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const HelloMessageSchema = z.object({
  type: z.literal("hello"),
  protocol: z.literal(PROTOCOL_VERSION),
  // An empty token is structurally valid: the hub answers it with an
  // "unauthorized" error, which is far clearer than a schema violation when the
  // user simply forgot to save the module setting.
  token: z.string().max(512),
  client: ClientInfoSchema,
});

export const PingMessageSchema = z.object({
  type: z.literal("ping"),
  at: z.number().int().nonnegative(),
});

export const ClientMessageSchema = z.discriminatedUnion("type", [
  HelloMessageSchema,
  PingMessageSchema,
]);

export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const WelcomeMessageSchema = z.object({
  type: z.literal("welcome"),
  protocol: z.literal(PROTOCOL_VERSION),
  serverVersion: versionString,
  campaignId: versionString.nullable(),
});

export const PongMessageSchema = z.object({
  type: z.literal("pong"),
  at: z.number().int().nonnegative(),
});

export const ErrorMessageSchema = z.object({
  type: z.literal("error"),
  code: ErrorCodeSchema,
  message: z.string().min(1).max(2000),
});

export const ServerMessageSchema = z.discriminatedUnion("type", [
  WelcomeMessageSchema,
  PongMessageSchema,
  ErrorMessageSchema,
]);

export type WelcomeMessage = z.infer<typeof WelcomeMessageSchema>;
export type PongMessage = z.infer<typeof PongMessageSchema>;
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
