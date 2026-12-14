import type { RequestHandler } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { ForgeConfig } from "../../config/ForgeConfig.js";
import { TooManyRequestsError } from "../../errors/index.js";
import type { Logger } from "../../utils/Logger.js";

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Builds the global and the stricter authentication rate limiters. */
export class RateLimiters {
  // One instance per scope: every credential endpoint must draw from the *same* per-IP budget,
  // otherwise an attacker would get a fresh allowance on each route.
  private globalLimiter: RequestHandler | undefined;
  private authLimiter: RequestHandler | undefined;

  constructor(
    private readonly config: ForgeConfig,
    private readonly logger: Logger,
  ) {}

  /** Limits every request from one IP. */
  global(): RequestHandler {
    return (this.globalLimiter ??= this.create(this.config.rateLimit.max, "global"));
  }

  /** Brute-force protection for sign-up, login, OTP and password-reset endpoints. */
  auth(): RequestHandler {
    return (this.authLimiter ??= this.create(this.config.rateLimit.authMax, "auth"));
  }

  private create(limit: number, scope: string): RequestHandler {
    const { window, message, store, passOnStoreError } = this.config.rateLimit;
    return rateLimit({
      windowMs: Math.max(1, window.toMs()),
      limit,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      passOnStoreError,
      // The messages of the library (a failing store, a misuse it detects) go to the log of the app.
      logger: {
        error: (error, note) => this.logger.error(note ?? "The rate limit store failed.", { cause: describe(error) }),
        warn: (warning) => this.logger.warn(describe(warning)),
      },
      // Both limiters draw from the one store the app was given. Their keys never meet (the key below starts with the
      // scope) and both use the same window, so the check that a store must not be shared has nothing to protect here.
      // Left on, it would log a ValidationError every time an app with a shared store starts.
      ...(store ? { store, validate: { unsharedStore: false } } : {}),
      // Separate counters per scope even when they share a store.
      // IPv6 clients are grouped by /56 so one user cannot dodge the limit by rotating addresses.
      keyGenerator: (req) => `${scope}:${ipKeyGenerator(req.ip ?? "unknown")}`,
      handler: (_req, _res, next) => next(new TooManyRequestsError({ message })),
    });
  }
}
