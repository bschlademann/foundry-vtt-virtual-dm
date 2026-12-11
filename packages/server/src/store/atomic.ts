import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Write a file via a temporary sibling and a rename.
 *
 * Readers never see a half-written JSON document, and a crash leaves at most a
 * stray `.tmp` file that is ignored by the store's directory scans.
 */
export async function writeTextAtomic(filePath: string, content: string): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });

  const temporary = join(directory, `.${basename(filePath)}.${randomUUID()}.tmp`);
  await writeFile(temporary, content, "utf8");

  try {
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Serialise a JSON value with a trailing newline and write it atomically. */
export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}
