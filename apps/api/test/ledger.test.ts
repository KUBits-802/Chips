import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { move, type LedgerAccount } from "@chips/core";
import { accounts } from "../src/db/schema.ts";
import { findLedgerDiscrepancies, postTransaction } from "../src/ledger.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let adminCookie: string;
let adminId: string;
let n = 0;
const nextIp = () => `10.5.${Math.floor(++n / 250)}.${n % 250}`;

const PASSWORD = "a decent password";

beforeAll(async () => {
  env = await createTestEnv();
  adminCookie = await env.loginAsAdmin();
  adminId = await idOf("admin");
});
afterAll(() => env.dispose());

const idOf = async (username: string): Promise<string> => {
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return row!.id;
};

const seedPlayer = async (username: string, status: "active" | "frozen" | "pending" = "active") => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  return { id: await idOf(username), cookie: cookie! };
};

const player = (id: string): LedgerAccount => ({ kind: "player", id });
const MINT: LedgerAccount = { kind: "mint" };

const startSeason = (json: unknown, cookie = adminCookie) =>
  env.request("/api/admin/seasons/start", { json, cookie });

type Balance = { balance: number | null; season: { id: string; startingBalance: number; status: string } | null };
const balanceOf = async (cookie: string): Promise<Balance> => {
  const response = await env.request("/api/ledger/balance", { cookie });
  expect(response.status).toBe(200);
  return response.json() as Promise<Balance>;
};

type HistoryEntry = { id: number; kind: string; amount: number; balanceAfter: number; counterparties: string[]; reason: string | null };
const history = async (cookie: string, query = ""): Promise<{ entries: HistoryEntry[]; nextBefore: number | null }> => {
  const response = await env.request(`/api/ledger/history${query}`, { cookie });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ entries: HistoryEntry[]; nextBefore: number | null }>;
};

type AuditEvent = { kind: string; actor: { username: string } | null; subject: { username: string } | null; seasonId: string | null };
const audit = async (query = ""): Promise<AuditEvent[]> => {
  const response = await env.request(`/api/audit${query}`, { cookie: adminCookie });
  expect(response.status).toBe(200);
  return ((await response.json()) as { events: AuditEvent[] }).events;
};

describe("before any season", () => {
  test("chips cannot move and the home data says there is no season", async () => {
    const alice = await seedPlayer("alice");
    expect(await balanceOf(alice.cookie)).toEqual({ balance: 0, season: null });
    const posted = await postTransaction(env.db, {
      kind: "admin_grant",
      actorId: adminId,
      reason: "early",
      entries: move(MINT, player(alice.id), 10),
    });
    expect(posted).toEqual({ ok: false, error: { kind: "no_active_season" } });
  });
});

