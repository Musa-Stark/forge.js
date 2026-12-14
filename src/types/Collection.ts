import type { SchemaDefinitionProperty } from "mongoose";
import type { MongooseField } from "../fields/mongoose.fields.js";
import type { UnifiedField } from "../fields/unified.types.js";
import type { ZodType } from "zod";
import type { Route } from "./Route.js";

export type { Route } from "./Route.js";

/**
 * A database field: a combined `{ mongoose, zod }` field, one of the Mongoose helpers, or any plain Mongoose
 * definition. Plain definitions are passed to Mongoose unchanged, so every form that Mongoose accepts works:
 * `{ type: String, minlength: 3 }`, a nested object such as `{ street: String, city: String }`, an array such
 * as `[String]` and the short form `String`.
 */
export type SchemaField = MongooseField | SchemaDefinitionProperty<any> | UnifiedField;

/** All database fields of a model. */
export type CollectionSchema = Record<string, SchemaField>;

/** A validation rule: a Zod type or a combined `{ mongoose, zod }` field. */
export type ValidationField = ZodType | UnifiedField;

/** Named groups of validation rules, referenced from `Route.validation`. */
export type CollectionValidations = Record<string, Record<string, ValidationField>>;

/** The feature a collection implements. */
export type CollectionType = "auth" | "health" | "crud" | "account" | "admin";

/**
 * Configuration for one backend feature.
 *
 * @example
 * ```ts
 * collection({
 *   type: "crud",
 *   route: "products",
 *   model: "Product",
 *   schema: { name: fields.requiredString, price: fields.requiredNumber },
 *   routes: [{ method: "get", path: "/", handler: "readAll", auth: "public" }],
 * });
 * ```
 */
export interface Collection {
  /** A built-in type, or the `type` of a feature module that you add with `forge.use()`. */
  type: CollectionType | (string & {});
  /** URL segment, e.g. `"products"` -> `/api/v1/products`. */
  route: string;
  routes: Route[];
  /** Model name (singular, capitalised). */
  model?: string;
  schema?: CollectionSchema;
  validations?: CollectionValidations;
}

// Old names kept for backward compatibility.
export type MongooseSchema = CollectionSchema;
export type MongooseObj = CollectionSchema;
export type ValidationsObj = CollectionValidations;
export type ReqType = CollectionType;
