import type { Request } from "express";
import type { Model } from "mongoose";
import { ZodError, type ZodIssue, type ZodObject, type ZodType } from "zod";
import { BadRequestError, ConfigurationError, ErrorCode, NotFoundError } from "../errors/index.js";
import type { Doc, Filter, PopulateOption, Repository } from "../data/Repository.js";
import type { AppCookies } from "../http/AppCookies.js";
import type { PageMeta } from "../http/ResponseWriter.js";
import type { ActionContext, ActionOperation } from "../types/ActionHandler.js";
import type { Collection } from "../types/Collection.js";
import type { Route } from "../types/Route.js";
import { isObjectId } from "../utils/ids.js";
import { parseFieldSpec } from "./FieldTransformer.js";
import type { PageRequest } from "./Pagination.js";
import { optedInFields } from "./ResponseSanitizer.js";
import type { Services } from "./Services.js";

export interface FindDocumentsOptions {
  /**
   * Conditions that the documents must match: a field name and its value, or `{ $in: [...] }`. They are combined with the
   * condition that the access level of the route adds, so a route for `admin-or-owner` still finds only the caller's documents.
   */
  filter?: Filter;
}

export interface FoundDocuments {
  /** The documents of the requested page, as they are stored. Pass them to `showDocuments` before you send them. */
  documents: Doc[];
  /** How many documents match in all, over every page. */
  total: number;
  /** The page, limit, skip and sort that `?page=`, `?limit=` and `?sort=` asked for. */
  page: PageRequest;
  /** `page`, `limit`, `total` and `pages`, the `meta` of a list response. */
  meta: PageMeta;
}

/** Everything a handler needs to know about the route it serves. Built once at registration. */
export class RouteContext {
  /** Values that depend only on the route, worked out the first time a handler asks for them. */
  private readonly memo: { sortable?: string[]; withSecrets?: string[] } = {};

  constructor(
    readonly services: Services,
    readonly collection: Collection,
    /** The route with defaults applied (the developer's object is never mutated). */
    readonly route: Route,
    readonly validator: ZodObject<Record<string, ZodType>> | undefined,
    /** The repository of this collection's model, or `undefined` when the collection has no model. */
    readonly repository: Repository | undefined,
  ) {}

  get modelName(): string {
    return this.collection.model ?? this.collection.route;
  }

  get label(): string {
    return `${this.route.method.toUpperCase()} ${this.services.config.apiPrefix}/${this.collection.route}${this.route.path}`;
  }

  /** The Mongoose model of this collection, or `undefined` when the app does not run on MongoDB. */
  get Model(): Model<any> | undefined {
    return this.services.data.nativeModel?.(this.modelName) as Model<any> | undefined;
  }

  /** The repository of any model that a collection of the app declares. It throws when no collection declares that model. */
  repositoryOf(model: string): Repository {
    return this.services.data.repository(model);
  }

  /** Cookies of your own: `ctx.cookies.set(res, "theme", "dark")`. The session cookies are out of reach. */
  get cookies(): AppCookies {
    return this.services.appCookies;
  }

  /** The repository of this collection. Throws a configuration error when the collection has no `model` and `schema`. */
  requireRepository(): Repository {
    if (!this.repository) {
      throw new ConfigurationError({
        message: `The '${this.collection.route}' collection needs a 'model' and a 'schema'.`,
      });
    }
    return this.repository;
  }

  /** Validated, stripped request body. With no validation configured the route accepts no body fields. */
  parseBody(body: unknown): Record<string, unknown> {
    if (!this.validator) return {};
    return this.validator.parse(body ?? {}) as Record<string, unknown>;
  }

  /**
   * Like {@link parseBody}, for an update: only the fields that the request actually sent are kept. A Zod default
   * (`.default("draft")`, or a helper such as `fields.optionalEmptyString`) fills in a field that the client left out,
   * and saving that value would overwrite what is stored.
   */
  parseChanges(body: unknown): Record<string, unknown> {
    const parsed = this.parseBody(body);
    const sent = typeof body === "object" && body !== null ? body : {};
    return Object.fromEntries(Object.entries(parsed).filter(([key]) => Object.hasOwn(sent, key)));
  }

  /**
   * Validates every element of an array body against the route's validation. All problems are collected, each with
   * the position of its item at the start of the path (for example `1.name`), so a client can tell which items to fix.
   */
  parseEach(body: unknown): Record<string, unknown>[] {
    const items = Array.isArray(body) ? body : [];
    const issues: ZodIssue[] = [];
    const parsed = items.map((item, index) => {
      try {
        return this.parseBody(item);
      } catch (error) {
        if (!(error instanceof ZodError)) throw error;
        issues.push(...error.issues.map((issue) => ({ ...issue, path: [index, ...issue.path] }) as ZodIssue));
        return {};
      }
    });
    if (issues.length > 0) throw new ZodError(issues);
    return parsed;
  }

  /**
   * Finds documents of this collection the way its list route does: `?page=`, `?limit=` and `?sort=` are read and checked,
   * a route for `admin-or-owner` finds only the caller's own documents, and the route's `populate` settings apply.
   * The documents are returned as they are stored, so send them through {@link showDocuments}.
   */
  async findDocuments(req: Request, options: FindDocumentsOptions = {}): Promise<FoundDocuments> {
    const repo = this.requireRepository();
    const page = this.services.pagination.parse(req, this.sortableFields());
    // The access condition comes last, so a `filter` of the caller can narrow the result but never widen it.
    const filter: Filter = { ...options.filter, ...this.services.access.scopeFilter(this.route, req.user) };
    const [documents, total] = await Promise.all([
      repo.find(filter, { populate: this.populateOption(), sort: page.sort, skip: page.skip, limit: page.limit, withSecrets: this.withSecrets }),
      repo.count(filter),
    ]);
    return { documents, total, page, meta: this.services.pagination.meta(page, total) };
  }

