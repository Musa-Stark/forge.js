const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** How many levels of nesting are inspected. Anything nested deeper is removed, because it was not inspected. */
export const MAX_INPUT_DEPTH = 20;

/** Cleans `value` in place. Returns false when `value` nests deeper than the limit, so that its parent drops it. */
const clean = (value: unknown, depth: number): boolean => {
  if (value === null || typeof value !== "object") return true;
  if (depth > MAX_INPUT_DEPTH) return false;

  if (Array.isArray(value)) {
    for (let index = value.length - 1; index >= 0; index--) {
      if (!clean(value[index], depth + 1)) value.splice(index, 1);
    }
    return true;
  }

  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key.startsWith("$") || key.includes(".") || FORBIDDEN_KEYS.has(key) || !clean(record[key], depth + 1)) {
      delete record[key];
    }
  }
  return true;
};

/**
 * Removes keys that enable NoSQL operator injection (`$ne`, `$gt`...), dotted
 * path injection (`a.b`), and prototype pollution - in place, recursively.
 * Works on `req.body` and `req.query` (see `inputSanitizer`). A value nested more
 * than `MAX_INPUT_DEPTH` levels deep is removed as well, so nothing that was not inspected gets through.
 */
export const stripDangerousKeys = (value: unknown, depth = 0): void => {
  clean(value, depth);
};

/** Copies `source` without the listed keys (non-mutating). */
export const omitKeys = <T extends Record<string, unknown>>(source: T, keys: readonly string[]): Partial<T> => {
  const copy: Record<string, unknown> = { ...source };
  for (const key of keys) delete copy[key];
  return copy as Partial<T>;
};
