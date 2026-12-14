import type { Request, Response } from "express";
import { MAGIC_BINDING_COOKIE, OAUTH_STATE_COOKIE } from "../auth/CookieWriter.js";
import { Duration, type DurationType } from "../config/Duration.js";
import { COOKIE_DOMAIN, COOKIE_PATH, type ForgeConfig } from "../config/ForgeConfig.js";
import { ConfigurationError, ErrorCode } from "../errors/index.js";

/** What a name may contain: the characters of an RFC 6265 token. */
const COOKIE_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/** Browsers drop a cookie of more than about 4096 bytes, including its name and attributes. */
const MAX_COOKIE_BYTES = 4000;

export interface AppCookieOptions {
  /** How long the browser keeps the cookie: a duration such as `"7d"`, or milliseconds. Leave it out for a cookie that ends with the browser session. */
  maxAge?: DurationType | number | Duration;
  /** Keep the cookie away from scripts in the page. @default true */
  httpOnly?: boolean;
  /** Send the cookie over HTTPS only. @default the value of `auth.cookie.secure` */
  secure?: boolean;
  /** @default the value of `auth.cookie.sameSite` */
  sameSite?: "lax" | "strict" | "none";
  /** @default "/" */
  path?: string;
  /** @default the value of `auth.cookie.domain`, and none when that is not set */
  domain?: string;
}

/**
 * Cookies of your own (`ctx.cookies` in a handler). They start from the attributes of the session cookies, so the
 * same `secure`, `sameSite` and `domain` rules apply, and a handler cannot overwrite or clear a session cookie.
 */
export class AppCookies {
  constructor(private readonly config: ForgeConfig) {}

  /** The value of a cookie that the browser sent, or `undefined` when it did not send one. */
  get(req: Request, name: string): string | undefined {
    const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
    return typeof value === "string" ? value : undefined;
  }

  /** Sends a cookie to the browser. The value is encoded, so any text is safe. */
  set(res: Response, name: string, value: string, options: AppCookieOptions = {}): void {
    this.assertName(name);
    if (typeof value !== "string") {
      throw new ConfigurationError({ message: `The value of the cookie '${name}' must be a string, not ${typeof value}.`, code: ErrorCode.CONFIGURATION_ERROR });
    }
    if (name.length + encodeURIComponent(value).length > MAX_COOKIE_BYTES) {
      throw new ConfigurationError({
        message: `The cookie '${name}' is too large: browsers refuse a cookie of more than about 4000 bytes.`,
        hint: "Keep the value short, for example an id, and store the rest on the server.",
        code: ErrorCode.CONFIGURATION_ERROR,
      });
    }
    res.cookie(name, value, { ...this.attributes(options), ...this.lifetime(options) });
  }

  /** Asks the browser to delete a cookie. Pass the same `path` and `domain` that `set` used. */
  clear(res: Response, name: string, options: AppCookieOptions = {}): void {
    this.assertName(name);
    res.clearCookie(name, this.attributes(options));
  }

  private assertName(name: string): void {
    if (typeof name !== "string" || !COOKIE_NAME.test(name)) {
      throw new ConfigurationError({
        message: `'${String(name)}' is not a valid cookie name. Use letters, digits and the characters ! # $ % & ' * + . ^ _ \` | ~ -, up to 100 in all.`,
        code: ErrorCode.CONFIGURATION_ERROR,
      });
    }
    const { accessTokenName, refreshTokenName } = this.config.auth;
    if ([accessTokenName, refreshTokenName, OAUTH_STATE_COOKIE, MAGIC_BINDING_COOKIE].includes(name)) {
      throw new ConfigurationError({
        message: `The cookie '${name}' belongs to the sessions of StarkForge, so a handler cannot set or clear it.`,
        hint: "Choose another name for your cookie.",
        code: ErrorCode.CONFIGURATION_ERROR,
      });
    }
  }

  private attributes(options: AppCookieOptions) {
    const { cookie } = this.config.auth;
    const sameSite = options.sameSite ?? cookie.sameSite;
    const secure = options.secure ?? cookie.secure;
    const path = options.path ?? "/";
    const domain = options.domain ?? cookie.domain;

    if (sameSite === "none" && !secure) {
      throw new ConfigurationError({
        message: "A cookie with sameSite 'none' must also be secure: browsers refuse it over plain HTTP.",
        code: ErrorCode.CONFIGURATION_ERROR,
      });
    }
    if (!COOKIE_PATH.test(path)) {
      throw new ConfigurationError({ message: `The cookie path "${path}" must start with "/" and contain no spaces or semicolons.`, code: ErrorCode.CONFIGURATION_ERROR });
    }
    if (domain !== undefined && !COOKIE_DOMAIN.test(domain)) {
      throw new ConfigurationError({ message: `The cookie domain "${domain}" must be a host name such as "example.com".`, code: ErrorCode.CONFIGURATION_ERROR });
    }
    return { httpOnly: options.httpOnly ?? true, secure, sameSite, path, ...(domain ? { domain } : {}) };
  }

  private lifetime(options: AppCookieOptions): { maxAge?: number } {
    return options.maxAge === undefined ? {} : { maxAge: Duration.parse(options.maxAge).toMs() };
  }
}
