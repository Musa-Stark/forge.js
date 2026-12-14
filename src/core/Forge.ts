import compression from "compression";
import cookieParser from "cookie-parser";
import cors, { type CorsOptions } from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AccountModule } from "../account/AccountModule.js";
import { AdminModule } from "../admin/AdminModule.js";
import { AuthModule } from "../auth/AuthModule.js";
import { ForgeConfig } from "../config/ForgeConfig.js";
import type { ForgeOptions } from "../config/ForgeOptions.js";
import { CrudModule } from "../crud/CrudModule.js";
import { ConfigurationError, ErrorCode } from "../errors/index.js";
import { HealthModule } from "../health/HealthModule.js";
import { ErrorHandler } from "../http/middleware/ErrorHandler.js";
import { inputSanitizer } from "../http/middleware/InputSanitizer.js";
import { originGuard } from "../http/middleware/OriginGuard.js";
import { requestContext } from "../http/middleware/RequestContext.js";
import { requestLogger } from "../http/middleware/RequestLogger.js";
import { BannerPrinter } from "../terminal/BannerPrinter.js";
import type { Collection } from "../types/Collection.js";
import "../types/express.js";
import { BuiltinCollections } from "./BuiltinCollections.js";
import type { FeatureModule } from "./FeatureModule.js";
import type { Services } from "./Services.js";
import { ServiceFactory, type ForgeDependencies } from "./ServiceFactory.js";

const ROUTE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9/_-]*$/;

/**
 * Response headers that the framework sends for a client to read. A browser hides every header outside a short
 * built-in list from a page on another origin, so without this list `Retry-After` and the request id are invisible to a front end.
 */
const EXPOSED_HEADERS = ["Retry-After", "RateLimit", "RateLimit-Policy", "X-Request-Id"];

/**
 * The framework.
 *
 * ```ts
 * const forge = new Forge({ jwtSecret, mongoDBURI, collections: [...] });
 * await forge.start();
 * ```
 *
 * `build()` returns the configured Express app without opening any
 * connection, which is what you want in tests (`supertest`, `fetch`...).
 */
export class Forge {
  readonly config: ForgeConfig;
  readonly services: Services;
  readonly app: Express = express();

  private readonly modules = new Map<string, FeatureModule>();
  private readonly allCollections: Collection[];
  /** The collections that `builtinConfig` generated, to tell them from yours in error messages. */
  private readonly generated: ReadonlySet<Collection>;
  private server: Server | undefined;
  private built = false;
  private signalHandlers: Array<[NodeJS.Signals, () => void]> = [];

  constructor(options: ForgeOptions = {}, dependencies: ForgeDependencies = {}) {
    this.config = new ForgeConfig(options, {
      customEmailProvider: dependencies.emailProvider !== undefined,
      customStorageProviders: (dependencies.storageProviders ?? []).map((provider) => provider.name),
      customDataSource: dependencies.dataSource !== undefined,
    });
    this.services = new ServiceFactory().create(this.config, dependencies);

    for (const warning of this.config.warnings) this.services.logger.warn(warning);

    for (const module of [
      new CrudModule(this.services),
      new AuthModule(this.services),
      new AccountModule(this.services),
      new AdminModule(this.services),
      new HealthModule(this.services),
    ]) {
      this.modules.set(module.type, module);
    }

    const generated = new BuiltinCollections(this.config, this.services.compiler).build();
    this.generated = new Set(generated);
    this.allCollections = [...generated, ...this.config.collections];
    Forge.lastCreated = this;
  }

  /** The most recently created instance (used by the deprecated `startServer()` shortcut). */
  static lastCreated: Forge | undefined;

  /** Add a custom collection type, or replace a built-in module. */
  use(module: FeatureModule): this {
    if (this.built) throw new ConfigurationError({ message: "Call use() before build() / start()." });
    this.modules.set(module.type, module);
    return this;
  }

  get collections(): readonly Collection[] {
    return this.allCollections;
  }

  /** Assembles the middleware stack and mounts every collection. Safe to call more than once. */
  build(): Express {
    if (this.built) return this.app;
    const { app, config, services } = this;

    app.disable("x-powered-by");
    app.set("trust proxy", config.trustProxy);

    const errors = new ErrorHandler(config, services.logger);

    app.use(requestContext());
    app.use(helmet());
    app.use(cors(this.corsOptions()));
    if (config.logRequests) {
      app.use(requestLogger(services.logger));
    }
    app.use(compression());
    app.use(services.limiters.global());
    app.use(express.json({ limit: config.bodyLimit }));
    app.use(express.urlencoded({ extended: false, limit: config.bodyLimit }));
    app.use(cookieParser());
    app.use(inputSanitizer());
    app.use(originGuard(this.allowedOrigins()));

    this.mountCollections();

    app.use(errors.notFound());
    app.use(errors.handler());

    this.built = true;
    return app;
  }

  async start(): Promise<Server> {
    if (this.server) return this.server;
    this.build();

    await this.services.data.connect();

    // Express 5 hands listen errors (EADDRINUSE...) to this callback instead of throwing.
    const server = await new Promise<Server>((resolve, reject) => {
      const s = this.app.listen(this.config.port, (error?: Error) => (error ? reject(error) : resolve(s)));
    });
    this.server = server;

    if (this.config.logRequests) {
      new BannerPrinter(this.config).print(this.allCollections, "Connected", (server.address() as AddressInfo).port);
    }
    if (!this.config.isTest) this.installSignalHandlers();
    return server;
  }

