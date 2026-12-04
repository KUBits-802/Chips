import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { accounts, dailyClaims } from "../src/db/schema.ts";
import { findLedgerDiscrepancies } from "../src/ledger.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.8.${Math.floor(++n / 250)}.${n % 250}`;
const PASSWORD = "a decent password";

/** The app's "now". Tests move it around Bangkok midnight; nothing sleeps. */
let clock = new Date("2026-03-10T09:00:00+07:00");
const setNow = (iso: string) => {
  clock = new Date(iso);
};

beforeAll(async () => {
  env = await createTestEnv({ now: () => clock });
  adminCookie = await env.loginAsAdmin();
});
afterAll(() => env.dispose());

const idOf = async (username: string) => {
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return row!.id;
};

const seedPlayer = async (username: string, status: "active" | "frozen" = "active") => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  return { id: await idOf(username), cookie: cookie! };
};

const startSeason = () => env.request("/api/admin/seasons/start", { json: { reason: "go" }, cookie: adminCookie });
const claim = (cookie: string) => env.request("/api/daily-reward/claim", { method: "POST", cookie });
const status = async (cookie: string) =>
  (await (await env.request("/api/daily-reward", { cookie })).json()) as {
    config: { base: number; step: number; cap: number };
    status: { claimedToday: boolean; streak: number; nextAmount: number; nextStreakDay: number } | null;
  };
const balance = async (cookie: string) =>
  ((await (await env.request("/api/ledger/balance", { cookie })).json()) as { balance: number }).balance;

type Claimed = { amount: number; balance: number; status: { streak: number; nextAmount: number; claimedToday: boolean } };

describe("daily reward over HTTP", () => {
  test("claims are refused outside an active season, then work once one starts", async () => {
    const p = await seedPlayer("early");
    const refused = await claim(p.cookie);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "no_active_season" });
    expect((await status(p.cookie)).status?.claimedToday).toBe(false);

    expect((await startSeason()).status).toBe(200);
  });

  test("a claim mints the base reward from mint with an audit event, and shows the next amount", async () => {
    const p = await seedPlayer("ann");
    const before = await balance(p.cookie);
    const response = await claim(p.cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Claimed;
    expect(body.amount).toBe(100);
    expect(body.balance).toBe(before + 100);
    expect(body.status).toMatchObject({ streak: 1, nextAmount: 120, claimedToday: true });

    const history = (await (await env.request("/api/ledger/history", { cookie: p.cookie })).json()) as {
      entries: { kind: string; amount: number; counterparties: string[] }[];
    };
    expect(history.entries[0]).toMatchObject({ kind: "daily_reward", amount: 100 });

    const events = (await (await env.request("/api/audit?player=ann", { cookie: adminCookie })).json()) as {
      events: { kind: string; actor: { username: string } | null }[];
    };
    expect(events.events.some((e) => e.kind === "chips.daily_reward_claimed" && e.actor?.username === "ann")).toBe(true);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("a second claim the same Bangkok day is refused, up to 23:59", async () => {
    const p = await seedPlayer("bob");
    setNow("2026-03-10T00:00:00+07:00");
    expect((await claim(p.cookie)).status).toBe(200);
    setNow("2026-03-10T23:59:59+07:00");
    const again = await claim(p.cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "already_claimed" });
    expect(await balance(p.cookie)).toBe(100);
  });

  test("the streak grows across midnight, pays more, caps, and restarts after a missed day", async () => {
    const p = await seedPlayer("cat");
    const amounts: number[] = [];
    for (let day = 11; day <= 17; day++) {
      setNow(`2026-03-${day}T23:59:00+07:00`);
      amounts.push(((await (await claim(p.cookie)).json()) as Claimed).amount);
    }
    expect(amounts).toEqual([100, 120, 140, 160, 180, 200, 200]);
    expect((await status(p.cookie)).status).toMatchObject({ streak: 7, nextStreakDay: 8, nextAmount: 200, claimedToday: true });

    setNow("2026-03-19T09:00:00+07:00"); // skipped the 18th
    expect((await status(p.cookie)).status).toMatchObject({ streak: 0, nextAmount: 100, claimedToday: false });
    const restarted = (await (await claim(p.cookie)).json()) as Claimed;
    expect(restarted.amount).toBe(100);
    expect(restarted.status.streak).toBe(1);
  });

  test("two claims at the same moment: exactly one wins and chips move once", async () => {
    const p = await seedPlayer("dan");
    setNow("2026-04-01T10:00:00+07:00");
    const responses = await Promise.all(Array.from({ length: 8 }, () => claim(p.cookie)));
    const codes = responses.map((r) => r.status).sort();
    expect(codes).toEqual([200, 409, 409, 409, 409, 409, 409, 409]);
    expect(await balance(p.cookie)).toBe(100);
    const rows = await env.db.select().from(dailyClaims).where(eq(dailyClaims.playerId, p.id));
    expect(rows).toHaveLength(1);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("the database itself refuses a duplicate (player, day) row", async () => {
    const p = await seedPlayer("eve");
    setNow("2026-04-02T10:00:00+07:00");
    expect((await claim(p.cookie)).status).toBe(200);
    const [row] = await env.db.select().from(dailyClaims).where(eq(dailyClaims.playerId, p.id));
    const { id: _id, ...duplicate } = row!;
    await expect((async () => env.db.insert(dailyClaims).values(duplicate))()).rejects.toThrow();
  });

  test("a frozen player gets 403 account_frozen and no chips", async () => {
    const p = await seedPlayer("fay", "frozen");
    const response = await claim(p.cookie);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "account_frozen" });
    expect(await balance(p.cookie)).toBe(0);
  });

  test("an admin cannot claim, and signed-out requests get 401", async () => {
    expect((await claim(adminCookie)).status).toBe(403);
    expect((await env.request("/api/daily-reward/claim", { method: "POST" })).status).toBe(401);
    expect((await status(adminCookie)).status).toBeNull();
  });

  test("the streak carries over when a season ends and a new one starts", async () => {
    // Seasons have no end route yet (a later ticket); the streak lives in daily_streaks keyed by player only,
    // so simulate the gap by ending the season directly and starting another.
    const { seasons } = await import("../src/db/schema.ts");
    const p = await seedPlayer("gus");
    setNow("2026-05-01T10:00:00+07:00");
    await claim(p.cookie);
    setNow("2026-05-02T10:00:00+07:00");
    await claim(p.cookie);
    await env.db.update(seasons).set({ status: "ended", endedAt: new Date() }).where(eq(seasons.status, "active"));
    expect((await startSeason()).status).toBe(200);
    setNow("2026-05-03T10:00:00+07:00");
    const third = (await (await claim(p.cookie)).json()) as Claimed;
    expect(third.status.streak).toBe(3);
    expect(third.amount).toBe(140);
  });
});

