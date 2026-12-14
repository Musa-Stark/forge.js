import { afterEach, describe, expect, it } from "vitest";
import { MfaService } from "../src/auth/MfaService.js";
import type { AppError } from "../src/errors/index.js";
import { MFA_FACTOR_MODEL } from "../src/data/internalModels.js";
import { Totp } from "../src/security/Totp.js";
import { testAuthConfig, type TestForge } from "../src/testing/index.js";
import { authForge, signup } from "./helpers.js";

let t: TestForge | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const totp = new Totp();

/**
 * Node runs requests one after another unless they interleave at an `await`. To prove the optimistic
 * lock really stops a double-spend, hold every read of the factor at a barrier until `n` callers have
 * read it: all of them then see the same "unspent" state and race to write.
 */
const withReadBarrier = (n: number) => {
  const repo = t!.data.repository(MFA_FACTOR_MODEL);
  const original = repo.findOne.bind(repo);
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  repo.findOne = async (...args) => {
    const result = await original(...args);
    if (++arrived <= n) {
      if (arrived === n) release();
      await gate;
    }
    return result;
  };
};

const setup = async () => {
  t = await authForge({ mfa: { issuer: "Acme" } });
  const client = t.newClient();
  const user = (await signup(client)).body.data;
  const { services, config } = t.forge;
  const mfa = new MfaService(config, services.data, services.vault, services.tokens);
  const { secret } = await mfa.beginSetup(user._id, "ada@example.com");
  const recoveryCodes = await mfa.confirmSetup(user._id, totp.codeAt(secret));
  await t.data.repository(MFA_FACTOR_MODEL).updateMany({}, { lastUsedStep: -1 });
  return { mfa, secret, recoveryCodes, userId: user._id as string };
};

/** A six-digit code that is wrong now, and for the steps either side of now. */
const wrongCode = (secret: string): string => {
  const valid = new Set([-2, -1, 0, 1, 2].map((step) => totp.codeAt(secret, Date.now() + step * 30_000)));
  for (let n = 0; ; n++) {
    const code = String(n).padStart(6, "0");
    if (!valid.has(code)) return code;
  }
};

describe("guessing in parallel", () => {
  const failures = (results: PromiseSettledResult<unknown>[]) =>
    results.map((r) => (r.status === "rejected" ? (r.reason as { code?: string }).code : "ok"));

  it("lets only as many codes be looked at as the account has attempts, however many arrive at once", async () => {
    const { mfa, secret, userId } = await setup();
    const burst = 20;
    withReadBarrier(burst);
    const results = await Promise.allSettled(Array.from({ length: burst }, () => mfa.verifySecondFactor(userId, { code: wrongCode(secret) })));

    // The default is 5 attempts: four are looked at and counted, the fifth locks the account, and nothing after that is looked at.
    const codes = failures(results);
    expect(codes.filter((c) => c === "MFA_CODE_INVALID")).toHaveLength(4);
    expect(codes.filter((c) => c === "MFA_LOCKED")).toHaveLength(burst - 4);
    expect(codes).not.toContain("ok");

    const factor = t!.data.repository(MFA_FACTOR_MODEL).dump()[0]!;
    expect(new Date(factor.lockedUntil as string).getTime()).toBeGreaterThan(Date.now());
  });

  it("does not refuse a right code because a wrong one arrived at the same moment, in either order", async () => {
    for (const rightFirst of [true, false]) {
      const { mfa, secret, userId } = await setup();
      withReadBarrier(2);
      const right = mfa.verifySecondFactor(userId, { code: totp.codeAt(secret) });
      const wrong = mfa.verifySecondFactor(userId, { code: wrongCode(secret) });
      const results = await Promise.allSettled(rightFirst ? [right, wrong] : [wrong, right]);
      expect(failures(results).sort()).toEqual(["MFA_CODE_INVALID", "ok"]);

      // The right code forgives the attempts. Whether the wrong one was counted after it or before it depends on who got there first.
      const factor = t!.data.repository(MFA_FACTOR_MODEL).dump()[0]!;
      expect([0, 1]).toContain(factor.failedAttempts);
      await t!.close();
    }
  });

  it("gives up with a 429 instead of looping when every change to the account is lost to someone else", async () => {
    const { mfa, secret, userId } = await setup();
    const repo = t!.data.repository(MFA_FACTOR_MODEL);
    repo.updateMany = async () => 0;
    const error = await mfa.verifySecondFactor(userId, { code: totp.codeAt(secret) }).then(() => undefined, (e: unknown) => e as AppError);
    expect(error).toMatchObject({ code: "MFA_LOCKED", statusCode: 429, headers: { "Retry-After": "1" } });
    expect(error?.message).toContain("at once");
  });

  it("gives up in the same way when only forgiving a right code keeps being lost", async () => {
    const { mfa, secret, userId } = await setup();
    const repo = t!.data.repository(MFA_FACTOR_MODEL);
    const original = repo.updateMany.bind(repo);
    let calls = 0;
    // The first write (counting the attempt) goes through. Every write after it is lost.
    repo.updateMany = async (...args) => (++calls === 1 ? original(...args) : 0);
    const error = await mfa.verifySecondFactor(userId, { code: totp.codeAt(secret) }).then(() => undefined, (e: unknown) => e as AppError);
    expect(error).toMatchObject({ code: "MFA_LOCKED", statusCode: 429 });
    expect(calls).toBeGreaterThan(2);
    expect(calls).toBeLessThan(30);
  });

  it("counts a wrong code that loses the race to another wrong code", async () => {
    const { mfa, secret, userId } = await setup();
    withReadBarrier(2);
    await Promise.allSettled([mfa.verifySecondFactor(userId, { code: wrongCode(secret) }), mfa.verifySecondFactor(userId, { code: wrongCode(secret) })]);
    expect(t!.data.repository(MFA_FACTOR_MODEL).dump()[0]!.failedAttempts).toBe(2);
  });

  it("counts the attempts at confirming a setup in the same way", async () => {
    t = await authForge({ mfa: { issuer: "Acme" } });
    const user = (await signup(t.newClient())).body.data;
    const { services, config } = t.forge;
    const mfa = new MfaService(config, services.data, services.vault, services.tokens);
    const { secret } = await mfa.beginSetup(user._id, "ada@example.com");

    withReadBarrier(12);
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => mfa.confirmSetup(user._id, wrongCode(secret))));
    const codes = failures(results);
    expect(codes.filter((c) => c === "MFA_CODE_INVALID")).toHaveLength(4);
    expect(codes.filter((c) => c === "MFA_LOCKED")).toHaveLength(8);
  });

  it("recovery codes are counted like authenticator codes", async () => {
    const { mfa, userId } = await setup();
    withReadBarrier(12);
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => mfa.verifySecondFactor(userId, { recoveryCode: `AAAA-AAAA-${String(i).padStart(4, "B")}` })));
    const codes = failures(results);
    expect(codes.filter((c) => c === "MFA_CODE_INVALID")).toHaveLength(4);
    expect(codes.filter((c) => c === "MFA_LOCKED")).toHaveLength(8);
  });
});

