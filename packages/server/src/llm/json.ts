/**
 * Models wrap JSON in prose or markdown fences often enough that a plain
 * `JSON.parse` is not enough. This extracts the first balanced JSON object and
 * leaves validation to the Zod schema.
 */
export function extractJsonObject(text: string): string | null {
  const cleaned = text.trim().replace(/^\uFEFF/, "");
  if (cleaned.length === 0) {
    return null;
  }

  for (const match of cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const fenced = scanBalanced(match[1]?.trim() ?? "");
    if (fenced !== null) {
      return fenced;
    }
  }

  return scanBalanced(cleaned);
}

/** Find the first `{` and return up to its matching `}`, string-aware. */
function scanBalanced(input: string): string | null {
  const start = input.indexOf("{");
  if (start === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < input.length; index += 1) {
    const char = input[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return input.slice(start, index + 1);
      }
    }
  }

  return null;
}