  /** Stops accepting connections, waits for in-flight requests, then closes the database. */
  async stop(): Promise<void> {
    for (const [signal, handler] of this.signalHandlers) process.off(signal, handler);
    this.signalHandlers = [];

    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections?.();
      });
    }
    await this.services.data.disconnect();
  }

  /**
   * Express answers a request with the first route that matches, so a second declaration of the same method and path is
   * never reached: its `before` actions never run and its validation never applies. That is easy to do by accident
   * (`builtinConfig.account` plus your own account collection) and invisible at run time, so it stops the start-up.
   */
  private assertNoDuplicateRoutes(): void {
    const { apiPrefix } = this.config;
    const owners = new Map<string, string>();
    const clashes: string[] = [];

    for (const collection of this.allCollections) {
      const owner = this.generated.has(collection)
        ? `the built-in '${collection.route}' feature`
        : `your '${collection.route}' collection`;
      for (const route of collection.routes) {
        // A malformed route is reported by the module that registers it, with a better message than this check could give.
        if (typeof route.method !== "string" || typeof route.path !== "string") continue;
        const path = route.path.replace(/\/+$/, "");
        const key = `${route.method.toUpperCase()} ${apiPrefix}/${collection.route}${path}`;
        const first = owners.get(key);
        if (first === undefined) owners.set(key, owner);
        else clashes.push(`${key} is declared by ${first} and again by ${owner}`);
      }
    }

    if (clashes.length > 0) {
      throw new ConfigurationError({
        message: `The same route is declared twice, so the second declaration could never be reached:\n - ${clashes.join("\n - ")}`,
        code: ErrorCode.CONFIGURATION_ERROR,
        hint: "Declare each route once. A feature of builtinConfig (auth, account) already generates its routes: either set it to 'manual' or remove your own collection.",
        details: { problems: clashes },
      });
    }
  }

  /**
   * The public paths of the routes that read the refresh cookie: every route of an auth collection that uses the `refresh` or
   * the `logout` handler. The browser sends the cookie to these paths and to no others. `auth.cookie.refreshPath` replaces them.
   */
  private refreshCookieRoutes(): string[] {
    if (this.config.auth.cookie.refreshPath) return [];
    const refresh = new Set<string>();
    const logout = new Set<string>();
    for (const collection of this.allCollections) {
      if (collection.type !== "auth") continue;
      for (const route of collection.routes) {
        if (typeof route.path !== "string" || (route.handler !== "refresh" && route.handler !== "logout")) continue;
        const path = `/${this.config.apiPrefix}/${collection.route}/${route.path}`.replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1");
        if (/[:*{}()[\]?]/.test(path)) {
          throw new ConfigurationError({
            message: `The ${String(route.method).toUpperCase()} ${path} route reads the refresh cookie, but its path is a pattern, so the cookie cannot be limited to it.`,
            hint: "Give the refresh and logout routes fixed paths, or set builtinConfig.auth.cookie.refreshPath.",
            code: ErrorCode.CONFIGURATION_ERROR,
          });
        }
        (route.handler === "refresh" ? refresh : logout).add(path);
      }
    }
    // The refresh routes first, so the cookies are set in the order that the docs describe them.
    return [...new Set([...refresh, ...logout])];
  }

  private mountCollections(): void {
    const { config, services } = this;
    const seen = new Set<string>();

    for (const collection of this.allCollections) {
      if (!ROUTE_SEGMENT.test(collection.route)) {
        throw new ConfigurationError({
          message: `Invalid collection route '${collection.route}'. Use letters, digits, '-', '_' and '/'.`,
          code: ErrorCode.CONFIGURATION_ERROR,
        });
      }
    }
    this.assertNoDuplicateRoutes();

    // Prepare every collection first (registers models), then mount routes.
    for (const collection of this.allCollections) {
      this.moduleFor(collection).prepare(collection);
    }
    services.cookies.routeRefreshCookie(this.refreshCookieRoutes());

    for (const collection of this.allCollections) {
      const router = express.Router({ mergeParams: true });
      this.moduleFor(collection).register(router, collection);
      this.app.use(`${config.apiPrefix}/${collection.route}`, router);
      seen.add(collection.route);
    }
    services.logger.debug(`Mounted ${seen.size} collections under ${config.apiPrefix}.`);
  }

  private moduleFor(collection: Collection): FeatureModule {
    const module = this.modules.get(collection.type);
    if (!module) {
      throw new ConfigurationError({
        message: `Unknown collection type '${collection.type}' for '${collection.route}'.`,
        hint: `Known types: ${[...this.modules.keys()].join(", ")}. Add your own with forge.use(new MyModule(forge.services)).`,
      });
    }
    return module;
  }

  private corsOptions(): CorsOptions {
    const { config } = this;
    // A custom corsConfig is used as given, except that the headers above are exposed unless it sets `exposedHeaders` itself.
    if (config.corsConfig) return { ...config.corsConfig, exposedHeaders: config.corsConfig.exposedHeaders ?? [...EXPOSED_HEADERS] };
    const origins = config.frontendOrigins;
    // Without configured front-end origins, cross-origin browser access is not allowed.
    return origins.length > 0 ? { origin: [...origins], credentials: true, exposedHeaders: [...EXPOSED_HEADERS] } : { origin: false };
  }

  private allowedOrigins(): string[] {
    return [...this.config.trustedOrigins];
  }

  private installSignalHandlers(): void {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const handler = () => {
        this.services.logger.info(`${signal} received: shutting down.`);
        this.stop().then(
          () => process.exit(0),
          (error) => {
            this.services.logger.error("Shutdown failed.", { error: String(error) });
            process.exit(1);
          },
        );
      };
      process.once(signal, handler);
      this.signalHandlers.push([signal, handler]);
    }
  }
}