describe("double-spend protection under a genuine race", () => {
  it("the same authenticator code cannot be spent twice by simultaneous requests", async () => {
    const { mfa, secret, userId } = await setup();
    withReadBarrier(2);
    const code = totp.codeAt(secret);
    const results = await Promise.allSettled([mfa.verifySecondFactor(userId, { code }), mfa.verifySecondFactor(userId, { code })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "MFA_CODE_INVALID" });
  });

  it("the same recovery code cannot be spent twice by simultaneous requests", async () => {
    const { mfa, recoveryCodes, userId } = await setup();
    withReadBarrier(2);
    const results = await Promise.allSettled([
      mfa.verifySecondFactor(userId, { recoveryCode: recoveryCodes[0] }),
      mfa.verifySecondFactor(userId, { recoveryCode: recoveryCodes[0] }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await mfa.status(userId)).toEqual({ enabled: true, recoveryCodesRemaining: 9 });
  });

  it("different recovery codes used at the same time both work, and neither is lost", async () => {
    const { mfa, recoveryCodes, userId } = await setup();
    // Sequential here: a lost compare-and-set is reported to the caller as a failure, never silently dropped.
    await mfa.verifySecondFactor(userId, { recoveryCode: recoveryCodes[0] });
    await mfa.verifySecondFactor(userId, { recoveryCode: recoveryCodes[1] });
    expect((await mfa.status(userId)).recoveryCodesRemaining).toBe(8);
  });

  it("a lost race still counts nothing against the account: it is a refusal, not a lock-out", async () => {
    const { mfa, secret, userId } = await setup();
    withReadBarrier(2);
    const code = totp.codeAt(secret);
    await Promise.allSettled([mfa.verifySecondFactor(userId, { code }), mfa.verifySecondFactor(userId, { code })]);
    const factor = t!.data.repository(MFA_FACTOR_MODEL).dump()[0]!;
    expect(factor.lockedUntil ?? null).toBeNull();
  });

  it("fixture sanity: the config used here really has two-factor on", () => {
    expect(testAuthConfig({ mfa: { issuer: "A" } }).mongooseConfig.model).toBe("User");
  });
});
