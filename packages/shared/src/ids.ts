import { z } from "zod";

/**
 * Ids end up in file names (`npcs/<id>.json`), so they must not contain path
 * separators or start with a dot.
 */
export const DomainIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "id may only contain letters, digits, '.', '_' and '-'");

export type DomainId = z.infer<typeof DomainIdSchema>;
