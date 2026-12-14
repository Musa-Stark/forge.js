import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import type { DurationType } from "../src/config/Duration.js";
import { ForgeConfig } from "../src/config/ForgeConfig.js";
import { ConfigurationError } from "../src/errors/index.js";
import fields from "../src/fields/unified.fields.js";
import { AppCookies } from "../src/http/AppCookies.js";
import { TEST_JWT_SECRET } from "../src/testing/createTestForge.js";

const userSchema = { email: fields.email, password: fields.password };
const builtinAuth = (extra = {}) => ({
  auth: { mode: "builtin" as const, mongooseConfig: { model: "User", schema: userSchema }, ...extra },
});

const cookiesFor = (auth: Record<string, unknown> = {}) =>
  new AppCookies(new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth(auth) }));

const production = (auth: Record<string, unknown> = {}) =>
  new AppCookies(
    new ForgeConfig({
      ENV: "production", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET, resendAPIKey: "k",
      systemEmailSender: "A <a@b.co>", frontendURL: "https://app.example.com", builtinConfig: builtinAuth(auth),
    }),
  );

/** A response that records what the cookie helper hands to Express. */
const fakeResponse = () => {
  const cookie = vi.fn();
  const clearCookie = vi.fn();
  return { res: { cookie, clearCookie } as unknown as Response, cookie, clearCookie };
};

const refused = (fn: () => unknown): ConfigurationError => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    return error as ConfigurationError;
  }
  throw new Error("expected a ConfigurationError");
};

describe("AppCookies.set", () => {
  it("starts from the attributes of the session cookies", () => {
    const { res, cookie } = fakeResponse();
    cookiesFor().set(res, "theme", "dark");
    expect(cookie).toHaveBeenCalledWith("theme", "dark", { httpOnly: true, secure: false, sameSite: "lax", path: "/" });
  });

  it("takes secure, sameSite and the domain from auth.cookie", () => {
    const { res, cookie } = fakeResponse();
    cookiesFor({ cookie: { sameSite: "strict", secure: true, domain: ".example.com" } }).set(res, "theme", "dark");
    expect(cookie).toHaveBeenCalledWith("theme", "dark", { httpOnly: true, secure: true, sameSite: "strict", path: "/", domain: ".example.com" });
  });

  it("uses sameSite none and secure in production", () => {
    const { res, cookie } = fakeResponse();
    production().set(res, "theme", "dark");
    expect(cookie).toHaveBeenCalledWith("theme", "dark", { httpOnly: true, secure: true, sameSite: "none", path: "/" });
  });

  it("lets the call override every attribute", () => {
    const { res, cookie } = fakeResponse();
    cookiesFor().set(res, "cart", "1", { httpOnly: false, sameSite: "strict", path: "/shop", domain: "example.com", secure: true });
    expect(cookie).toHaveBeenCalledWith("cart", "1", { httpOnly: false, secure: true, sameSite: "strict", path: "/shop", domain: "example.com" });
  });

  it.each([
    ["a duration", "7d", 604_800_000],
    ["milliseconds", 1500, 1500],
    ["zero", 0, 0],
  ] as Array<[string, DurationType | number, number]>)("sets maxAge in milliseconds from %s", (_label, maxAge, ms) => {
    const { res, cookie } = fakeResponse();
    cookiesFor().set(res, "theme", "dark", { maxAge });
    expect(cookie.mock.calls[0]?.[2]).toMatchObject({ maxAge: ms });
  });

  it("leaves maxAge out when none is given, so the cookie ends with the browser session", () => {
    const { res, cookie } = fakeResponse();
    cookiesFor().set(res, "theme", "dark");
    expect(cookie.mock.calls[0]?.[2]).not.toHaveProperty("maxAge");
  });

  it("refuses a maxAge that is not a duration", () => {
    const { res } = fakeResponse();
    expect(() => cookiesFor().set(res, "theme", "dark", { maxAge: "soon" as never })).toThrow(ConfigurationError);
  });

  it("refuses sameSite none on a cookie that is not secure", () => {
    const { res, cookie } = fakeResponse();
    const error = refused(() => cookiesFor().set(res, "theme", "dark", { sameSite: "none" }));
    expect(error.message).toMatch(/sameSite 'none' must also be secure/);
    expect(cookie).not.toHaveBeenCalled();
    cookiesFor().set(res, "theme", "dark", { sameSite: "none", secure: true });
    expect(cookie).toHaveBeenCalledTimes(1);
  });

  it.each(["", "a b", "a=b", "a;b", "ünï", "x".repeat(101), "a,b"])("refuses the name %j", (name) => {
    const { res, cookie } = fakeResponse();
    const error = refused(() => cookiesFor().set(res, name, "v"));
    expect(error.message).toMatch(/is not a valid cookie name/);
    expect(cookie).not.toHaveBeenCalled();
  });

  it.each(["theme", "cart_id", "x-1", "a.b", "$id", "a".repeat(100)])("accepts the name %j", (name) => {
    const { res, cookie } = fakeResponse();
    cookiesFor().set(res, name, "v");
    expect(cookie).toHaveBeenCalledTimes(1);
  });

  it("refuses a value that is not text", () => {
    const { res } = fakeResponse();
    expect(refused(() => cookiesFor().set(res, "n", 5 as never)).message).toMatch(/must be a string, not number/);
  });

  it("refuses a cookie that browsers would drop for its size", () => {
    const { res, cookie } = fakeResponse();
    const error = refused(() => cookiesFor().set(res, "big", "x".repeat(4000)));
    expect(error.message).toMatch(/too large/);
    expect(error.hint).toMatch(/store the rest on the server/);
    expect(cookie).not.toHaveBeenCalled();
    cookiesFor().set(res, "fits", "x".repeat(3900));
    expect(cookie).toHaveBeenCalledTimes(1);
  });

  it("counts the encoded size of the value", () => {
    const { res } = fakeResponse();
    // "é" is two bytes in a cookie: "%C3%A9" is six characters.
    expect(() => cookiesFor().set(res, "big", "é".repeat(700))).toThrow(/too large/);
  });

  it.each(["shop", "/a b", "/a;b", ""])("refuses the path %j", (path) => {
    const { res } = fakeResponse();
    expect(refused(() => cookiesFor().set(res, "c", "v", { path })).message).toMatch(/must start with "\/" and contain no spaces or semicolons/);
  });

  it.each(["https://example.com", "example.com:3000", "exa mple.com", "-bad.com"])("refuses the domain %j", (domain) => {
    const { res } = fakeResponse();
    expect(refused(() => cookiesFor().set(res, "c", "v", { domain })).message).toMatch(/must be a host name/);
  });
});