  /**
   * Loads the document that the `:id` of the URL names, the way the read route does. The id must be a valid ObjectId (400),
   * the document must exist (404), and a route for `admin-or-owner` lets only its owner or an administrator through (403).
   * Pass `param` when the URL names the id with another parameter, for example `/:orderId`.
   */
  async loadDocument(req: Request, options: { param?: string } = {}): Promise<Doc> {
    const id = req.params[options.param ?? "id"];
    if (!isObjectId(id)) {
      throw new BadRequestError({ message: "The id in the URL is not valid.", code: ErrorCode.INVALID_OBJECT_ID });
    }
    const doc = await this.requireRepository().findById(id, { populate: this.populateOption(), withSecrets: this.withSecrets });
    if (!doc) throw this.notFound();
    this.services.access.assertCanAccess(this.route, req.user, doc);
    return doc;
  }

  /**
   * One document as a response may show it: the fields that the route hides are removed, together with `__v`, the credentials,
   * the hashed and the encrypted values. A field that the route lists in `decryptedFields` is decrypted. A name in
   * `hiddenFields` that starts with `!` is shown although it would be hidden by default.
   */
  async showDocument(doc: Doc): Promise<Record<string, unknown>> {
    const entries = this.route.config?.hiddenFields ?? [];
    const optedIn = new Set(optedInFields(entries));
    // Hashed fields are write-only, so every route hides them unless it opts in.
    const hiddenFields = [...entries, ...this.hashedFields().filter((name) => !optedIn.has(name))];
    const hiddenNames = new Set(hiddenFields.filter((entry) => !entry.startsWith("!")));
    // A hidden field is never returned, so it is not decrypted either, even when the route lists it in `decryptedFields`.
    const decryptable = (this.route.decryptedFields ?? []).filter((spec) => !hiddenNames.has(parseFieldSpec(spec).name));
    const plain = await this.services.transformer.decrypt(doc, decryptable);
    const clean = this.services.sanitizer.one(doc, { hiddenFields });
    return { ...clean, ...plain };
  }

  /** {@link showDocument} for a list. */
  async showDocuments(docs: readonly Doc[]): Promise<Record<string, unknown>[]> {
    return Promise.all(docs.map((doc) => this.showDocument(doc)));
  }

  /** The 404 that a route sends when its document does not exist. */
  notFound(): NotFoundError {
    return new NotFoundError({ message: `${this.modelName} not found.`, code: ErrorCode.RESOURCE_NOT_FOUND });
  }

  /** The `populate` of this route, limited to the fields it names: by default only ids, so no e-mail address leaks. */
  populateOption(): PopulateOption | undefined {
    const path = this.route.config?.populate;
    if (!path) return undefined;
    return { path, select: this.route.config?.populateSelect ?? "_id" };
  }

  /**
   * Fields hashed by *any* route of the collection. They are write-only: a hash must not be
   * returned by sibling routes (e.g. a list route) just because they do not declare it.
   */
  hashedFields(): string[] {
    return this.collection.routes.flatMap((r) => (r.hashedFields ?? []).map((f) => f.replace(/\?$/, "")));
  }

  /**
   * Fields clients may sort by. The order of a list reveals how the values compare, so a client may only
   * sort by fields it could read anyway: secrets (`select: false`), fields hashed or encrypted by any route of
   * the collection, and fields this route hides are all excluded. A field that the route shows with `!` can be read, so it can be sorted.
   */
  sortableFields(): string[] {
    if (this.memo.sortable) return this.memo.sortable;
    const bare = (names: readonly string[] | undefined): string[] => (names ?? []).map((f) => f.replace(/\?$/, ""));
    const schema = this.collection.schema;
    const optedIn = new Set(optedInFields(this.route.config?.hiddenFields));
    const encrypted = this.collection.routes.flatMap((r) => bare(r.encryptedFields));
    const blocked = new Set([
      ...(schema ? this.services.compiler.secretFieldsOf(schema).filter((f) => !optedIn.has(f)) : []),
      ...encrypted,
      ...this.collection.routes.flatMap((r) => bare(r.hashedFields)).filter((f) => !optedIn.has(f)),
      ...bare(this.route.config?.hiddenFields).filter((f) => !f.startsWith("!")),
    ]);
    this.memo.sortable = Object.keys(schema ?? {}).filter((f) => !blocked.has(f));
    return this.memo.sortable;
  }

  /**
   * The fields that a query must select explicitly because the schema hides them (`select: false`) and the route shows them with `!`.
   */
  get withSecrets(): string[] {
    if (this.memo.withSecrets) return this.memo.withSecrets;
    const schema = this.collection.schema;
    const secret = new Set(schema ? this.services.compiler.secretFieldsOf(schema) : []);
    this.memo.withSecrets = optedInFields(this.route.config?.hiddenFields).filter((name) => secret.has(name));
    return this.memo.withSecrets;
  }

  actionContext(req: Request, operation: ActionOperation, data: ActionContext["data"] = {}): ActionContext {
    return {
      req,
      ...(req.user ? { user: req.user } : {}),
      route: this.collection.route,
      operation,
      model: this.modelName,
      repository: this.repository,
      repositoryOf: (model) => this.repositoryOf(model),
      Model: this.Model as ActionContext["Model"],
      data,
    };
  }
}
