import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { accounts, dailyStreaks, loans, paymentRequestShares, seasonStandings, seasons } from "../src/db/schema.ts";
import { findLedgerDiscrepancies } from "../src/ledger.ts";
import { checkSeasonCanEnd } from "../src/season-end.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

let clock = new Date("2026-03-10T09:00:00+07:00");
let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.12.${Math.floor(++n / 250)}.${n % 250}`;
const PASSWORD = "a decent password";

type Player = { id: string; cookie: string; username: string };
const players: Record<string, Player> = {};
const p = (name: string): Player => players[name]!;

const idOf = async (username: string): Promise<string> => {
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return row!.id;
};
const seedPlayer = async (username: string, status: "active" | "frozen" | "pending" = "active"): Promise<Player> => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  return { id: await idOf(username), cookie: cookie!, username };
};

const startSeason = (startingBalance = 1000) =>
  env.request("/api/admin/seasons/start", { json: { reason: "go", startingBalance }, cookie: adminCookie });
const endSeason = (json: unknown = { reason: "Party is over" }, cookie = adminCookie) =>
  env.request("/api/admin/seasons/end", { json, cookie });
const send = (from: Player, to: string, amount: number) =>
  env.request("/api/transfers", { json: { kind: "transfer", to, amount }, cookie: from.cookie });
const balanceOf = async (who: Player): Promise<number> =>
  ((await (await env.request("/api/ledger/balance", { cookie: who.cookie })).json()) as { balance: number }).balance;
const claim = (who: Player) => env.request("/api/daily-reward/claim", { method: "POST", cookie: who.cookie });

type Standing = { rank: number; playerId: string; username: string; finalBalance: number };
type Archive = { season: { id: string; status: string; endedAt: string | null }; standings: Standing[] };
const standingsOf = async (seasonId: string, cookie = p("alice").cookie): Promise<Archive> => {
  const r = await env.request(`/api/seasons/${seasonId}/standings`, { cookie });
  expect(r.status).toBe(200);
  return (await r.json()) as Archive;
};

type AuditEvent = { kind: string; actor: { username: string } | null; subject: { username: string } | null; payload: Record<string, unknown>; reason: string | null };
const auditKinds = async (kind: string): Promise<AuditEvent[]> => {
  const r = await env.request(`/api/audit?kind=${kind}&limit=100`, { cookie: adminCookie });
  return ((await r.json()) as { events: AuditEvent[] }).events;
};

beforeAll(async () => {
  env = await createTestEnv({ now: () => clock });
  adminCookie = await env.loginAsAdmin();
  for (const name of ["alice", "bob", "carol", "dave"]) players[name] = await seedPlayer(name);
  players.frozen = await seedPlayer("frozen", "frozen");
  players.pending = await seedPlayer("pending", "pending");
  await env.seedAccount({ username: "boss", password: PASSWORD, role: "admin", status: "active" });
});
afterAll(() => env.dispose());

describe("ending a season: refusals", () => {
  test("nothing to end before a season starts", async () => {
    const r = await endSeason();
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "no_active_season" });
  });

  test("only an admin may end a season, and a Reason is required", async () => {
    expect((await startSeason()).status).toBe(200);
    expect((await endSeason({ reason: "x" }, p("alice").cookie)).status).toBe(403);
    expect((await env.request("/api/admin/seasons/end", { json: { reason: "x" } })).status).toBe(401);
    for (const reason of ["", "   "]) {
      const r = await endSeason({ reason });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: "reason_required" });
    }
    expect((await env.request("/api/seasons/current", { cookie: adminCookie }).then((r) => r.json())) as { season: { status: string } }).toMatchObject({
      season: { status: "active" },
    });
    expect(await balanceOf(p("alice"))).toBe(1000);
  });

  test("the open-challenge guard is a hook that allows ending for now", async () => {
    const [season] = await env.db.select().from(seasons).where(eq(seasons.status, "active"));
    expect(await env.db.transaction((tx) => checkSeasonCanEnd(tx, season!.id))).toEqual({ ok: true, value: undefined });
  });
});

describe("ending a season", () => {
  let seasonId: string;
  let streakBefore: (typeof dailyStreaks.$inferSelect)[];
  
  test("burns every balance, closes loans and requests, archives standings, keeps streaks", async () => {
    // Season 1 is running (from the previous describe). Make the balances uneven and open some contracts.
    expect((await claim(p("alice"))).status).toBe(200);
    expect((await claim(p("bob"))).status).toBe(200);
    expect((await send(p("alice"), "bob", 300)).status).toBe(200);
    const [season] = await env.db.select().from(seasons).where(eq(seasons.status, "active"));
    seasonId = season!.id;

    const active = (await (await env.request("/api/loans", { json: { borrower: "carol", principal: 100 }, cookie: p("dave").cookie })).json()) as { id: string };
    expect((await env.request(`/api/loans/${active.id}/sign`, { json: { username: "carol" }, cookie: p("carol").cookie })).status).toBe(200);
    const offered = (await (await env.request("/api/loans", { json: { borrower: "bob", principal: 50 }, cookie: p("dave").cookie })).json()) as { id: string };
    const request = (await (
      await env.request("/api/requests", { json: { payers: ["carol", "dave"], amount: 20, gameTag: "Poker" }, cookie: p("bob").cookie })
    ).json()) as { id: string };

    streakBefore = await env.db.select().from(dailyStreaks).orderBy(dailyStreaks.playerId);
    expect(streakBefore.length).toBe(2);
    const before = {
      alice: await balanceOf(p("alice")),
      bob: await balanceOf(p("bob")),
      carol: await balanceOf(p("carol")),
      dave: await balanceOf(p("dave")),
      frozen: await balanceOf(p("frozen")),
    };
    expect(before.alice).toBe(1000 + 100 - 300);
    expect(before.bob).toBe(1000 + 100 + 300);

    const ended = await endSeason({ reason: "  Party is over  " });
    expect(ended.status).toBe(200);
    const body = (await ended.json()) as { season: { id: string; status: string; endedAt: string }; burned: { players: number; chips: number } };
    expect(body.season).toMatchObject({ id: seasonId, status: "ended" });
    expect(body.season.endedAt).toBeTruthy();
    expect(body.burned).toEqual({ players: 4, chips: Object.values(before).reduce((a, b) => a + b, 0) });

    // Every balance is 0, the ledger is sound, and each burn is a season_reset with an audit event.
    for (const who of ["alice", "bob", "carol", "dave", "frozen"]) expect(await balanceOf(p(who))).toBe(0);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    const history = (await (await env.request("/api/ledger/history", { cookie: p("bob").cookie })).json()) as {
      entries: { kind: string; amount: number; reason: string | null; counterparties: string[] }[];
    };
    expect(history.entries[0]).toMatchObject({ kind: "season_reset", amount: -before.bob, reason: "Party is over", counterparties: ["burn"] });
    const resets = await auditKinds("chips.season_reset");
    expect(resets.length).toBe(4);
    expect(resets.every((e) => e.reason === "Party is over" && e.actor?.username === "admin")).toBe(true);

    // The Season is marked ended and the end is audited.
    const ends = await auditKinds("season.ended");
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ reason: "Party is over", payload: { players: 5, burned: body.burned.chips } });

    // Standings: rank, player, final balance.
    const archive = await standingsOf(seasonId);
    expect(archive.season).toMatchObject({ id: seasonId, status: "ended" });
    expect(archive.standings.map((s) => [s.rank, s.username, s.finalBalance])).toEqual([
      [1, "bob", 1400],
      [2, "carol", 1100],
      [3, "dave", 900],
      [4, "alice", 800],
      [5, "frozen", 0],
    ]);

    // Loans: active written off, offered cancelled. Requests: pending cancelled.
    const rows = await env.db.select().from(loans);
    expect(rows.find((l) => l.id === active.id)?.status).toBe("written_off");
    expect(rows.find((l) => l.id === offered.id)?.status).toBe("cancelled");
    expect(await auditKinds("loan.written_off")).toHaveLength(1);
    expect(await auditKinds("loan.cancelled")).toHaveLength(1);
    const shares = await env.db.select().from(paymentRequestShares);
    expect(shares.filter((s) => s.requestId === request.id).every((s) => s.status === "cancelled")).toBe(true);

    // Streaks are unchanged.
    expect(await env.db.select().from(dailyStreaks).orderBy(dailyStreaks.playerId)).toEqual(streakBefore);
  });

  test("chips cannot move after the end, and ending twice is refused", async () => {
    const r = await send(p("bob"), "alice", 1);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "no_active_season" });
    expect((await claim(p("alice"))).status).toBe(409);
    const again = await endSeason();
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "no_active_season" });
    expect(await env.db.select().from(seasonStandings).where(eq(seasonStandings.seasonId, seasonId))).toHaveLength(5);
  });

  test("the archive is read-only and listed with the seasons", async () => {
    await expect((async () => env.db.update(seasonStandings).set({ finalBalance: 1 }))()).rejects.toThrow();
    await expect((async () => env.db.delete(seasonStandings))()).rejects.toThrow();
    expect((await env.request(`/api/seasons/${crypto.randomUUID()}/standings`, { cookie: p("bob").cookie })).status).toBe(404);
    expect((await env.request("/api/seasons/not-a-uuid/standings", { cookie: p("bob").cookie })).status).toBe(404);
    expect((await env.request(`/api/seasons/${seasonId}/standings`)).status).toBe(401);
    const list = (await (await env.request("/api/seasons", { cookie: p("bob").cookie })).json()) as { seasons: { id: string; status: string }[] };
    expect(list.seasons.find((s) => s.id === seasonId)?.status).toBe("ended");
  });

  test("a new season mints the starting balance again and the streak keeps counting", async () => {
    clock = new Date("2026-03-11T09:00:00+07:00");
    expect((await startSeason(500)).status).toBe(200);
    expect(await balanceOf(p("alice"))).toBe(500);
    expect(await balanceOf(p("frozen"))).toBe(0);
    const r = await claim(p("alice"));
    expect(r.status).toBe(200);
    const [row] = await env.db.select().from(dailyStreaks).where(eq(dailyStreaks.playerId, p("alice").id));
    expect(row).toMatchObject({ streak: 2, lastClaimDay: "2026-03-11" });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});

describe("ending a season while chips move", () => {
  test("transfers, claims, loans and request payments racing the end either finish before it or are refused", async () => {
    // Season 2 (500 each) is running. Fire a mixed storm and end in the middle of it.
    const names = ["alice", "bob", "carol", "dave"];
    const loan = (await (await env.request("/api/loans", { json: { borrower: "bob", principal: 10 }, cookie: p("carol").cookie })).json()) as { id: string };
    const request = (await (
      await env.request("/api/requests", { json: { payers: ["dave"], amount: 5, gameTag: "Race" }, cookie: p("alice").cookie })
    ).json()) as { shares: { id: string }[] };

    const storm: Promise<Response>[] = [];
    for (let i = 0; i < 60; i++) {
      const from = names[i % 4]!;
      const to = names[(i + 1) % 4]!;
      storm.push(send(p(from), to, 1 + (i % 7)));
      if (i === 20) storm.push(endSeason({ reason: "Race" }));
      if (i === 10) storm.push(env.request(`/api/loans/${loan.id}/sign`, { json: { username: "bob" }, cookie: p("bob").cookie }));
      if (i === 25) storm.push(env.request(`/api/requests/shares/${request.shares[0]!.id}/pay`, { method: "POST", cookie: p("dave").cookie }));
    }
    const responses = await Promise.all(storm);
    const codes = responses.map((r) => r.status);
    // Never a server error; only success, or a refusal because the season ended.
    for (const response of responses) {
      if (response.status >= 500) throw new Error(`server error: ${await response.text()}`);
    }
    expect(codes.every((c) => c === 200 || c === 409)).toBe(true);
    expect(codes.filter((c) => c === 200).length).toBeGreaterThan(1);

    const [ended] = await env.db.select().from(seasons).where(eq(seasons.status, "ended")).orderBy(sql`ended_at desc`).limit(1);
    expect(ended!.endedAt).not.toBeNull();
    expect((await env.db.select().from(seasons).where(eq(seasons.status, "active")))).toHaveLength(0);

    // The ledger is balanced; every player balance is 0 after the end.
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    for (const name of names) expect(await balanceOf(p(name))).toBe(0);

    // Final standings equal each balance right before the burn: nothing slipped in between.
    const archive = await standingsOf(ended!.id);
    for (const s of archive.standings) {
      const [row] = await env.db.execute(sql`
        select coalesce(sum(e.amount), 0)::bigint as total
        from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
        where e.account = ${s.playerId} and t.kind <> 'season_reset'
          and t.season_id in (select id from seasons where started_at <= ${ended!.startedAt.toISOString()}::timestamptz)
      `);
      const [reset] = await env.db.execute(sql`
        select coalesce(-sum(e.amount), 0)::bigint as burned
        from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
        where e.account = ${s.playerId} and t.kind = 'season_reset' and t.season_id = ${ended!.id}
      `);
      expect(Number((reset as { burned: string }).burned)).toBe(s.finalBalance);
      expect(Number((row as { total: string }).total)).toBeGreaterThanOrEqual(s.finalBalance);
    }
    // No chip movement is stamped on an ended season after its end.
    const [late] = await env.db.execute(sql`
      select count(*)::int as c from ledger_transactions t join seasons s on s.id = t.season_id
      where s.status = 'ended' and t.created_at > s.ended_at
    `);
    expect((late as { c: number }).c).toBe(0);
  });
});
