import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { accounts, challenges, dailyStreaks, seasons } from "../src/db/schema.ts";
import { getBalance } from "../src/ledger.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

/*
 * The Leaderboard, end to end: seeded players, real Transactions through the API, a settled
 * Challenge each, and the balance board read back after a flush of the run's Valkey keys.
 */

const START = new Date("2026-03-10T12:00:00Z");
let clock = START;
const HOUR = 60 * 60 * 1000;
const PASSWORD = "a decent password";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.20.${Math.floor(++n / 250)}.${n % 250}`;

type Player = { id: string; cookie: string; username: string };
const players: Record<string, Player> = {};
const p = (name: string): Player => players[name]!;

type BoardRow = { rank: number; playerId: string; username: string; score: number };
type BoardBody = { entries: BoardRow[]; error?: string };
type GameBoardBody = { season: { id: string } | null; overall: BoardRow[]; tags: { key: string; label: string; players: BoardRow[] }[]; error?: string };

const seedPlayer = async (username: string, status: "active" | "pending" | "rejected" = "active"): Promise<Player> => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return { id: row!.id, cookie: cookie!, username };
};

const send = async (who: Player, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> => {
  const r = await env.request("/api/transfers", { json: body, cookie: who.cookie });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

const balanceBoard = async (cookie: string, limit?: number): Promise<{ status: number; body: BoardBody }> => {
  const r = await env.request(`/api/leaderboard/balance${limit ? `?limit=${limit}` : ""}`, { cookie });
  return { status: r.status, body: (await r.json()) as BoardBody };
};

const gameBoard = async (cookie: string): Promise<{ status: number; body: GameBoardBody }> => {
  const r = await env.request("/api/leaderboard/game", { cookie });
  return { status: r.status, body: (await r.json()) as GameBoardBody };
};

const winBoard = async (cookie: string): Promise<{ status: number; body: BoardBody }> => {
  const r = await env.request("/api/leaderboard/challenges", { cookie });
  return { status: r.status, body: (await r.json()) as BoardBody };
};

const streaks = async (cookie: string): Promise<{ status: number; body: BoardBody }> => {
  const r = await env.request("/api/leaderboard/streaks", { cookie });
  return { status: r.status, body: (await r.json()) as BoardBody };
};

const abbreviated = (rows: BoardRow[]): [string, number, number][] => rows.map((r) => [r.username, r.rank, r.score]);

/** System accounts and Admins never appear: every member is a player id, and the names are only players'. */
const assertOnlyPlayers = (rows: BoardRow[]) => {
  for (const row of rows) {
    expect(UUID.test(row.playerId)).toBe(true);
    expect(["mint", "burn", "escrow", "admin", "boss", "penny", "rex"]).not.toContain(row.username);
  }
};

const dbBalanceOf = async (who: Player): Promise<number> => getBalance(env.db, who.id);

/** Delete every Valkey key of this run — a FLUSH of everything the app owns. */
const flushRunKeys = async (): Promise<void> => {
  let cursor = "0";
  do {
    const [next, keys] = (await env.valkey.send("SCAN", [cursor, "MATCH", `${env.prefix}*`, "COUNT", "200"])) as [
      string,
      string[],
    ];
    cursor = next;
    if (keys.length > 0) await env.valkey.send("DEL", keys);
  } while (cursor !== "0");
};

const relogin = async (who: Player): Promise<void> => {
  const { cookie } = await env.login(who.username, PASSWORD, nextIp());
  players[who.username] = { ...who, cookie: cookie! };
};

/** Create a Challenge through the admin route, then move the clock into its window. */
const createChallenge = async (input: { prize?: number; entryFee?: number } = {}): Promise<string> => {
  const r = await env.request("/api/admin/challenges", {
    json: {
      text: "type this exactly",
      prize: input.prize ?? 100,
      entryFee: input.entryFee ?? 0,
      opensAt: new Date(clock.getTime() + HOUR).toISOString(),
      closesAt: new Date(clock.getTime() + 2 * HOUR).toISOString(),
    },
    cookie: adminCookie,
  });
  expect(r.status).toBe(200);
  const id = ((await r.json()) as { id: string }).id;
  clock = new Date(clock.getTime() + HOUR + 60_000);
  return id;
};

const join = (who: Player, id: string) => env.request(`/api/challenges/${id}/join`, { method: "POST", cookie: who.cookie });

const attempt = async (who: Player, id: string, text: string): Promise<number> => {
  const durationMs = 60_000;
  const r = await env.request(`/api/challenges/${id}/attempt`, {
    json: {
      text,
      durationMs,
      keystrokes: Array.from(text).map((data, i) => ({
        at: Math.round((durationMs * i) / Math.max(Array.from(text).length, 1)),
        inputType: "insertText",
        data,
      })),
    },
    cookie: who.cookie,
  });
  return r.status;
};

/** Move the clock past a challenge's close and let a read settle it. */
const settle = async (id: string): Promise<string | null> => {
  const [row] = await env.db.select().from(challenges).where(eq(challenges.id, id));
  clock = new Date(row!.closesAt.getTime() + 1000);
  const r = await env.request("/api/challenges", { cookie: adminCookie });
  const seen = ((await r.json()) as { challenges: { id: string; status: string; winner: string | null }[] }).challenges.find((c) => c.id === id);
  expect(seen?.status).toBe("settled");
  return seen?.winner ?? null;
};

beforeAll(async () => {
  env = await createTestEnv({ now: () => clock });
  adminCookie = await env.loginAsAdmin();
  for (const name of ["alice", "bob", "carol", "dave"]) players[name] = await seedPlayer(name);
  players["penny"] = await seedPlayer("penny", "pending");
  players["rex"] = await seedPlayer("rex", "rejected");
  await env.seedAccount({ username: "boss", password: PASSWORD, role: "admin", status: "active" });
});

afterAll(() => env.dispose());

describe("the balance board", () => {
  test("before any season, every player stands at zero and only players appear", async () => {
    const { status, body } = await balanceBoard(adminCookie);
    expect(status).toBe(200);
    expect(body.entries.map((e) => e.username).sort()).toEqual(["alice", "bob", "carol", "dave"]);
    expect(body.entries.every((e) => e.score === 0 && e.rank === 1)).toBe(true);
    assertOnlyPlayers(body.entries);
  });

  test("an anonymous request is refused", async () => {
    const { status, body } = await balanceBoard("");
    expect([status, body.error]).toEqual([401, "unauthenticated"]);
  });

  test("a pending account is refused", async () => {
    const { status, body } = await balanceBoard(p("penny").cookie);
    expect([status, body.error]).toEqual([403, "not_approved"]);
  });

  test("a season starts and dave is frozen", async () => {
    const r = await env.request("/api/admin/seasons/start", { json: { reason: "test", startingBalance: 1000 }, cookie: adminCookie });
    expect(r.status).toBe(200);
    const frozen = await env.request(`/api/admin/accounts/${p("dave").id}/freeze`, { json: { reason: "lost his chips at the table" }, cookie: adminCookie });
    expect(frozen.status).toBe(200);
  });

  test("ranks players by Balance after game transfers, frozen players included, ties sharing a rank", async () => {
    expect((await send(p("alice"), { kind: "game", to: "bob", amount: 300, gameTag: "Poker" })).status).toBe(200);
    expect((await send(p("bob"), { kind: "game", to: "alice", amount: 100, gameTag: "POKER" })).status).toBe(200);
    expect((await send(p("carol"), { kind: "game", to: "alice", amount: 250, gameTag: "Kongkang" })).status).toBe(200);
    expect((await send(p("alice"), { kind: "transfer", to: "carol", amount: 50 })).status).toBe(200);

    const { body } = await balanceBoard(p("alice").cookie);
    // alice 1,000 · bob 1,200 · carol 800 · dave 1,000 (frozen)
    expect(abbreviated(body.entries)).toEqual([
      ["bob", 1, 1200],
      ["alice", 2, 1000],
      ["dave", 2, 1000],
      ["carol", 4, 800],
    ]);
    assertOnlyPlayers(body.entries);
  });

  test("matches Postgres while a challenge pot sits in Escrow", async () => {
    const id = await createChallenge({ prize: 100, entryFee: 10 });
    expect((await join(p("alice"), id)).status).toBe(200);
    expect((await join(p("bob"), id)).status).toBe(200);
    // escrow now holds 20 chips and must still be absent from the board.
    const { body } = await balanceBoard(p("alice").cookie);
    assertOnlyPlayers(body.entries);

    expect(await attempt(p("alice"), id, "type this exactly")).toBe(200);
    expect(await attempt(p("bob"), id, "typed wrongly")).toBe(200);
    expect(await settle(id)).toBe("alice");
    // alice 990 − 10 + 110 = 1,110 · bob 1,190
    const after = await balanceBoard(p("alice").cookie);
    expect(abbreviated(after.body.entries)).toEqual([
      ["bob", 1, 1190],
      ["alice", 2, 1110],
      ["dave", 3, 1000],
      ["carol", 4, 800],
    ]);
    for (const name of ["alice", "bob", "carol", "dave"]) {
      const row = after.body.entries.find((e) => e.username === name)!;
      expect(row.score).toBe(await dbBalanceOf(p(name)));
    }
  });
});

describe("the balance board after a Valkey flush", () => {
  test("is rebuilt correctly when every key of the run is gone", async () => {
    await flushRunKeys();
    // The flush also wiped every session: sign in again before reading.
    adminCookie = await env.loginAsAdmin();
    for (const name of ["alice", "bob", "carol"]) await relogin(p(name));
    const { status, body } = await balanceBoard(p("alice").cookie);
    expect(status).toBe(200);
    expect(abbreviated(body.entries)).toEqual([
      ["bob", 1, 1190],
      ["alice", 2, 1110],
      ["dave", 3, 1000],
      ["carol", 4, 800],
    ]);
  });

  test("heals when only the board's sorted set is deleted", async () => {
    await env.valkey.send("DEL", [`${env.prefix}leaderboard:balance`]);
    const { body } = await balanceBoard(p("alice").cookie);
    expect(abbreviated(body.entries)).toEqual([
      ["bob", 1, 1190],
      ["alice", 2, 1110],
      ["dave", 3, 1000],
      ["carol", 4, 800],
    ]);
  });

  test("heals when only the names hash is deleted", async () => {
    await env.valkey.send("DEL", [`${env.prefix}leaderboard:balance:names`]);
    const { body } = await balanceBoard(p("alice").cookie);
    // The rebuild brings the names back, so the rows are whole again.
    expect(abbreviated(body.entries)).toEqual([
      ["bob", 1, 1190],
      ["alice", 2, 1110],
      ["dave", 3, 1000],
      ["carol", 4, 800],
    ]);
  });

  test("picks up transactions that happen after a flush", async () => {
    expect((await send(p("alice"), { kind: "transfer", to: "carol", amount: 1 })).status).toBe(200);
    const { body } = await balanceBoard(p("alice").cookie);
    // alice 1,109 · carol 801
    expect(abbreviated(body.entries)).toEqual([
      ["bob", 1, 1190],
      ["alice", 2, 1109],
      ["dave", 3, 1000],
      ["carol", 4, 801],
    ]);
  });

  test("cuts to the requested limit after ranking", async () => {
    const { body } = await balanceBoard(p("alice").cookie, 2);
    expect(body.entries.map((e) => [e.username, e.rank])).toEqual([
      ["bob", 1],
      ["alice", 2],
    ]);
  });
});

describe("game winnings", () => {
  test("nets received minus sent, overall and per tag, grouping case-insensitively", async () => {
    const { status, body } = await gameBoard(p("alice").cookie);
    expect(status).toBe(200);
    expect(body.season).not.toBeNull();

    // alice +100 +250 −300 = +50 · bob +300 −100 = +200 · carol −250 · dave did not play
    expect(abbreviated(body.overall)).toEqual([
      ["bob", 1, 200],
      ["alice", 2, 50],
      ["carol", 3, -250],
    ]);
    assertOnlyPlayers(body.overall);

    expect(body.tags.map((t) => t.key)).toEqual(["kongkang", "poker"]);
    expect(abbreviated(body.tags[0]!.players)).toEqual([
      ["alice", 1, 250],
      ["carol", 2, -250],
    ]);
    expect(abbreviated(body.tags[1]!.players)).toEqual([
      ["bob", 1, 200],
      ["alice", 2, -200],
    ]);
  });

  test("labels each tag with its most recent typing", async () => {
    const { body } = await gameBoard(p("alice").cookie);
    expect(body.tags.map((t) => [t.key, t.label])).toEqual([
      ["kongkang", "Kongkang"],
      ["poker", "POKER"],
    ]);
  });

  test("an admin may read the board too", async () => {
    const boss = await env.login("boss", PASSWORD, nextIp());
    expect((await gameBoard(boss.cookie!)).status).toBe(200);
  });
});

describe("challenge wins", () => {
  test("counts settled wins of the season, ties sharing the first rank", async () => {
    // alice already won challenge A (fee 10, prize 100). Bob wins a free-entry one.
    const id = await createChallenge({ prize: 50, entryFee: 0 });
    expect((await join(p("bob"), id)).status).toBe(200);
    expect((await join(p("carol"), id)).status).toBe(200);
    expect(await attempt(p("bob"), id, "type this exactly")).toBe(200);
    expect(await attempt(p("carol"), id, "not quite")).toBe(200);
    expect(await settle(id)).toBe("bob");

    const { body } = await winBoard(p("alice").cookie);
    expect(abbreviated(body.entries)).toEqual([
      ["alice", 1, 1],
      ["bob", 1, 1],
    ]);
    assertOnlyPlayers(body.entries);
  });

  test("ignores challenges of earlier seasons", async () => {
    const [bootAdmin] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, "admin"));
    const past = new Date(START.getTime() - 48 * HOUR);
    const [ended] = await env.db
      .insert(seasons)
      .values({ status: "ended", startingBalance: 1000, startedBy: bootAdmin!.id, startedAt: past, endedAt: new Date(past.getTime() + HOUR) })
      .returning();
    await env.db.insert(challenges).values({
      seasonId: ended!.id,
      createdBy: bootAdmin!.id,
      text: "an old one",
      prize: 10,
      entryFee: 0,
      opensAt: past,
      closesAt: new Date(past.getTime() + HOUR),
      status: "settled",
      winnerId: p("alice").id,
      settledAt: new Date(past.getTime() + HOUR),
    });

    const { body } = await winBoard(p("alice").cookie);
    expect(abbreviated(body.entries)).toEqual([
      ["alice", 1, 1],
      ["bob", 1, 1],
    ]);
  });
});

describe("the streak board", () => {
  test("ranks the longest streak, frozen players included", async () => {
    await env.db.insert(dailyStreaks).values([
      { playerId: p("alice").id, streak: 3, longest: 7, lastClaimDay: "2026-03-10" },
      { playerId: p("bob").id, streak: 1, longest: 3, lastClaimDay: "2026-03-10" },
      { playerId: p("dave").id, streak: 1, longest: 2, lastClaimDay: "2026-03-09" },
    ]);
    const { status, body } = await streaks(p("alice").cookie);
    expect(status).toBe(200);
    // carol never claimed, so she has no row at all.
    expect(abbreviated(body.entries)).toEqual([
      ["alice", 1, 7],
      ["bob", 2, 3],
      ["dave", 3, 2],
    ]);
    assertOnlyPlayers(body.entries);
  });
});
