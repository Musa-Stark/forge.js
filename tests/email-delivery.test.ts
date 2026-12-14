import { afterEach, describe, expect, it } from "vitest";
import { Logger, type LogSink } from "../src/index.js";
import type { TestForge } from "../src/testing/index.js";
import { authForge, signup } from "./helpers.js";

let t: TestForge;
afterEach(() => t?.close());

const capture = () => {
  const lines: Array<{ level: string; message: string; meta?: Record<string, unknown> | undefined }> = [];
  const sink: LogSink = { write: (level, message, meta) => void lines.push({ level, message, meta }) };
  return { lines, logger: new Logger("debug", sink) };
};

describe("forgot-password when the mail provider fails", () => {
  const forgot = (email: string) => t.newClient().post("/auth/forgot-password", { email });

  it("answers like it does for an unknown address, so a provider outage cannot tell registered addresses apart", async () => {
    const { lines, logger } = capture();
    t = await authForge({}, {}, { logger });
    await signup(t.client);
    t.email.sent.length = 0;

    t.email.failNext = true;
    const known = await forgot("ada@example.com");
    const unknown = await forgot("ghost@example.com");
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
    expect(t.email.sent).toHaveLength(0);

    // The failure is not lost: it goes to the log, without reaching the client.
    const failures = lines.filter((l) => l.level === "error" && l.message === "Could not send a password_reset code.");
    expect(failures).toHaveLength(1);
    expect(String(failures[0]!.meta?.error)).toContain("simulated provider failure");
    expect(JSON.stringify(known.body)).not.toContain("simulated provider failure");
  });

  it("lets the person ask again at once, because no code left the server", async () => {
    t = await authForge();
    await signup(t.client);
    t.email.sent.length = 0;

    t.email.failNext = true;
    expect((await forgot("ada@example.com")).status).toBe(200);
    expect((await forgot("ada@example.com")).status).toBe(200);
    expect(t.email.sent).toHaveLength(1);
    expect(t.email.lastCode("ada@example.com")).toMatch(/^\d{6}$/);
  });

  it("answers a resend of a reset code in the same way", async () => {
    t = await authForge({ otp: { resendCooldown: "0s" } });
    await signup(t.client);
    t.email.sent.length = 0;

    t.email.failNext = true;
    const res = await t.newClient().post("/auth/resend-otp", { email: "ada@example.com", purpose: "password_reset" });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe("If an account exists for this e-mail, a code has been sent.");
    expect(t.email.sent).toHaveLength(0);
  });

  it("still reports the failure to a person who signs up, because they typed the address themselves", async () => {
    t = await authForge({ signupMode: "otp", loginMode: "otp" });
    t.email.failNext = true;
    expect((await signup(t.client)).status).toBe(500);
  });
});

describe("an online app with an emailProvider of its own", () => {
  const online = { isOffline: false, mongoDBURI: "mongodb://unused.example" };

  it("sends sign-in codes without a Resend key", async () => {
    t = await authForge({ signupMode: "otp", loginMode: "otp" }, online);
    expect(t.forge.config.ownEmailProvider).toBe(true);
    expect(t.forge.config.resendAPIKey).toBeUndefined();

    const res = await signup(t.client);
    expect(res.status).toBe(200);
    expect(t.email.lastCode("ada@example.com")).toMatch(/^\d{6}$/);
  });

  it("sends the password reset code, and start-up has nothing to warn about", async () => {
    t = await authForge({}, online);
    expect(t.forge.config.warnings.join()).not.toMatch(/Password reset sends a code/);
    await signup(t.client);
    t.email.sent.length = 0;

    expect((await t.newClient().post("/auth/forgot-password", { email: "ada@example.com" })).status).toBe(200);
    expect(t.email.lastTo("ada@example.com")?.subject).toBe("Reset your password");
  });
});
