import type { Response } from "express";
import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collection, fields, type Collection, type Route } from "../src/index.js";
import { CookieWriter } from "../src/auth/CookieWriter.js";
import { ForgeConfig } from "../src/config/ForgeConfig.js";
import { ConfigurationError } from "../src/errors/index.js";
import { createTestForge, TEST_JWT_SECRET, type TestForge } from "../src/testing/index.js";
import { authForge, login, PASSWORD, signup } from "./helpers.js";

let t: TestForge;
afterEach(() => t?.close());

const REFRESH = "/api/v1/auth/refresh-token";
const LOGOUT = "/api/v1/auth/logout";

/** Every `Set-Cookie` line as `[name, path, isDeletion]`. */
const lines = (headers: string[]) =>
  headers.map((line) => {
    const name = line.slice(0, line.indexOf("="));
    const path = /Path=([^;]+)/i.exec(line)?.[1];
    return [name, path, /Expires=Thu, 01 Jan 1970/i.test(line)] as const;
  });

/** A route that tells what cookies the browser sent with it. */
const echo = (): Collection =>
  collection({
    type: "crud", route: "echo", model: "Echo",
    schema: { label: { type: String } } as never,
    routes: [
      {
        method: "get", path: "/", auth: "public",
        handler: (req, res, ctx) => ctx.services.responses.success(res, { message: "ok", data: Object.keys(req.cookies ?? {}).sort() }),
      },
    ],
  });

