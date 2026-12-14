import { isSealedValue } from "../security/CryptoVault.js";
import type { Doc } from "../data/Repository.js";

/**
 * Credential fields of Forge's own models. They never reach a client, unless a route lists the name with a leading
 * `!` in `config.hiddenFields`.
 */
export const CREDENTIAL_FIELDS = ["password", "tokenHash", "codeHash", "resetTokenHash"] as const;
/** Anything that looks like one of Forge's password hashes is dropped wherever it appears, unless the field is opted in. */
const HASH_PREFIX = "$argon2";
/** Hidden unless a route opts back in with `"!field"`. */
const HIDDEN_BY_DEFAULT = ["__v"] as const;

/** The names that `hiddenFields` shows again: `["!notes", "_id"]` gives `["notes"]`. */
export const optedInFields = (entries: readonly string[] | undefined): string[] =>
  (entries ?? []).filter((entry) => entry.startsWith("!")).map((entry) => entry.slice(1));

export interface SanitizeOptions {
  /** `Route.config.hiddenFields`. A name with a leading `!` shows a field that is hidden by default. */
  hiddenFields?: readonly string[] | undefined;
  /** Encrypted fields that were decrypted for this response (their plain value is set by the caller). */
  decrypted?: readonly string[] | undefined;
}

/** Removes everything a client must not see from documents. Never mutates its input. */
export class ResponseSanitizer {
  private readonly secrets: Set<string>;

  constructor(extraSecrets: readonly string[] = []) {
    this.secrets = new Set<string>([...CREDENTIAL_FIELDS, ...extraSecrets]);
  }

  /** Register fields that must never be returned (e.g. `select: false` fields, hashed fields). */
  addSecrets(fields: readonly string[]): void {
    for (const field of fields) this.secrets.add(field);
  }

  /**
   * The fields of one document that may be sent. A name in `hiddenFields` is removed. A name with a leading `!` is kept even
   * when it would be removed by default (`__v`, credentials, `select: false` fields and hashes). An encrypted value is never
   * kept unless the caller decrypted it, because `!` cannot decrypt anything.
   */
  one(doc: Doc, options: SanitizeOptions = {}): Record<string, unknown> {
    const optedIn = new Set(optedInFields(options.hiddenFields));
    const hidden = new Set((options.hiddenFields ?? []).filter((entry) => !entry.startsWith("!")));

    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(doc)) {
      if (hidden.has(key)) continue;
      if (!optedIn.has(key) && this.hiddenByDefault(key, value)) continue;
      if (isSealedValue(value) && !options.decrypted?.includes(key)) continue;
      result[key] = this.strip(value, 1);
    }
    return result;
  }

  many(docs: readonly Doc[], options: SanitizeOptions = {}): Record<string, unknown>[] {
    return docs.map((doc) => this.one(doc, options));
  }

  private hiddenByDefault(key: string, value: unknown): boolean {
    return (
      (HIDDEN_BY_DEFAULT as readonly string[]).includes(key) ||
      this.secrets.has(key) ||
      (typeof value === "string" && value.startsWith(HASH_PREFIX))
    );
  }

  private strip(value: unknown, depth: number): unknown {
    if (depth > 8) return value;
    // Encrypted values inside nested objects (for example a populated document) are never decrypted, so they are dropped.
    // The fields of the document itself (depth 0) are handled by `one`, which knows which ones were decrypted.
    if (Array.isArray(value)) return value.filter((v) => !isSealedValue(v)).map((v) => this.strip(v, depth + 1));
    if (value && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value)) {
      const out: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        if (this.secrets.has(key)) continue;
        if (typeof v === "string" && v.startsWith(HASH_PREFIX)) continue;
        if (isSealedValue(v)) continue;
        out[key] = this.strip(v, depth + 1);
      }
      return out;
    }
    return value;
  }
}
