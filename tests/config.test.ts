import { describe, expect, it } from "vitest";
import { Duration } from "../src/config/Duration.js";
import { ForgeConfig } from "../src/config/ForgeConfig.js";
import { ConfigurationError } from "../src/errors/index.js";
import fields from "../src/fields/unified.fields.js";
import { generateMasterKey } from "../src/security/CryptoVault.js";
import { TEST_JWT_SECRET } from "../src/testing/createTestForge.js";

const userSchema = { email: fields.email, password: fields.password };
const builtinAuth = (extra = {}) => ({
  auth: { mode: "builtin" as const, mongooseConfig: { model: "User", schema: userSchema }, ...extra },
});

const problemsOf = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    return (error as ConfigurationError).details?.problems as string[];
  }
  throw new Error("expected a ConfigurationError");
};

describe("Duration", () => {
  it.each([
    ["500ms", 500], ["30s", 30_000], ["15m", 900_000], ["1h", 3_600_000],
    ["7d", 604_800_000], ["2w", 1_209_600_000], ["1mo", 2_592_000_000], ["1y", 31_536_000_000], ["1.5h", 5_400_000],
  ])("parses %s", (text, ms) => expect(Duration.parse(text).toMs()).toBe(ms));

  it('treats "0s" as zero (1.x mapped it to one second)', () => {
    expect(Duration.parse("0s").toMs()).toBe(0);
    expect(Duration.parse("0s").isZero()).toBe(true);
  });

  it.each(["", "10", "m", "-5m", "5 minutes", "1x"])("rejects %j", (bad) => {
    expect(() => Duration.parse(bad)).toThrow(ConfigurationError);
  });

  it("accepts numbers and Durations, and computes dates", () => {
    expect(Duration.parse(1500).toSeconds()).toBe(1);
    const d = Duration.parse("1m");
    expect(Duration.parse(d)).toBe(d);
    expect(d.fromNow(1000).getTime()).toBe(61_000);
  });

  it("rejects negative or non-finite numbers", () => {
    expect(() => Duration.ofMs(-1)).toThrow();
    expect(() => Duration.ofMs(Number.NaN)).toThrow();
  });
});