const boot = (auth: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  authForge(auth, { collections: [echo()], ...extra });

describe("the refresh cookie is sent only to the routes that read it", () => {
  it("is set at the refresh and the logout path by sign-up, and the access cookie at the root", async () => {
    t = await boot();
    const res = await signup(t.client);
    expect(lines(res.headers.getSetCookie())).toEqual([
      ["accessToken", "/", false],
      ["refreshToken", REFRESH, false],
      ["refreshToken", LOGOUT, false],
    ]);
  });

  it("is set the same way by a login and by a refresh", async () => {
    t = await boot();
    await signup(t.client);
    const loggedIn = await login(t.newClient());
    expect(lines(loggedIn.headers.getSetCookie()).map(([name, path]) => `${name} ${path}`)).toEqual([
      "accessToken /",
      `refreshToken ${REFRESH}`,
      `refreshToken ${LOGOUT}`,
    ]);

    const refreshed = await t.client.post("/auth/refresh-token");
    expect(refreshed.status).toBe(200);
    expect(lines(refreshed.headers.getSetCookie()).map(([name, path]) => `${name} ${path}`)).toEqual([
      "accessToken /",
      `refreshToken ${REFRESH}`,
      `refreshToken ${LOGOUT}`,
    ]);
  });

  it("does not travel with any other request", async () => {
    t = await boot();
    await signup(t.client);
    // The jar holds the refresh cookie, but a route elsewhere in the API never receives it.
    expect(t.client.cookies).toHaveProperty("refreshToken");
    expect((await t.client.get("/echo")).body.data).toEqual(["accessToken"]);
    expect((await t.client.get("/account/me")).status).toBe(200);
    expect((await t.client.get("/health")).status).toBe(200);
  });

  it("reaches the refresh route and the logout route", async () => {
    t = await boot();
    await signup(t.client);
    expect((await t.client.post("/auth/refresh-token")).status).toBe(200);
    // The rotated token replaced the cookie of both paths, so a logout that follows a refresh still finds the right one.
    const rotated = t.client.cookies.refreshToken!;
    const logout = await t.client.post("/auth/logout");
    expect(logout.status).toBe(200);
    expect(t.client.cookies).toEqual({});

    const replay = await t.newClient().post("/auth/refresh-token", { refreshToken: rotated });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("REFRESH_TOKEN_REVOKED");
  });

  it("is sent to the logout route, because logging out revokes the whole session with it", async () => {
    t = await boot();
    const { body } = await signup(t.client);
    await t.client.post("/auth/logout");
    const replay = await t.newClient().post("/auth/refresh-token", { refreshToken: body.refreshToken });
    expect(replay.body.code).toBe("REFRESH_TOKEN_REVOKED");
  });

  it("is cleared on every path that it was set for, and on the old general path", async () => {
    t = await boot();
    await signup(t.client);
    const res = await t.client.post("/auth/logout");
    expect(lines(res.headers.getSetCookie())).toEqual(
      expect.arrayContaining([
        ["accessToken", "/", true],
        ["refreshToken", REFRESH, true],
        ["refreshToken", LOGOUT, true],
        ["refreshToken", "/", true],
      ]),
    );
    expect(t.client.cookies).toEqual({});
  });

  it("is removed from a browser that signed in before it was limited to its routes", async () => {
    t = await boot();
    const { body } = await signup(t.client);
    // This browser holds a refresh cookie for the whole API, as the earlier versions set it.
    const old = t.newClient();
    old.setCookie("refreshToken", body.refreshToken);
    expect((await old.get("/echo")).body.data).toEqual(["refreshToken"]);

    expect((await old.post("/auth/logout")).status).toBe(200);
    expect(old.cookies).toEqual({});
    expect((await old.get("/echo")).body.data).toEqual([]);
  });

  it("follows the API version in the path", async () => {
    t = await boot({}, { apiVersion: 3 });
    const res = await signup(t.client);
    expect(lines(res.headers.getSetCookie()).map(([, path]) => path)).toEqual(["/", "/api/v3/auth/refresh-token", "/api/v3/auth/logout"]);
  });
});

describe("auth.cookie.refreshPath", () => {
  it("gives the refresh cookie one path of your own", async () => {
    t = await boot({ cookie: { refreshPath: "/api/v1/auth" } });
    const res = await signup(t.client);
    expect(lines(res.headers.getSetCookie())).toEqual([
      ["accessToken", "/", false],
      ["refreshToken", "/api/v1/auth", false],
    ]);
    // Still not sent anywhere else.
    expect((await t.client.get("/echo")).body.data).toEqual(["accessToken"]);
    expect((await t.client.post("/auth/refresh-token")).status).toBe(200);
  });

  it("is cleared again on logout, together with the old general path", async () => {
    t = await boot({ cookie: { refreshPath: "/api/v1/auth" } });
    await signup(t.client);
    const res = await t.client.post("/auth/logout");
    expect(res.status).toBe(200);
    expect(lines(res.headers.getSetCookie())).toEqual(
      expect.arrayContaining([["refreshToken", "/api/v1/auth", true], ["refreshToken", "/", true]]),
    );
    expect(t.client.cookies).toEqual({});
  });

  it("can name the root, which sends the cookie everywhere as before", async () => {
    t = await boot({ cookie: { refreshPath: "/" } });
    const res = await signup(t.client);
    expect(lines(res.headers.getSetCookie())).toEqual([
      ["accessToken", "/", false],
      ["refreshToken", "/", false],
    ]);
    expect((await t.client.get("/echo")).body.data).toEqual(["accessToken", "refreshToken"]);
  });

  it.each(["api", "/api v1", "/api;v1", ""])("is refused when it is %j", (refreshPath) => {
    const build = () =>
      new ForgeConfig({
        jwtSecret: TEST_JWT_SECRET,
        builtinConfig: { auth: { mode: "builtin", mongooseConfig: { model: "User", schema: { email: fields.email, password: fields.password } }, cookie: { refreshPath } } },
      });
    try {
      build();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).message).toMatch(/auth\.cookie\.refreshPath ".*" must start with "\/" and contain no spaces or semicolons, for example "\/api\/v1\/auth"\./);
      return;
    }
    throw new Error("expected a ConfigurationError");
  });
});