describe("starting a season", () => {
  let aliceId: string;
  let bobId: string;
  let aliceCookie: string;
  let bobCookie: string;
  let seasonId: string;

  beforeAll(async () => {
    aliceId = await idOf("alice");
    aliceCookie = (await env.login("alice", PASSWORD, nextIp())).cookie!;
    const bob = await seedPlayer("bob");
    bobId = bob.id;
    bobCookie = bob.cookie;
    await seedPlayer("carol", "frozen");
    await seedPlayer("dave", "pending");
  });

  test("needs an admin and a Reason, and a positive starting balance", async () => {
    expect((await startSeason({ reason: "go" }, aliceCookie)).status).toBe(403);
    const noReason = await startSeason({ reason: "  " });
    expect(noReason.status).toBe(400);
    expect(await noReason.json()).toEqual({ error: "reason_required" });
    for (const startingBalance of [0, -5, 1.5]) {
      const bad = await startSeason({ reason: "go", startingBalance });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ error: "invalid_amount" });
    }
    expect((await balanceOf(aliceCookie)).season).toBeNull();
  });

  test("mints 1,000 by default to every active player, and only to them", async () => {
    const response = await startSeason({ reason: "Season one" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { season: { id: string; startingBalance: number; status: string }; minted: number };
    expect(body.season).toMatchObject({ status: "active", startingBalance: 1000 });
    expect(body.minted).toBe(2);
    seasonId = body.season.id;

    expect(await balanceOf(aliceCookie)).toMatchObject({ balance: 1000, season: { id: seasonId, startingBalance: 1000 } });
    expect((await balanceOf(bobCookie)).balance).toBe(1000);
    const carol = (await env.login("carol", PASSWORD, nextIp())).cookie!;
    const dave = (await env.login("dave", PASSWORD, nextIp())).cookie!;
    expect((await balanceOf(carol)).balance).toBe(0);
    // Pending players are not approved, so they cannot read the ledger yet.
    expect((await env.request("/api/ledger/balance", { cookie: dave })).status).toBe(403);
  });

  test("each player has one season_start entry in their history, with the Reason and Mint as counterparty", async () => {
    const { entries } = await history(aliceCookie);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "season_start", amount: 1000, balanceAfter: 1000, counterparties: ["mint"], reason: "Season one" });
  });

  test("the cached balances equal the sum of the entries, and every transaction balances", async () => {
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    const sumOfHistory = (await history(aliceCookie)).entries.reduce((total, e) => total + e.amount, 0);
    expect(sumOfHistory).toBe((await balanceOf(aliceCookie)).balance!);
  });

  test("there is one season_start audit event per player plus one season.started, all in the season", async () => {
    const events = await audit(`?season=${seasonId}&limit=100`);
    expect(events.filter((e) => e.kind === "chips.season_started")).toHaveLength(2);
    expect(events.filter((e) => e.kind === "season.started")).toHaveLength(1);
    expect(events.every((e) => e.seasonId === seasonId)).toBe(true);
    const aliceEvents = await audit(`?season=${seasonId}&player=alice`);
    expect(aliceEvents.map((e) => e.kind)).toEqual(["chips.season_started"]);
  });

  test("the audit log season filter excludes events from other seasons", async () => {
    expect(await audit("?season=00000000-0000-4000-8000-000000000000")).toEqual([]);
    expect((await audit("?kind=chips.season_started")).length).toBe(2);
  });

  test("a second season cannot start while one is active", async () => {
    const again = await startSeason({ reason: "again" });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "season_already_active" });
    expect((await balanceOf(aliceCookie)).balance).toBe(1000);
  });

  test("two admins starting at once create exactly one season", async () => {
    // Only one season may exist already, so a parallel pair on a fresh env proves the unique index, not the pre-check.
    const other = await createTestEnv();
    try {
      const cookie = await other.loginAsAdmin();
      const results = await Promise.all(
        [1, 2, 3].map(() => other.request("/api/admin/seasons/start", { json: { reason: "race" }, cookie })),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    } finally {
      await other.dispose();
    }
  });

  test("a player approved during the active season receives the starting balance", async () => {
    expect((await env.request("/api/auth/signup", { json: { username: "erin", password: PASSWORD }, ip: nextIp() })).status).toBe(200);
    const pending = (await (await env.request("/api/admin/signups", { cookie: adminCookie })).json()) as { id: string; username: string }[];
    const erin = pending.find((p) => p.username === "erin")!;
    const approved = await env.request(`/api/admin/signups/${erin.id}/approve`, { json: { reason: "friend" }, cookie: adminCookie });
    expect(approved.status).toBe(200);
    const erinCookie = (await env.login("erin", PASSWORD, nextIp())).cookie!;
    expect(await balanceOf(erinCookie)).toMatchObject({ balance: 1000 });
    expect((await history(erinCookie)).entries[0]).toMatchObject({ kind: "season_start", amount: 1000 });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("rejecting a signup mints nothing", async () => {
    await env.request("/api/auth/signup", { json: { username: "frank", password: PASSWORD }, ip: nextIp() });
    const pending = (await (await env.request("/api/admin/signups", { cookie: adminCookie })).json()) as { id: string; username: string }[];
    const frank = pending.find((p) => p.username === "frank")!;
    await env.request(`/api/admin/signups/${frank.id}/reject`, { json: { reason: "stranger" }, cookie: adminCookie });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    const total = await env.db.$client`select count(*)::int as n from ledger_entries where account = ${frank.id}`;
    expect(total[0]!.n).toBe(0);
  });

  test("admins hold no balance and have no history", async () => {
    expect(await balanceOf(adminCookie)).toMatchObject({ balance: null, season: { id: seasonId } });
    expect((await env.request("/api/ledger/history", { cookie: adminCookie })).status).toBe(403);
    const toAdmin = await postTransaction(env.db, {
      kind: "admin_grant",
      actorId: adminId,
      reason: "sneaky",
      entries: move(MINT, player(adminId), 5),
    });
    expect(toAdmin).toEqual({ ok: false, error: { kind: "unknown_account", account: adminId } });
  });

  test("the history needs a signed-in approved member", async () => {
    expect((await env.request("/api/ledger/history")).status).toBe(401);
    expect((await env.request("/api/ledger/balance")).status).toBe(401);
  });

  describe("postTransaction", () => {
    test("a transfer moves chips, updates both balances and records an audit event naming the receiver", async () => {
      const posted = await postTransaction(env.db, {
        kind: "transfer",
        actorId: aliceId,
        note: "  lunch ",
        entries: move(player(aliceId), player(bobId), 250),
      });
      expect(posted.ok && posted.value.balancesAfter).toEqual({ [aliceId]: 750, [bobId]: 1250 });
      expect((await balanceOf(aliceCookie)).balance).toBe(750);
      expect((await balanceOf(bobCookie)).balance).toBe(1250);
      const latest = (await audit("?kind=chips.transferred"))[0]!;
      expect(latest).toMatchObject({ actor: { username: "alice" }, subject: { username: "bob" } });
      expect((await history(aliceCookie)).entries[0]).toMatchObject({ kind: "transfer", amount: -250, balanceAfter: 750, counterparties: ["bob"] });
      expect((await history(bobCookie)).entries[0]).toMatchObject({ kind: "transfer", amount: 250, balanceAfter: 1250, counterparties: ["alice"] });
    });

    test("a transfer that would overdraw is refused and changes nothing", async () => {
      const before = await balanceOf(aliceCookie);
      const posted = await postTransaction(env.db, {
        kind: "transfer",
        actorId: aliceId,
        entries: move(player(aliceId), player(bobId), 751),
      });
      expect(posted).toEqual({
        ok: false,
        error: { kind: "would_go_negative", account: aliceId, balance: 750, change: -751 },
      });
      expect(await balanceOf(aliceCookie)).toEqual(before);
      expect((await history(aliceCookie)).entries).toHaveLength(2);
    });

    test("unbalanced entries are refused", async () => {
      const posted = await postTransaction(env.db, {
        kind: "transfer",
        actorId: aliceId,
        entries: [
          { account: player(aliceId), amount: -10 },
          { account: player(bobId), amount: 9 },
        ],
      });
      expect(posted).toEqual({ ok: false, error: { kind: "unbalanced", sum: -1 } });
    });

    test("concurrent spends never overdraw: 30 transfers of 100 from a balance of 750 succeed exactly 7 times", async () => {
      const results = await Promise.all(
        Array.from({ length: 30 }, () =>
          postTransaction(env.db, { kind: "transfer", actorId: aliceId, entries: move(player(aliceId), player(bobId), 100) }),
        ),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(7);
      expect(results.filter((r) => !r.ok && r.error.kind === "would_go_negative")).toHaveLength(23);
      expect((await balanceOf(aliceCookie)).balance).toBe(50);
      expect((await balanceOf(bobCookie)).balance).toBe(1950);
      expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    });

    test("opposite transfers in parallel do not deadlock and keep the total", async () => {
      const jobs = Array.from({ length: 40 }, (_, i) =>
        i % 2 === 0
          ? postTransaction(env.db, { kind: "transfer", actorId: aliceId, entries: move(player(aliceId), player(bobId), 1) })
          : postTransaction(env.db, { kind: "transfer", actorId: bobId, entries: move(player(bobId), player(aliceId), 1) }),
      );
      const results = await Promise.all(jobs);
      expect(results.every((r) => r.ok)).toBe(true);
      const total = (await balanceOf(aliceCookie)).balance! + (await balanceOf(bobCookie)).balance!;
      expect(total).toBe(2000);
      expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    });

    test("mint and burn go negative or positive, and escrow cannot be overdrawn", async () => {
      const grant = await postTransaction(env.db, {
        kind: "admin_grant",
        actorId: adminId,
        reason: "prize night",
        entries: move(MINT, player(aliceId), 500),
      });
      expect(grant.ok).toBe(true);
      const removal = await postTransaction(env.db, {
        kind: "admin_removal",
        actorId: adminId,
        reason: "house rule",
        entries: move(player(aliceId), { kind: "burn" }, 100),
      });
      expect(removal.ok && removal.value.balancesAfter.burn).toBe(100);
      const overdrawnEscrow = await postTransaction(env.db, {
        kind: "challenge_refund",
        actorId: adminId,
        entries: move({ kind: "escrow" }, player(aliceId), 1),
      });
      expect(overdrawnEscrow).toMatchObject({ ok: false, error: { kind: "would_go_negative", account: "escrow" } });
      expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    });

    test("a caller's own database transaction rolls the chips back with it", async () => {
      const before = (await balanceOf(aliceCookie)).balance;
      await expect(
        env.db.transaction(async (tx) => {
          const posted = await postTransaction(tx, {
            kind: "transfer",
            actorId: aliceId,
            entries: move(player(aliceId), player(bobId), 10),
          });
          expect(posted.ok).toBe(true);
          throw new Error("later step failed");
        }),
      ).rejects.toThrow("later step failed");
      expect((await balanceOf(aliceCookie)).balance).toBe(before);
      expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    });

    test("amounts above 32 bits survive the round trip exactly", async () => {
      const big = 5_000_000_000;
      const grant = await postTransaction(env.db, {
        kind: "admin_grant",
        actorId: adminId,
        reason: "whale",
        entries: move(MINT, player(bobId), big),
      });
      expect(grant.ok).toBe(true);
      const expected = (await balanceOf(bobCookie)).balance!;
      expect(expected).toBeGreaterThan(big);
      expect((await history(bobCookie)).entries[0]).toMatchObject({ amount: big, balanceAfter: expected });
      expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    });

    test("the ledger is append-only", async () => {
      const edit = async () => env.db.$client`update ledger_entries set amount = amount + 1`;
      await expect(edit()).rejects.toThrow("append-only");
      const remove = async () => env.db.$client`delete from ledger_transactions`;
      await expect(remove()).rejects.toThrow("append-only");
    });

    test("the database itself refuses a negative player balance", async () => {
      const bad = async () => env.db.$client`update ledger_balances set balance = -1 where account = ${aliceId}`;
      await expect(bad()).rejects.toThrow();
    });
  });

  test("history pages with a cursor, newest first, and the page sums reach the balance", async () => {
    const first = await history(bobCookie, "?limit=3");
    expect(first.entries).toHaveLength(3);
    expect(first.nextBefore).not.toBeNull();
    const rest: HistoryEntry[] = [];
    let cursor = first.nextBefore;
    while (cursor !== null) {
      const page = await history(bobCookie, `?limit=7&before=${cursor}`);
      rest.push(...page.entries);
      cursor = page.nextBefore;
    }
    const all = [...first.entries, ...rest];
    expect(all.map((e) => e.id)).toEqual([...all.map((e) => e.id)].sort((a, b) => b - a));
    expect(all.reduce((sum, e) => sum + e.amount, 0)).toBe((await balanceOf(bobCookie)).balance!);
  });
});