describe("the cookies that StarkForge sets itself", () => {
  it.each(["accessToken", "refreshToken", "forge_oauth_state", "forge_magic_binding"])("cannot be set or cleared by your code: %s", (name) => {
    const { res, cookie, clearCookie } = fakeResponse();
    const cookies = cookiesFor();
    expect(refused(() => cookies.set(res, name, "x")).message).toMatch(/belongs to the sessions of StarkForge/);
    expect(refused(() => cookies.clear(res, name)).hint).toMatch(/Choose another name/);
    expect(cookie).not.toHaveBeenCalled();
    expect(clearCookie).not.toHaveBeenCalled();
  });

  it("follow the names in auth.accessTokenName and auth.refreshTokenName", () => {
    const { res, cookie } = fakeResponse();
    const cookies = cookiesFor({ accessTokenName: "sid", refreshTokenName: "rid" });
    expect(() => cookies.set(res, "sid", "x")).toThrow(/belongs to the sessions/);
    expect(() => cookies.set(res, "rid", "x")).toThrow(/belongs to the sessions/);
    // With other names configured, the default names are free for your own cookies.
    cookies.set(res, "accessToken", "mine");
    expect(cookie).toHaveBeenCalledTimes(1);
  });
});

describe("AppCookies.clear", () => {
  it("asks the browser to delete the cookie with the same attributes, but no lifetime", () => {
    const { res, clearCookie } = fakeResponse();
    cookiesFor({ cookie: { domain: ".example.com" } }).clear(res, "theme", { path: "/shop" });
    expect(clearCookie).toHaveBeenCalledWith("theme", { httpOnly: true, secure: false, sameSite: "lax", path: "/shop", domain: ".example.com" });
  });

  it("checks the name and the attributes like set does", () => {
    const { res } = fakeResponse();
    expect(() => cookiesFor().clear(res, "a b")).toThrow(/is not a valid cookie name/);
    expect(() => cookiesFor().clear(res, "c", { path: "x" })).toThrow(/must start with "\/"/);
  });
});

describe("AppCookies.get", () => {
  const request = (cookies: unknown) => ({ cookies }) as unknown as Request;

  it("returns the value that the browser sent", () => {
    expect(cookiesFor().get(request({ theme: "dark" }), "theme")).toBe("dark");
  });

  it("returns undefined when the cookie is missing, or when cookies were not parsed at all", () => {
    expect(cookiesFor().get(request({}), "theme")).toBeUndefined();
    expect(cookiesFor().get(request(undefined), "theme")).toBeUndefined();
  });

  it("returns undefined for a value that is not text (a cookie that starts with 'j:' is parsed as JSON)", () => {
    expect(cookiesFor().get(request({ prefs: { a: 1 } }), "prefs")).toBeUndefined();
    expect(cookiesFor().get(request({ prefs: false }), "prefs")).toBeUndefined();
  });

  it("does not look up names on the prototype", () => {
    expect(cookiesFor().get(request({}), "constructor")).toBeUndefined();
    expect(cookiesFor().get(request({}), "toString")).toBeUndefined();
  });
});