describe("an auth collection of your own", () => {
  const people = (routes: Route[]): Collection =>
    collection({
      type: "auth", route: "people", model: "Person",
      schema: { email: fields.email, password: fields.password } as never,
      validations: { register: { email: fields.email.zod!, password: fields.password.zod! } },
      routes: [{ method: "post", path: "/register", handler: "signup", validation: "register", mode: "credentials" }, ...routes],
    });

  const register = (client = t.client) => client.post("/people/register", { email: "a@b.co", password: PASSWORD });

  it("limits the cookie to its own routes, whatever they are called", async () => {
    t = await createTestForge({
      collections: [people([
        { method: "post", path: "/renew", handler: "refresh" },
        { method: "post", path: "/signout", handler: "logout" },
      ])],
    });
    const res = await register();
    expect(res.status).toBe(201);
    expect(lines(res.headers.getSetCookie())).toEqual([
      ["accessToken", "/", false],
      ["refreshToken", "/api/v1/people/renew", false],
      ["refreshToken", "/api/v1/people/signout", false],
    ]);
    expect((await t.client.post("/people/renew")).status).toBe(200);
    expect((await t.client.post("/people/signout")).status).toBe(200);
    expect(t.client.cookies).toEqual({});
  });

  it("uses the logout route alone when there is no refresh route", async () => {
    t = await createTestForge({ collections: [people([{ method: "post", path: "/signout", handler: "logout" }])] });
    const res = await register();
    expect(lines(res.headers.getSetCookie()).map(([name, path]) => `${name} ${path}`)).toEqual(["accessToken /", "refreshToken /api/v1/people/signout"]);
  });

  it("falls back to the path of the other cookies when no route reads the cookie", async () => {
    t = await createTestForge({ collections: [people([])] });
    const res = await register();
    expect(lines(res.headers.getSetCookie()).map(([name, path]) => `${name} ${path}`)).toEqual(["accessToken /", "refreshToken /"]);
  });

  it("collects the refresh and logout routes of every auth collection", async () => {
    const second = collection({
      type: "auth", route: "staff", model: "Staff",
      schema: { email: fields.email, password: fields.password } as never,
      validations: { register: { email: fields.email.zod!, password: fields.password.zod! } },
      routes: [
        { method: "post", path: "/register", handler: "signup", validation: "register", mode: "credentials" },
        { method: "post", path: "/refresh", handler: "refresh" },
      ],
    });
    t = await createTestForge({ collections: [people([{ method: "post", path: "/renew", handler: "refresh" }]), second] });
    const res = await register();
    expect(lines(res.headers.getSetCookie()).map(([, path]) => path)).toEqual(["/", "/api/v1/people/renew", "/api/v1/staff/refresh"]);
  });

  it("refuses a refresh route whose path is a pattern, and names the way out", async () => {
    const error = await createTestForge({ collections: [people([{ method: "post", path: "/:tenant/refresh", handler: "refresh" }])] }).then(
      () => undefined,
      (e: unknown) => e as ConfigurationError,
    );
    expect(error).toBeInstanceOf(ConfigurationError);
    expect(error!.message).toMatch(/The POST \/api\/v1\/people\/:tenant\/refresh route reads the refresh cookie, but its path is a pattern, so the cookie cannot be limited to it\./);
    expect(error!.hint).toMatch(/Give the refresh and logout routes fixed paths, or set builtinConfig\.auth\.cookie\.refreshPath\./);
  });

  it("accepts a pattern path when auth.cookie.refreshPath names the path", async () => {
    t = await createTestForge({
      builtinConfig: { auth: { mode: "manual", cookie: { refreshPath: "/api/v1/people" } } },
      collections: [people([{ method: "post", path: "/:tenant/refresh", handler: "refresh" }])],
    });
    const res = await register();
    expect(lines(res.headers.getSetCookie()).map(([, path]) => path)).toEqual(["/", "/api/v1/people"]);
  });
});

