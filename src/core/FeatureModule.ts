import type { NextFunction, Request, RequestHandler, Response, Router } from "express";
import { ConfigurationError, ErrorCode } from "../errors/index.js";
import type { Collection, CollectionType } from "../types/Collection.js";
import type { AccessLevel, Route } from "../types/Route.js";
import { parseFieldSpec } from "./FieldTransformer.js";
import { CREDENTIAL_FIELDS, optedInFields } from "./ResponseSanitizer.js";
import { RouteContext } from "./RouteContext.js";
import type { Services } from "./Services.js";

/**
 * A route handler: a function that a feature module provides, or one of your own as the `handler` of a route. It may
 * be async. An error that it throws, and a promise that it rejects, reach the error handler.
 */
export type HandlerFn = (req: Request, res: Response, ctx: RouteContext) => unknown;

/** Every value `auth` may have. Anything else is a typo, and the guard would treat it as 'authenticated'. */
const ACCESS_LEVELS: readonly AccessLevel[] = ["public", "authenticated", "admin", "admin-or-owner"];

/** Settings that configure the built-in handlers, and that a function written by you would never read. */
const BUILT_IN_ONLY = ["files", "actions", "encryptedFields", "hashedFields"] as const;

/** Handlers that read multipart form data. */
const MULTIPART_HANDLERS = new Set(["create", "update", "addFile", "updateFile"]);
/** Handlers that take `files` as configuration only (they identify a field but receive no upload). */
const FILE_CONFIG_HANDLERS = new Set(["deleteFile"]);

/**
 * One backend feature (crud, auth, account, admin, health).
 *
 * Subclass it, declare the handlers it offers, and register it with
 * `forge.use(new MyModule(services))` to add your own collection types.
 * The base class owns everything repetitive: route validation, the middleware
 * chain (rate limit -> auth -> uploads -> handler) and error forwarding.
 */
export abstract class FeatureModule {
  abstract readonly type: CollectionType | (string & {});

  constructor(protected readonly services: Services) {}

  /** Handler name -> implementation. */
  protected abstract handlers(): Readonly<Record<string, HandlerFn>>;

  /** Access level used when a route does not declare `auth`. */
  protected defaultAuth(_route: Route): AccessLevel {
    return "authenticated";
  }

  /** Whether the route should use the stricter brute-force limiter. */
  protected isSensitive(_route: Route): boolean {
    return false;
  }

  /** Called before routes are registered: register models, check configuration. */
  prepare(_collection: Collection): void {}

  /** Checks that apply to every module: `roles`, and anything that needs the user's role to be loaded. */
  private validateAccess(route: Route): string[] {
    const problems: string[] = [];
    const { roles } = route;

    // A typo such as 'admin_or_owner' would otherwise be treated as 'authenticated': every signed-in user gets in.
    if (!ACCESS_LEVELS.includes(route.auth as AccessLevel)) {
      return [`'auth' must be 'public', 'authenticated', 'admin' or 'admin-or-owner', not ${JSON.stringify(route.auth)}.`];
    }

    if (roles !== undefined) {
      if (!Array.isArray(roles) || roles.length === 0 || roles.some((r) => typeof r !== "string" || r === "")) {
        problems.push("'roles' must be a non-empty array of role names, e.g. roles: [\"editor\", \"admin\"].");
      } else if (route.auth === "public") {
        problems.push("'roles' cannot be used on a 'public' route: nobody is signed in, so nobody has a role. Use auth: 'authenticated'.");
      } else if (route.auth === "admin") {
        problems.push("'roles' cannot be combined with auth 'admin' (that already means the roles in `adminRoles`). Use auth: 'authenticated' and list the roles.");
      }
    }

    // Only `admin-or-owner` routes look at who owns a document. On any other route `ownership` would do nothing, and
    // someone who set it expects the documents to be private.
    if (route.ownership !== undefined) {
      if (route.ownership !== "owner" && route.ownership !== "self") {
        problems.push("'ownership' must be \"owner\" or \"self\".");
      } else if (route.auth !== "admin-or-owner") {
        problems.push(`'ownership' has no effect on a route with auth '${route.auth}': only 'admin-or-owner' routes check who owns a document. Use auth: 'admin-or-owner', or remove 'ownership'.`);
      }
    }

    // A role is read from the user's database record on each request.
    const needsRole = roles !== undefined || route.auth === "admin" || route.auth === "admin-or-owner";
    if (needsRole && !this.services.config.auth.verifyAccessUser) {
      problems.push("this route checks roles, which needs auth.verifyAccessUser: true (otherwise no role is ever loaded and every caller is refused).");
    }
    return problems;
  }

  /**
   * Checks the `hiddenFields` of a route. A `!` entry shows a field that is hidden by default, so it has to be spelled
   * clearly, it must not contradict a plain entry, and it cannot show an encrypted field (that is `decryptedFields`).
   * Showing a credential is allowed, but the stored hash then goes to everyone who may call the route, so it is logged.
   */
  private validateHiddenFields(collection: Collection, route: Route, where: string): string[] {
    const entries = route.config?.hiddenFields;
    if (entries === undefined) return [];
    if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string" || entry.replace(/^!/, "") === "")) {
      return ["'config.hiddenFields' must be an array of field names, and a name may start with '!', e.g. [\"_id\", \"!internalNotes\"]."];
    }

