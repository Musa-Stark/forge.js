import { afterEach, describe, expect, it } from "vitest";
import { REFRESH_TOKEN_MODEL } from "../src/data/internalModels.js";
import type { TestForge } from "../src/testing/index.js";
import { authForge, refreshTokenRows, signup } from "./helpers.js";

let t: TestForge | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

/**
 * Node runs requests one after another unless they interleave at an `await`. To prove the rotation really is
 * atomic, hold every read of the token record at a barrier until `n` callers have read it: all of them then see
 * the same "not yet rotated" state and race to retire it.
 */
const withReadBarrier = (n: number) => {
  const repo = t!.data.repository(REFRESH_TOKEN_MODEL);
  const original = repo.findById.bind(repo);
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  repo.findById = async (...args) => {
    const result = await original(...args);
    if (++arrived <= n) {
      if (arrived === n) release();
      await gate;
    }
    return result;
  };
};

describe("refresh token rotation under a genuine race", () => {
  it("two requests that carry the same refresh token cannot both rotate it", async () => {
    t = await authForge({ refreshReuseGracePeriod: "30s" });
    const { body } = await signup(t.client);
    const token = body.refreshToken as string;
    const { sessions } = t.forge.services;

    withReadBarrier(2);
    const results = await Promise.allSettled([sessions.refresh(token), sessions.refresh(token)]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "REFRESH_TOKEN_ROTATED", statusCode: 401 });
    // The original and exactly one replacement: the loser's replacement was removed again.
    expect(refreshTokenRows(t)).toHaveLength(2);
  });

  it("five simultaneous requests still produce a single replacement", async () => {
    t = await authForge({ refreshReuseGracePeriod: "30s" });
    const { body } = await signup(t.client);
    const token = body.refreshToken as string;
    const { sessions } = t.forge.services;

    withReadBarrier(5);
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => sessions.refresh(token)));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "REFRESH_TOKEN_ROTATED" });
    expect(refreshTokenRows(t)).toHaveLength(2);
  });

  it("the session survives the race: the winner's token still refreshes", async () => {
    t = await authForge({ refreshReuseGracePeriod: "30s" });
    const { body } = await signup(t.client);
    const token = body.refreshToken as string;
    const { sessions } = t.forge.services;

    withReadBarrier(2);
    const results = await Promise.allSettled([sessions.refresh(token), sessions.refresh(token)]);
    const won = results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ refreshToken?: string }>;

    const next = await sessions.refresh(won.value.refreshToken);
    expect(next.accessToken).toBeTypeOf("string");
  });

  it("a sign-out that lands between the read and the rotation is not undone", async () => {
    t = await authForge({ refreshReuseGracePeriod: "30s" });
    const { body } = await signup(t.client);
    const token = body.refreshToken as string;
    const { sessions } = t.forge.services;

    // Close the session after the refresh has read the token record but before it rotates it.
    const repo = t.data.repository(REFRESH_TOKEN_MODEL);
    const original = repo.findById.bind(repo);
    let armed = true;
    repo.findById = async (...args) => {
      const result = await original(...args);
      if (armed) {
        armed = false;
        await sessions.revoke(token);
      }
      return result;
    };

    await expect(sessions.refresh(token)).rejects.toMatchObject({ code: "REFRESH_TOKEN_REVOKED" });
    // Every row of the session stays closed: no usable replacement was left behind.
    expect(refreshTokenRows(t).filter((row) => !row.revokedAt)).toHaveLength(0);
  });
});