describe("admin rate editor", () => {
  const rates = (json: unknown, cookie = adminCookie) => env.request("/api/admin/daily-reward/rates", { json, cookie });

  test("needs a reason, validates the rates, and is admin-only", async () => {
    const p = await seedPlayer("hal");
    expect((await rates({ base: 50, step: 10, cap: 100, reason: "  " })).status).toBe(400);
    const bad = await rates({ base: 50, step: 10, cap: 20, reason: "tune" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_config" });
    expect((await rates({ base: 50, step: 10, cap: 100, reason: "tune" }, p.cookie)).status).toBe(403);
    expect((await status(p.cookie)).config).toEqual({ base: 100, step: 20, cap: 200 });
  });

  test("a change is audited with its reason and applies to the next claim", async () => {
    const p = await seedPlayer("ivy");
    setNow("2026-06-01T10:00:00+07:00");
    expect(((await (await claim(p.cookie)).json()) as Claimed).amount).toBe(100);

    const changed = await rates({ base: 50, step: 25, cap: 120, reason: "Cheaper economy" });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ before: { base: 100, step: 20, cap: 200 }, after: { base: 50, step: 25, cap: 120 } });

    const events = (await (await env.request("/api/audit?kind=daily_reward.rate_changed", { cookie: p.cookie })).json()) as {
      events: { kind: string; reason: string; actor: { username: string }; payload: { after: unknown } }[];
    };
    expect(events.events[0]).toMatchObject({ kind: "daily_reward.rate_changed", reason: "Cheaper economy", actor: { username: "admin" } });
    expect(events.events[0]!.payload.after).toEqual({ base: 50, step: 25, cap: 120 });

    // Streak day 2 under the new rates: 50 + 25 = 75.
    setNow("2026-06-02T10:00:00+07:00");
    expect((await status(p.cookie)).status).toMatchObject({ nextStreakDay: 2, nextAmount: 75 });
    expect(((await (await claim(p.cookie)).json()) as Claimed).amount).toBe(75);
  });
});