    const names = (specs: readonly string[] | undefined): string[] => (specs ?? []).map((spec) => parseFieldSpec(spec).name);
    const encrypted = new Set(collection.routes.flatMap((r) => names(r.encryptedFields)));
    const credentials = new Set<string>([
      ...CREDENTIAL_FIELDS,
      this.services.config.auth.fields.password,
      ...collection.routes.flatMap((r) => names(r.hashedFields)),
    ]);
    const hidden = new Set(entries.filter((entry) => !entry.startsWith("!")));

    const problems: string[] = [];
    for (const name of optedInFields(entries)) {
      if (hidden.has(name)) {
        problems.push(`'config.hiddenFields' lists both '${name}' and '!${name}'. Keep only one of them.`);
      } else if (encrypted.has(name)) {
        problems.push(`'!${name}' cannot show an encrypted field. List '${name}' in 'decryptedFields' to return it as plain text.`);
      } else if (credentials.has(name)) {
        this.services.logger.warn(
          `${where}: hiddenFields lists '!${name}', so the stored hash goes to everyone who may call this route. Use it on a route for administrators only, and only while you test.`,
        );
      }
    }
    return problems;
  }

  /**
   * Settings that only the built-in handlers act on. On a route with a handler of your own they would do nothing,
   * and a person who set `hashedFields` expects the value to be hashed, so each one is refused at start-up.
   */
  private validateCustomRoute(route: Route): string[] {
    const advice: Record<(typeof BUILT_IN_ONLY)[number], string> = {
      files: "the upload is read by the built-in create, update, addFile and updateFile handlers only",
      actions: "actions run around the built-in handlers only. Call your code from the handler instead",
      encryptedFields: "the built-in create and update handlers seal values. In your own handler, use ctx.services.transformer.encrypt",
      hashedFields: "the built-in create and update handlers hash values. In your own handler, use ctx.services.transformer.hash",
    };
    return BUILT_IN_ONLY.filter((key) => route[key] !== undefined).map(
      (key) => `'${key}' cannot be used when 'handler' is your own function: ${advice[key]}.`,
    );
  }

  /** Extra configuration checks. Return one message per problem. */
  protected validateRoute(_collection: Collection, _route: Route): string[] {
    return [];
  }

  register(router: Router, collection: Collection): void {
    const handlers = this.handlers();
    const problems: string[] = [];
    const compiled = this.services.compiler.compileValidations(collection.validations, collection.route);

    for (const original of collection.routes) {
      const where = `${original.method.toUpperCase()} /${collection.route}${original.path}`;
      const own = typeof original.handler === "function";
      const name = typeof original.handler === "string" ? original.handler : undefined;
      const handler = own ? original.handler as HandlerFn : name === undefined ? undefined : handlers[name];
      if (!handler) {
        problems.push(`${where}: handler '${String(original.handler)}' is not available for collections of type '${collection.type}'. Available: ${Object.keys(handlers).join(", ")}, or a function of your own.`);
        continue;
      }

      const route: Route = { ...original, auth: original.auth ?? this.defaultAuth(original) };

      if (typeof route.validation === "string" && !compiled.has(route.validation)) {
        problems.push(`${where}: validation '${route.validation}' is not defined in the collection's 'validations'.`);
        continue;
      }
      if (route.validation === true) {
        problems.push(`${where}: 'validation: true' is ambiguous - use the name of a validation group, or false.`);
        continue;
      }
      if (own) {
        problems.push(...this.validateCustomRoute(route).map((m) => `${where}: ${m}`));
      } else if (route.files?.length && !MULTIPART_HANDLERS.has(name!) && !FILE_CONFIG_HANDLERS.has(name!)) {
        problems.push(`${where}: 'files' is only supported on create, update, addFile, updateFile and deleteFile.`);
      }

      try {
        this.services.actions.assertValid(route.actions?.before, `${where} → actions.before`);
        this.services.actions.assertValid(route.actions?.after, `${where} → actions.after`);
      } catch (error) {
        problems.push((error as Error).message);
      }

      problems.push(...this.validateAccess(route).map((m) => `${where}: ${m}`));
      problems.push(...this.validateHiddenFields(collection, route, where).map((m) => `${where}: ${m}`));
      problems.push(...this.validateRoute(collection, route).map((m) => `${where}: ${m}`));

      const validator = typeof route.validation === "string" ? compiled.get(route.validation) : undefined;
      const repository = collection.model && this.services.data.has(collection.model)
        ? this.services.data.repository(collection.model)
        : undefined;
      const ctx = new RouteContext(this.services, collection, route, validator, repository);

      router[route.method](route.path, ...this.chain(route, handler, ctx));
    }

    if (problems.length > 0) {
      throw new ConfigurationError({
        message: `Invalid '${collection.route}' collection:\n - ${problems.join("\n - ")}`,
        code: ErrorCode.CONFIGURATION_ERROR,
        details: { problems },
      });
    }
  }

  private chain(route: Route, handler: HandlerFn, ctx: RouteContext): RequestHandler[] {
    const chain: RequestHandler[] = [];
    if (this.isSensitive(route)) chain.push(this.services.limiters.auth());
    chain.push(this.services.authenticator.require(route.auth ?? "authenticated", route.roles));
    if (route.files?.length && typeof route.handler === "string" && MULTIPART_HANDLERS.has(route.handler)) {
      chain.push(this.services.uploads.parser(route.files));
    }
    chain.push(async (req: Request, res: Response, next: NextFunction) => {
      // `await` covers a handler that is not async and one that throws before its first await.
      try {
        await handler(req, res, ctx);
      } catch (error) {
        next(error);
      }
    });
    return chain;
  }
}
