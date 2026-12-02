import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { accounts } from "../src/db/schema.ts";
import { allowWrite, WRITE_LIMIT_PER_WINDOW } from "../src/rate-limit.ts";
import { keysWithPrefix } from "../src/valkey.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

/**
 * The shared write-rate limiter (spec: rate limits on write endpoints). The unit-style test
 * walks `allowWrite` to its exact boundary; the flood test drives a real route past it and
 * expects 429 `too_many_attempts` while reads stay open.
 */
describe("the write-rate limiter", () => {
  let env: TestEnv;
  let playerCookie: string;
  let playerId: string;
  const PASSWORD = "a decent password";
  const USERNAME = "flooder";

  beforeAll(async () => {
    env = await createTestEnv();
    await env.seedAccount({ username: USERNAME, password: PASSWORD, role: "player", status: "active" });
    const { cookie } = await env.login(USERNAME, PASSWORD, "10.9.9.9");
    playerCookie = cookie!;
    const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, USERNAME));
    playerId = row!.id;
  });
  afterAll(() => env.dispose());

  test("at the boundary: exactly the limit passes, one more is refused, neighbours are unaffected", async () => {
    const keys = keysWithPrefix(env.prefix);
    const ip = "10.55.0.1";
    for (let i = 0; i < WRITE_LIMIT_PER_WINDOW; i += 1) {
      expect(await allowWrite(env.valkey, keys, ip, playerId)).toBe(true);
    }
    expect(await allowWrite(env.valkey, keys, ip, playerId)).toBe(false);
    // The budget is per (address, account): a different account behind the same address,
    // and the same account behind a different address, both still have room.
    expect(await allowWrite(env.valkey, keys, ip, "another-account")).toBe(true);
    expect(await allowWrite(env.valkey, keys, "10.55.0.2", playerId)).toBe(true);
  });

  test("flooding a write endpoint past the limit answers 429 too_many_attempts; reads still work", async () => {
    const json = { kind: "tip", to: "nobody-here", amount: 5 };
    let refused = 0;
    for (let i = 0; i < WRITE_LIMIT_PER_WINDOW + 5; i += 1) {
      const r = await env.request("/api/transfers", { json, cookie: playerCookie });
      if (r.status === 429) refused += 1;
      else expect([r.status, await r.json()]).toEqual([404, { error: "recipient_not_found" }]);
    }
    expect(refused).toBe(5); // the last 5 of the flood met the limit

    const oneMore = await env.request("/api/transfers", { json, cookie: playerCookie });
    expect([oneMore.status, await oneMore.json()]).toEqual([429, { error: "too_many_attempts" }]);

    // Reads are not charged to the write budget.
    const read = await env.request("/api/me", { cookie: playerCookie });
    expect(read.status).toBe(200);
  });
});
