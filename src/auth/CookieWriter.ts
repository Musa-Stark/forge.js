import type { Response } from "express";
import type { ForgeConfig } from "../config/ForgeConfig.js";
import type { SessionTokens } from "./SessionService.js";

export const OAUTH_STATE_COOKIE = "forge_oauth_state";
export const MAGIC_BINDING_COOKIE = "forge_magic_binding";

/** Sets and clears the HttpOnly session cookies with one consistent set of attributes. */
export class CookieWriter {
  /** The paths of the routes that read the refresh cookie. Forge sets them while it mounts the routes. */
  private refreshPaths: readonly string[] = [];

  constructor(private readonly config: ForgeConfig) {}

  /**
   * Limits the refresh cookie to the routes that read it, so the browser does not send it with every other request.
   * Forge calls this once, with the public path of every refresh and logout route.
   */
  routeRefreshCookie(paths: readonly string[]): void {
    this.refreshPaths = [...paths];
  }

  /**
   * The `Path` values of the refresh cookie: the one in `auth.cookie.refreshPath`, else the paths of the routes that read
   * it (one cookie for each, because a cookie has a single path), else the path of the other session cookies.
   */
  refreshCookiePaths(): string[] {
    const { cookie } = this.config.auth;
    if (cookie.refreshPath) return [cookie.refreshPath];
    return this.refreshPaths.length > 0 ? [...this.refreshPaths] : [cookie.path];
  }

  private base() {
    const { cookie } = this.config.auth;
    return {
      httpOnly: true,
      secure: cookie.secure,
      sameSite: cookie.sameSite,
      path: cookie.path,
      ...(cookie.domain ? { domain: cookie.domain } : {}),
    } as const;
  }

  set(res: Response, tokens: Partial<SessionTokens>): void {
    const { auth } = this.config;
    if (tokens.accessToken) {
      res.cookie(auth.accessTokenName, tokens.accessToken, { ...this.base(), maxAge: auth.accessTokenAge.toMs() });
    }
    if (tokens.refreshToken) {
      for (const path of this.refreshCookiePaths()) {
        res.cookie(auth.refreshTokenName, tokens.refreshToken, { ...this.base(), path, maxAge: auth.refreshTokenAge.toMs() });
      }
    }
  }

  /**
   * Holds the signed OAuth state during the provider round-trip. Always `SameSite=Lax`: the provider
   * sends the browser back with a top-level GET, which `Strict` would drop and `None` would over-share.
   */
  setOAuthState(res: Response, value: string, maxAgeMs: number): void {
    res.cookie(OAUTH_STATE_COOKIE, value, { ...this.base(), sameSite: "lax", maxAge: maxAgeMs });
  }

  /**
   * Ties a magic link to the browser that requested it. Uses the configured session-cookie attributes (not forced to
   * Lax) because the link is redeemed by a `fetch` from the front-end, which may be on another site.
   */
  setMagicBinding(res: Response, value: string, maxAgeMs: number): void {
    res.cookie(MAGIC_BINDING_COOKIE, value, { ...this.base(), maxAge: maxAgeMs });
  }

  clearMagicBinding(res: Response): void {
    res.clearCookie(MAGIC_BINDING_COOKIE, this.base());
  }

  clearOAuthState(res: Response): void {
    res.clearCookie(OAUTH_STATE_COOKIE, { ...this.base(), sameSite: "lax" });
  }

  clear(res: Response): void {
    res.clearCookie(this.config.auth.accessTokenName, this.base());
    // A browser that signed in before the refresh cookie was limited to its routes still holds one for the general path.
    const paths = new Set([...this.refreshCookiePaths(), this.config.auth.cookie.path]);
    for (const path of paths) res.clearCookie(this.config.auth.refreshTokenName, { ...this.base(), path });
  }
}