describe("CookieWriter", () => {
  const config = (cookie: Record<string, unknown> = {}) =>
    new ForgeConfig({
      jwtSecret: TEST_JWT_SECRET,
      builtinConfig: { auth: { mode: "builtin", mongooseConfig: { model: "User", schema: { email: fields.email, password: fields.password } }, cookie } },
    });
  const response = () => {
    const cookie = vi.fn();
    const clearCookie = vi.fn();
    return { res: { cookie, clearCookie } as unknown as Response, cookie, clearCookie };
  };
  /** The `Path` of each call for this cookie. `res.cookie(name, value, options)` has its options last, and so has `res.clearCookie(name, options)`. */
  const pathsOf = (mock: ReturnType<typeof vi.fn>, name: string) =>
    mock.mock.calls.filter(([n]) => n === name).map((call) => (call[call.length - 1] as { path: string }).path);

  it("uses the general path until it learns the routes", () => {
    const writer = new CookieWriter(config());
    expect(writer.refreshCookiePaths()).toEqual(["/"]);
    writer.routeRefreshCookie(["/api/v1/auth/refresh-token", "/api/v1/auth/logout"]);
    expect(writer.refreshCookiePaths()).toEqual(["/api/v1/auth/refresh-token", "/api/v1/auth/logout"]);
    writer.routeRefreshCookie([]);
    expect(writer.refreshCookiePaths()).toEqual(["/"]);
  });

  it("prefers auth.cookie.refreshPath to the paths of the routes", () => {
    const writer = new CookieWriter(config({ refreshPath: "/mine" }));
    writer.routeRefreshCookie(["/api/v1/auth/refresh-token"]);
    expect(writer.refreshCookiePaths()).toEqual(["/mine"]);
  });

  it("sets one refresh cookie for each path, and the access cookie once", () => {
    const writer = new CookieWriter(config());
    writer.routeRefreshCookie(["/a/refresh", "/a/logout"]);
    const { res, cookie } = response();
    writer.set(res, { accessToken: "AT", refreshToken: "RT" });
    expect(pathsOf(cookie, "accessToken")).toEqual(["/"]);
    expect(pathsOf(cookie, "refreshToken")).toEqual(["/a/refresh", "/a/logout"]);
    expect(cookie.mock.calls.every(([, , options]) => (options as { httpOnly: boolean }).httpOnly)).toBe(true);
  });

  it("sets only what it is given", () => {
    const writer = new CookieWriter(config());
    const { res, cookie } = response();
    writer.set(res, { accessToken: "AT" });
    expect(cookie.mock.calls.map(([name]) => name)).toEqual(["accessToken"]);
    writer.set(res, { refreshToken: "RT" });
    expect(cookie.mock.calls.map(([name]) => name)).toEqual(["accessToken", "refreshToken"]);
  });

  it("clears the access cookie, every refresh path and the general path, each one once", () => {
    const writer = new CookieWriter(config());
    writer.routeRefreshCookie(["/a/refresh", "/a/logout"]);
    const { res, clearCookie } = response();
    writer.clear(res);
    expect(pathsOf(clearCookie, "accessToken")).toEqual(["/"]);
    expect(pathsOf(clearCookie, "refreshToken")).toEqual(["/a/refresh", "/a/logout", "/"]);
  });

  it("does not clear the same path twice", () => {
    const writer = new CookieWriter(config({ refreshPath: "/" }));
    const { res, clearCookie } = response();
    writer.clear(res);
    expect(pathsOf(clearCookie, "refreshToken")).toEqual(["/"]);
  });

  it("keeps the other attributes the same on every cookie", () => {
    const writer = new CookieWriter(config({ domain: ".example.com", sameSite: "strict", secure: true }));
    writer.routeRefreshCookie(["/a/refresh", "/a/logout"]);
    const { res, cookie } = response();
    writer.set(res, { accessToken: "AT", refreshToken: "RT" });
    for (const [, , options] of cookie.mock.calls) {
      expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: "strict", domain: ".example.com" });
    }
  });
});

describe("the validation of the account routes does not depend on the cookie", () => {
  it("still lets a client that sends the refresh token in the body refresh without cookies", async () => {
    t = await boot();
    const { body } = await signup(t.client);
    const res = await t.newClient().post("/auth/refresh-token", { refreshToken: body.refreshToken });
    expect(res.status).toBe(200);
    expect(z.string().safeParse(res.body.refreshToken).success).toBe(true);
  });
});