describe("ForgeConfig", () => {
  it("applies sensible defaults", () => {
    const config = new ForgeConfig({ ENV: "test" });
    expect(config.apiPrefix).toBe("/api/v1");
    expect(config.port).toBe(5000);
    expect(config.rateLimit.max).toBe(100);
    expect(config.rateLimit.window.toMs()).toBe(900_000);
    expect(config.pagination).toEqual({ defaultSize: 50, maxSize: 100 });
    expect(config.adminRoles).toEqual(["admin"]);
    expect(config.protectedFields).toEqual(["role"]);
    expect(config.auth.accessTokenAge.toMs()).toBe(600_000);
    expect(config.auth.refreshTokenAge.toMs()).toBe(30 * 86_400_000);
  });

  it("is deeply immutable where it matters", () => {
    const config = new ForgeConfig({ ENV: "test" });
    expect(Object.isFrozen(config.adminRoles)).toBe(true);
    expect(Object.isFrozen(config.collections)).toBe(true);
  });

  it("uses a versioned prefix", () => {
    expect(new ForgeConfig({ apiVersion: 3 }).apiPrefix).toBe("/api/v3");
    expect(problemsOf(() => new ForgeConfig({ apiVersion: 0 }))).toEqual(["apiVersion must be a positive integer."]);
  });

  it("reports every problem at once instead of exiting the process", () => {
    const problems = problemsOf(() => new ForgeConfig({ port: 70000, ENV: "production", isOffline: true, maxReqLimit: -1 }));
    expect(problems.length).toBeGreaterThanOrEqual(3);
    expect(problems.join("\n")).toMatch(/port/);
    expect(problems.join("\n")).toMatch(/isOffline/);
    expect(problems.join("\n")).toMatch(/maxReqLimit/);
  });

  it("accepts only positive whole numbers for the upload limits", () => {
    expect(new ForgeConfig({ ENV: "test" }).upload).toEqual({ maxFileSize: 5 * 1024 * 1024, maxFiles: 10 });
    expect(new ForgeConfig({ ENV: "test", uploadMaxFileSize: 1, uploadMaxFiles: 1 }).upload).toEqual({ maxFileSize: 1, maxFiles: 1 });

    const size = "uploadMaxFileSize must be a positive whole number of bytes, for example 5 * 1024 * 1024.";
    for (const bad of [0, -1, 1000.5, Number.NaN, Number.POSITIVE_INFINITY, "5mb" as never]) {
      expect(problemsOf(() => new ForgeConfig({ ENV: "test", uploadMaxFileSize: bad }))).toEqual([size]);
    }
    const count = "uploadMaxFiles must be a positive whole number.";
    for (const bad of [0, -3, 2.5, Number.POSITIVE_INFINITY, "10" as never]) {
      expect(problemsOf(() => new ForgeConfig({ ENV: "test", uploadMaxFiles: bad }))).toEqual([count]);
    }
    expect(problemsOf(() => new ForgeConfig({ ENV: "test", uploadMaxFileSize: 0, uploadMaxFiles: 0 }))).toEqual([size, count]);
  });

  it("accepts a bodyLimit that is a size, and refuses text that the body parser would crash on or read as a tiny limit", () => {
    expect(new ForgeConfig({ ENV: "test" }).bodyLimit).toBe("100kb");
    for (const good of ["100kb", "1mb", "1 mb", "1MB", "512b", "0.5kb", "2gb"]) {
      expect(new ForgeConfig({ ENV: "test", bodyLimit: good }).bodyLimit).toBe(good);
    }
    const message = 'bodyLimit must be a size such as "100kb" or "1mb": a positive amount followed by b, kb, mb or gb.';
    for (const bad of ["abc", "", "0", "0kb", "-5kb", "1 megabyte", "1mb ", " 1mb", "1 kb kb", "kb", "1000", "1tb", 1024 as never]) {
      expect(problemsOf(() => new ForgeConfig({ ENV: "test", bodyLimit: bad }))).toEqual([message]);
    }
  });

  it("rejects a rateLimitPassOnStoreError that is not true or false", () => {
    expect(problemsOf(() => new ForgeConfig({ ENV: "test", rateLimitPassOnStoreError: "yes" as never }))).toEqual(["rateLimitPassOnStoreError must be true or false."]);
    expect(new ForgeConfig({ ENV: "test" }).rateLimit.passOnStoreError).toBe(false);
    expect(new ForgeConfig({ ENV: "test", rateLimitPassOnStoreError: true }).rateLimit.passOnStoreError).toBe(true);
  });

  it("requires a database URI when online, unless the app brings its own data source", () => {
    expect(problemsOf(() => new ForgeConfig({ isOffline: false }))).toContain(
      "mongoDBURI is required when isOffline is false, unless you pass your own dataSource to new Forge.",
    );
    expect(() => new ForgeConfig({ isOffline: false }, { customDataSource: true })).not.toThrow();
  });

  it("forbids offline mode in production (it prints OTP codes)", () => {
    expect(problemsOf(() => new ForgeConfig({ ENV: "production", isOffline: true, mongoDBURI: "x" })).join()).toMatch(/isOffline/);
  });

  describe("secrets", () => {
    it("requires a strong jwtSecret when authentication is used", () => {
      expect(problemsOf(() => new ForgeConfig({ builtinConfig: builtinAuth() })).join()).toMatch(/jwtSecret is required/);
      expect(problemsOf(() => new ForgeConfig({ jwtSecret: "short", builtinConfig: builtinAuth() })).join()).toMatch(/at least 32/);
      expect(() => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth() })).not.toThrow();
    });

    it("does not demand a jwtSecret when no auth is configured", () => {
      expect(() => new ForgeConfig({ ENV: "test" })).not.toThrow();
    });

    it("validates the master key length", async () => {
      expect(problemsOf(() => new ForgeConfig({ masterKey: "abc" })).join()).toMatch(/masterKey/);
      expect(() => new ForgeConfig({ masterKey: undefined })).not.toThrow();
      expect(() => new ForgeConfig({ masterKey: "A".repeat(43) + "=" })).not.toThrow();
      await expect(generateMasterKey()).resolves.toHaveLength(44);
    });
  });

  describe("auth", () => {
    it("requires mongooseConfig in builtin mode and the e-mail/password schema fields", () => {
      expect(problemsOf(() => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: { auth: { mode: "builtin" } } })).join()).toMatch(/mongooseConfig is required/);
      const noPassword = { auth: { mode: "builtin" as const, mongooseConfig: { model: "User", schema: { email: fields.email } } } };
      expect(problemsOf(() => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: noPassword })).join()).toMatch(/'password' field/);
    });

    it("rejects placeholder values copied from the docs", () => {
      const auth = builtinAuth({ fieldsObj: { email: "[your-email-field]" } });
      expect(problemsOf(() => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: auth })).join()).toMatch(/placeholder/);
    });

    it("rejects SameSite=None without secure cookies", () => {
      const auth = builtinAuth({ cookie: { sameSite: "none", secure: false } });
      expect(problemsOf(() => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: auth })).join()).toMatch(/sameSite 'none'/);
    });

    it("defaults cookies to Lax outside production and None+Secure in production", () => {
      const dev = new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth() });
      expect(dev.auth.cookie).toMatchObject({ sameSite: "lax", secure: false });
      const prod = new ForgeConfig({ ENV: "production", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET, resendAPIKey: "k", systemEmailSender: "A <a@b.co>", builtinConfig: builtinAuth() });
      expect(prod.auth.cookie).toMatchObject({ sameSite: "none", secure: true });
    });

    it("sets the cookie Domain from auth.cookie.domain", () => {
      const config = new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth({ cookie: { domain: ".example.com" } }) });
      expect(config.auth.cookie.domain).toBe(".example.com");
      expect(config.warnings.join()).not.toMatch(/deprecated/);
    });

    it("still honours the 1.x top-level `domain` option in production, with a deprecation warning", () => {
      const config = new ForgeConfig({ ENV: "production", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET, resendAPIKey: "k", systemEmailSender: "A <a@b.co>", domain: "example.com", builtinConfig: builtinAuth() });
      expect(config.auth.cookie.domain).toBe("example.com");
      expect(config.warnings.join()).toMatch(/domain is deprecated/);
    });

    it("ignores the 1.x `domain` outside production, like 1.x did, but warns", () => {
      const config = new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, domain: "example.com", builtinConfig: builtinAuth() });
      expect(config.auth.cookie.domain).toBeUndefined();
      expect(config.warnings.join()).toMatch(/only applies in production/);
    });

    it("lets auth.cookie.domain win over the legacy `domain`", () => {
      const config = new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, domain: "old.example.com", builtinConfig: builtinAuth({ cookie: { domain: "new.example.com" } }) });
      expect(config.auth.cookie.domain).toBe("new.example.com");
      expect(config.warnings.join()).not.toMatch(/domain is deprecated/);
    });

    it.each(["https://example.com", "example.com:3000", "example.com/path", "exa mple.com", "-bad.com", ""])("rejects the cookie domain %j", (domain) => {
      const auth = builtinAuth({ cookie: { domain } });
      expect(problemsOf(() => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: auth })).join()).toMatch(/auth\.cookie\.domain/);
    });

    it("requires e-mail credentials for OTP when online", () => {
      const problems = problemsOf(() => new ForgeConfig({ ENV: "development", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth() }));
      expect(problems.join()).toMatch(/resendAPIKey/);
      expect(problems.join()).toMatch(/systemEmailSender/);
    });

    it("validates OTP limits and parses OTP durations", () => {
      const cfg = new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth({ otp: { expiresIn: "2m", maxAttempts: 3 } }) });
      expect(cfg.auth.otp.expiresIn.toMs()).toBe(120_000);
      expect(cfg.auth.otp.maxAttempts).toBe(3);
      expect(problemsOf(() => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth({ otp: { maxAttempts: 0 } }) })).join()).toMatch(/maxAttempts/);
    });
  });

  it("falls back to a development sender only while offline", () => {
    expect(new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth() }).systemEmailSender).toBe("StarkForge Dev <dev@starkforge.test>");
    expect(new ForgeConfig({ systemEmailSender: "Acme <hello@acme.example>" }).systemEmailSender).toBe("Acme <hello@acme.example>");
    const online = { ENV: "development", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET, resendAPIKey: "re_test" };
    expect(problemsOf(() => new ForgeConfig({ ...online, builtinConfig: builtinAuth() })).join()).toMatch(/systemEmailSender is required/);
  });

  it("warns when SameSite=None cookies are used without any trusted front-end origin (the CSRF check would be off)", () => {
    const prod = {
      ENV: "production", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET,
      resendAPIKey: "k", systemEmailSender: "A <a@b.co>", builtinConfig: builtinAuth(),
    };
    const warned = (options: object) => new ForgeConfig({ ...prod, ...options }).warnings.join();
    expect(warned({})).toMatch(/frontendURL is not set/);
    expect(warned({ frontendURL: "https://app.acme.example" })).not.toMatch(/frontendURL is not set/);
    expect(warned({ frontendURLs: ["https://app.acme.example"] })).not.toMatch(/frontendURL is not set/);
    expect(warned({ corsConfig: { origin: "https://app.acme.example", credentials: true } })).not.toMatch(/frontendURL is not set/);
    expect(warned({ corsConfig: { origin: "*" } })).toMatch(/frontendURL is not set/);
    // Lax cookies are not sent with cross-site requests, so the default development setup has nothing to warn about.
    expect(new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth() }).warnings.join()).not.toMatch(/frontendURL is not set/);
    // No sign-in at all means no session cookies.
    expect(new ForgeConfig({ ENV: "production", isOffline: false, mongoDBURI: "x" }).warnings.join()).not.toMatch(/frontendURL is not set/);
  });

  it("keeps only the origin of each front-end address, once", () => {
    const config = new ForgeConfig({
      frontendURL: "HTTPS://App.Acme.example:443/dashboard/",
      frontendURLs: ["https://app.acme.example", "http://localhost:3000/", "https://admin.acme.example:8443/x?y=1#z"],
    });
    expect(config.frontendOrigins).toEqual(["https://app.acme.example", "http://localhost:3000", "https://admin.acme.example:8443"]);
    expect(config.trustedOrigins).toEqual(config.frontendOrigins);
  });

  it.each(["localhost:3000", "app.acme.example", "*", "ftp://files.acme.example", "/dashboard"])(
    "refuses the front-end address %s, which is not an http(s) address",
    (address) => {
      const problems = problemsOf(() => new ForgeConfig({ frontendURL: address }));
      expect(problems).toEqual([
        `frontendURL / frontendURLs: "${address}" is not an http(s) address. Write the origin of your front end with its scheme, such as "https://app.example.com".`,
      ]);
    },
  );

  it("names a bad entry of frontendURLs the same way and reports every problem at once", () => {
    const problems = problemsOf(() => new ForgeConfig({ port: 70000, frontendURLs: ["https://ok.example", "not a url"] }));
    expect(problems).toHaveLength(2);
    expect(problems[1]).toContain('"not a url" is not an http(s) address');
  });

  it("warns when protectedFields leaves out role, because anyone could then choose their own role", () => {
    const withRole = builtinAuth();
    withRole.auth.mongooseConfig.schema = { ...userSchema, role: fields.role } as never;
    const warning = /protectedFields does not list 'role'/;
    const warned = (options: object, builtinConfig: object = withRole) => new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig, ...options } as never).warnings.join();

    // Your own list replaces the default, so a list without role is the mistake.
    expect(warned({ protectedFields: ["plan"] })).toMatch(warning);
    expect(warned({ protectedFields: [] })).toMatch(warning);
    // The default list, or one that keeps role, is fine.
    expect(warned({})).not.toMatch(warning);
    expect(warned({ protectedFields: ["role", "plan"] })).not.toMatch(warning);
    // Without a role field in the user model there is nothing to protect.
    expect(warned({ protectedFields: ["plan"] }, builtinAuth())).not.toMatch(warning);
    // Without built-in sign-in there is no sign-up to abuse.
    expect(new ForgeConfig({ protectedFields: ["plan"] }).warnings.join()).not.toMatch(warning);
  });

  it("warns when an online app with password-only sign-in cannot send the password reset code", () => {
    const online = { ENV: "development", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET };
    const passwords = builtinAuth({ signupMode: "credentials", loginMode: "credentials" });
    expect(new ForgeConfig({ ...online, builtinConfig: passwords }).warnings.join()).toMatch(/Password reset sends a code by email/);
    expect(new ForgeConfig({ ...online, resendAPIKey: "re_test", systemEmailSender: "Acme <hello@acme.example>", builtinConfig: passwords }).warnings.join()).not.toMatch(/Password reset sends a code/);
    // Offline nothing is delivered anyway, so there is nothing to warn about.
    expect(new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: passwords }).warnings.join()).not.toMatch(/Password reset sends a code/);
  });

  it("warns when an online app sends email from a route but has no way to deliver it", () => {
    const online = { ENV: "development", isOffline: false, mongoDBURI: "x" };
    const emailAction = { type: "raw", rawBody: "<p>New message</p>", subject: "New message", to: "ops@acme.example", from: "Acme <hello@acme.example>" };
    const contact = {
      type: "crud" as const, route: "contact", model: "Contact", schema: {},
      routes: [{ method: "post" as const, path: "/", handler: "create" as const, auth: "public" as const, actions: { after: [{ emailAction }] } }],
    } as never;
    const warning = /Routes send email with an emailAction, but resendAPIKey is not set/;

    expect(new ForgeConfig({ ...online, collections: [contact] }).warnings.join()).toMatch(warning);
    // A Resend key, a provider of your own, or offline mode each make the warning unnecessary.
    expect(new ForgeConfig({ ...online, resendAPIKey: "re_test", collections: [contact] }).warnings.join()).not.toMatch(warning);
    expect(new ForgeConfig({ ...online, collections: [contact] }, { customEmailProvider: true }).warnings.join()).not.toMatch(warning);
    expect(new ForgeConfig({ collections: [contact] }).warnings.join()).not.toMatch(warning);
    // Without an emailAction there is nothing to warn about.
    expect(new ForgeConfig({ ...online }).warnings.join()).not.toMatch(warning);
  });

  it("needs no Resend key for e-mail codes and links when the app passes its own emailProvider", () => {
    const online = { ENV: "development", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET, systemEmailSender: "Acme <hello@acme.example>" };
    const otp = builtinAuth();
    expect(problemsOf(() => new ForgeConfig({ ...online, builtinConfig: otp })).join()).toMatch(/resendAPIKey is required for OTP authentication when isOffline is false, unless you pass your own emailProvider/);
    expect(() => new ForgeConfig({ ...online, builtinConfig: otp }, { customEmailProvider: true })).not.toThrow();
    expect(new ForgeConfig({ ...online, builtinConfig: otp }, { customEmailProvider: true }).ownEmailProvider).toBe(true);
    expect(new ForgeConfig({ ...online, resendAPIKey: "re_test", builtinConfig: otp }).ownEmailProvider).toBe(false);

    // The sender is still needed: it is the "from" of every message.
    const { systemEmailSender: _sender, ...withoutSender } = online;
    const missing = problemsOf(() => new ForgeConfig({ ...withoutSender, builtinConfig: otp }, { customEmailProvider: true })).join();
    expect(missing).toMatch(/systemEmailSender is required for OTP/);
    expect(missing).not.toMatch(/resendAPIKey/);

    const magic = builtinAuth({ signupMode: "credentials", loginMode: "credentials", magicLink: { url: "https://app.acme.example/magic" } });
    const withFrontEnd = { ...online, frontendURL: "https://app.acme.example" };
    expect(problemsOf(() => new ForgeConfig({ ...withFrontEnd, builtinConfig: magic })).join()).toMatch(/resendAPIKey is required for magic links when isOffline is false, unless you pass your own emailProvider/);
    expect(() => new ForgeConfig({ ...withFrontEnd, builtinConfig: magic }, { customEmailProvider: true })).not.toThrow();
  });

  it("does not warn about the password reset code when the app passes its own emailProvider and a sender", () => {
    const passwords = builtinAuth({ signupMode: "credentials", loginMode: "credentials" });
    const online = { ENV: "development", isOffline: false, mongoDBURI: "x", jwtSecret: TEST_JWT_SECRET, builtinConfig: passwords };
    const warning = /Password reset sends a code by email/;
    const withSender = { ...online, systemEmailSender: "Acme <hello@acme.example>" };

    expect(new ForgeConfig(online).warnings.join()).toMatch(/resendAPIKey and systemEmailSender are not both set/);
    expect(new ForgeConfig(withSender, { customEmailProvider: true }).warnings.join()).not.toMatch(warning);
    // The provider alone is not enough: without a sender the mail has no "from".
    expect(new ForgeConfig(online, { customEmailProvider: true }).warnings.join()).toMatch(/but systemEmailSender is not set/);
  });

  it("warns when an emailAction sends from 'system-email-sender' but systemEmailSender is not set", () => {
    const online = { ENV: "development", isOffline: false, mongoDBURI: "x", resendAPIKey: "re_test" };
    const sends = (path: string, from: string) =>
      ({
        method: "post" as const, path, handler: "create" as const, auth: "public" as const,
        actions: { after: [{ emailAction: { type: "raw", rawBody: "<p>Hi</p>", subject: "Hi", to: "ops@acme.example", from } }] },
      });
    const contact = (...routes: ReturnType<typeof sends>[]) => ({ type: "crud" as const, route: "contact", model: "Contact", schema: {}, routes }) as never;
    const warned = (options: object) => new ForgeConfig({ ...online, ...options } as never).warnings.join();
    const warning = /An emailAction on POST \/contact sends from "system-email-sender", but systemEmailSender is not set/;

    expect(warned({ collections: [contact(sends("/", "system-email-sender"))] })).toMatch(warning);
    // Each route is named once, and only the routes that use the system sender.
    const many = warned({ collections: [contact(sends("/", "system-email-sender"), sends("/vip", "system-email-sender"), sends("/other", "Acme <hello@acme.example>"))] });
    expect(many).toMatch(/An emailAction on POST \/contact, POST \/contact\/vip sends from "system-email-sender"/);
    expect(many).not.toMatch(/\/contact\/other/);

    expect(warned({ collections: [contact(sends("/", "system-email-sender"))], systemEmailSender: "Acme <hello@acme.example>" })).not.toMatch(warning);
    expect(warned({ collections: [contact(sends("/", "Acme <hello@acme.example>"))] })).not.toMatch(warning);
    // Offline there is a development sender, and nothing is delivered anyway.
    expect(new ForgeConfig({ collections: [contact(sends("/", "system-email-sender"))] }).warnings.join()).not.toMatch(warning);
  });

  it("validates the system e-mail sender format", () => {
    expect(problemsOf(() => new ForgeConfig({ systemEmailSender: "nope" })).join()).toMatch(/systemEmailSender/);
    expect(() => new ForgeConfig({ systemEmailSender: "Starklabs <noreply@starklabs.com>" })).not.toThrow();
  });

  it("requires Cloudinary credentials only when a route uploads files", () => {
    const withUpload = { type: "crud" as const, route: "p", model: "P", schema: {}, routes: [{ method: "post" as const, path: "/", handler: "create" as const, files: [{ paramField: "a", schemaField: "b" }] }] };
    expect(problemsOf(() => new ForgeConfig({ collections: [withUpload] })).join()).toMatch(/cloudinary/);
    expect(() => new ForgeConfig({ collections: [withUpload], cloudinaryAPIKey: "k", cloudinaryAPISecret: "s", cloudinaryCloudName: "c" })).not.toThrow();
  });

  it("requires a master key when a route encrypts or decrypts fields", async () => {
    const masterKey = await generateMasterKey();
    const withFields = (extra: Record<string, unknown>) => ({
      type: "crud" as const, route: "notes", model: "Note", schema: {},
      routes: [{ method: "post" as const, path: "/", handler: "create" as const, auth: "public" as const, ...extra }],
    });
    for (const extra of [{ encryptedFields: ["secret"] }, { decryptedFields: ["secret?"] }]) {
      expect(problemsOf(() => new ForgeConfig({ collections: [withFields(extra)] })).join()).toMatch(/masterKey is required because a route uses encryptedFields/);
      expect(() => new ForgeConfig({ collections: [withFields(extra)], masterKey })).not.toThrow();
    }
    expect(() => new ForgeConfig({ collections: [withFields({ encryptedFields: [] })] })).not.toThrow();
  });

  it("rejects an inconsistent page size", () => {
    expect(problemsOf(() => new ForgeConfig({ defaultPageSize: 500, maxPageSize: 100 })).join()).toMatch(/defaultPageSize/);
  });

  it("warns about unsafe CORS", () => {
    const config = new ForgeConfig({ corsConfig: { origin: "*", credentials: true } });
    expect(config.warnings.join()).toMatch(/unsafe/);
  });

  it("warns about a missing e-mail config only when real e-mail can go out", () => {
    const mention = /builtinConfig\.email/;
    const online = { ENV: "development", isOffline: false, mongoDBURI: "mongodb://db.example", jwtSecret: TEST_JWT_SECRET, resendAPIKey: "re_test", systemEmailSender: "Acme <hello@acme.example>" };
    const email = { companyName: "Acme", companyUrl: "https://acme.example", companyAddress: "1 Main St", supportEmail: "help@acme.example", unsubscribeUrl: "https://acme.example/unsubscribe" };

    // Nothing sends e-mail, or the app is offline (codes go to the console): no warning.
    expect(new ForgeConfig({}).warnings.join()).not.toMatch(mention);
    expect(new ForgeConfig({ ...online, collections: [] }).warnings.join()).not.toMatch(mention);
    expect(new ForgeConfig({ jwtSecret: TEST_JWT_SECRET, builtinConfig: builtinAuth() }).warnings.join()).not.toMatch(mention);

    // Online with built-in sign-in: warn until the placeholders are given.
    expect(new ForgeConfig({ ...online, builtinConfig: builtinAuth() }).warnings.join()).toMatch(mention);
    expect(new ForgeConfig({ ...online, builtinConfig: { ...builtinAuth(), email } }).warnings.join()).not.toMatch(mention);

    const notify = {
      type: "crud" as const, route: "orders", model: "Order", schema: {},
      routes: [{
        method: "post" as const, path: "/", handler: "create" as const, auth: "public" as const, validation: false,
        actions: { after: [{ emailAction: { from: "system-email-sender", to: "ada@example.com", type: "raw" as const, rawBody: "<p>Thanks</p>", subject: "Thanks" } }] },
      }],
    };
    expect(new ForgeConfig({ ...online, collections: [notify] }).warnings.join()).toMatch(mention);
  });

  it("warns when routes need sign-in but no authentication is configured", () => {
    const route = (auth?: "public" | "authenticated") => ({ method: "get" as const, path: "/", handler: "readAll" as const, ...(auth ? { auth } : {}) });
    const crud = (name: string, auth?: "public" | "authenticated") => ({ type: "crud" as const, route: name, model: "M", schema: {}, routes: [route(auth)] });
    const locked = new ForgeConfig({ collections: [crud("notes", "authenticated"), crud("tags"), crud("posts", "public")] });
    expect(locked.warnings.join()).toMatch(/Collections 'notes', 'tags' have routes that require sign-in/);
    expect(locked.warnings.join()).not.toMatch(/'posts'/);
    expect(new ForgeConfig({ collections: [crud("posts", "public")] }).warnings.join()).not.toMatch(/require sign-in/);
    const withAuth = new ForgeConfig({
      collections: [crud("notes")],
      jwtSecret: "x".repeat(40),
      builtinConfig: { auth: { mode: "builtin", mongooseConfig: { model: "User", schema: { email: fields.email, password: fields.password } } } },
    });
    expect(withAuth.warnings.join()).not.toMatch(/require sign-in/);
  });

  it("builds paths under the prefix", () => {
    expect(new ForgeConfig({}).path("/users/", "me")).toBe("/api/v1/users/me");
  });
});
