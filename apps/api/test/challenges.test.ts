import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import type { LiveEvent } from "@chips/core";
import { accounts, challengeAttempts, challengeEntrants, challenges, ledgerBalances, ledgerTransactions } from "../src/db/schema.ts";
import { findLedgerDiscrepancies } from "../src/ledger.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

const START = new Date("2026-03-10T12:00:00Z");
let clock = START;
const HOUR = 60 * 60 * 1000;

let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.10.${Math.floor(++n / 250)}.${n % 250}`;
const PASSWORD = "a decent password";

type Player = { id: string; cookie: string; username: string };
const players: Record<string, Player> = {};
const p = (name: string): Player => players[name]!;

const seedPlayer = async (username: string): Promise<Player> => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status: "active" });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return { id: row!.id, cookie: cookie!, username };
};

const setStatus = (who: Player, status: "active" | "frozen") => env.db.update(accounts).set({ status }).where(eq(accounts.id, who.id));

const balanceOf = async (who: Player): Promise<number> =>
  ((await (await env.request("/api/ledger/balance", { cookie: who.cookie })).json()) as { balance: number }).balance;

const escrowBalance = async (): Promise<number> => {
  const [row] = await env.db.select({ balance: ledgerBalances.balance }).from(ledgerBalances).where(eq(ledgerBalances.account, "escrow"));
  return row?.balance ?? 0;
};

type ChallengeBody = {
  id: string;
  text: string;
  prize: number;
  entryFee: number;
  opensAt: string;
  closesAt: string;
  status: string;
  phase: string;
  entrants: number;
  pot: number;
  winner: string | null;
  joined: boolean;
  myAttempt: { wpm: number; accuracy: number; score: number } | null;
};

type AttemptBody = { typed: number; matched: number; wpm: number; accuracy: number; score: number; submittedAt: string };

/** Create a challenge through the admin route. `window` is hours from the current clock. */
const create = async (
  input: { text?: string; prize?: number; entryFee?: number } & Partial<Record<"open" | "close", number>> = {},
): Promise<{ status: number; body: ChallengeBody & { error?: string } }> => {
  const r = await env.request("/api/admin/challenges", {
    json: {
      text: input.text ?? "สวัสดีครับ",
      prize: input.prize ?? 100,
      entryFee: input.entryFee ?? 10,
      opensAt: new Date(clock.getTime() + (input.open ?? 1) * HOUR).toISOString(),
      closesAt: new Date(clock.getTime() + (input.close ?? 2) * HOUR).toISOString(),
    },
    cookie: adminCookie,
  });
  return { status: r.status, body: (await r.json()) as ChallengeBody & { error?: string } };
};

const join = (who: Player, id: string) => env.request(`/api/challenges/${id}/join`, { method: "POST", cookie: who.cookie });

const attempt = (who: Player, id: string, json: Record<string, unknown>) =>
  env.request(`/api/challenges/${id}/attempt`, { json, cookie: who.cookie });

const submit = async (who: Player, id: string, text: string, durationMs = 60_000): Promise<{ status: number; body: AttemptBody & { error?: string } }> => {
  const r = await attempt(who, id, {
    text,
    durationMs,
    keystrokes: Array.from(text).map((data, i) => ({ at: Math.round((durationMs * i) / Math.max(Array.from(text).length, 1)), inputType: "insertText", data })),
  });
  return { status: r.status, body: (await r.json()) as AttemptBody & { error?: string } };
};

const list = async (who: Player): Promise<ChallengeBody[]> =>
  ((await (await env.request("/api/challenges", { cookie: who.cookie })).json()) as { challenges: ChallengeBody[] }).challenges;

const detail = async (cookie: string, id: string): Promise<{ status: number; body: Record<string, unknown> }> => {
  const r = await env.request(`/api/challenges/${id}`, { cookie });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

const cancel = (id: string, reason = "taking it down", cookie = adminCookie) =>
  env.request(`/api/admin/challenges/${id}/cancel`, { json: { reason }, cookie, method: "POST" });

const errorOf = async (r: Response): Promise<string> => ((await r.json()) as { error: string }).error;

type AuditEvent = { kind: string; reason?: string | null; actor: { username: string } | null; subject: { username: string } | null; payload: Record<string, unknown> };
const auditKinds = async (kind: string): Promise<AuditEvent[]> => {
  const r = await env.request(`/api/audit?kind=${kind}&limit=100`, { cookie: adminCookie });
  return ((await r.json()) as { events: AuditEvent[] }).events;
};

const isNotification = (kind: string) => (e: LiveEvent): e is Extract<LiveEvent, { type: "notification" }> =>
  e.type === "notification" && e.notification.kind === kind;

/** Move the clock past a challenge's close and let any read settle it. */
const closeAndSettle = async (who: Player, id: string): Promise<ChallengeBody> => {
  const [row] = await env.db.select().from(challenges).where(eq(challenges.id, id));
  clock = new Date(row!.closesAt.getTime() + 1000);
  const seen = (await list(who)).find((c) => c.id === id)!;
  expect(seen.status).toBe("settled");
  return seen;
};

/** How many challenge_refund Transactions exist (for before/after deltas in refund tests). */
const refundCount = async (): Promise<number> => {
  const [row] = await env.db.select({ n: sql<number>`count(*)::int` }).from(ledgerTransactions).where(eq(ledgerTransactions.kind, "challenge_refund"));
  return row?.n ?? 0;
};

beforeAll(async () => {
  env = await createTestEnv({ now: () => clock });
  adminCookie = await env.loginAsAdmin();
  for (const name of ["alice", "bob", "carol", "dave", "erin", "frank", "gina", "hank", "ivy", "joe", "kim", "lee", "poor"]) {
    players[name] = await seedPlayer(name);
  }
  // Throwaway racers for the concurrent-join test, so nobody else's balance depends on who wins the seat.
  for (const name of ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9", "r10"]) {
    players[name] = await seedPlayer(name);
  }
  await env.seedAccount({ username: "boss", password: PASSWORD, role: "admin", status: "active" });
});
afterAll(() => env.dispose());

describe("creating a challenge", () => {
  test("is refused before a season starts", async () => {
    const { status, body } = await create();
    expect([status, body.error]).toEqual([409, "no_active_season"]);
  });

  test("a season starts", async () => {
    const r = await env.request("/api/admin/seasons/start", { json: { reason: "test", startingBalance: 1000 }, cookie: adminCookie });
    expect(r.status).toBe(200);
  });

  test("an admin creates one with the text, prize, fee and window", async () => {
    const { status, body } = await create({ text: "  The quick brown fox  ", prize: 100, entryFee: 10 });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      text: "The quick brown fox",
      prize: 100,
      entryFee: 10,
      status: "open",
      phase: "before",
      entrants: 0,
      pot: 0,
      winner: null,
    });
    const events = await auditKinds("challenge.created");
    expect(events.some((e) => e.actor?.username === "admin" && e.payload.challengeId === body.id)).toBe(true);
  });

  test("only an active admin creates; players are refused", async () => {
    const r = await env.request("/api/admin/challenges", {
      json: { text: "x", prize: 1, entryFee: 0, opensAt: clock.toISOString(), closesAt: clock.toISOString() },
      cookie: p("alice").cookie,
    });
    expect(r.status).toBe(403);
    const { cookie } = await env.login("boss", PASSWORD, nextIp());
    const boss = await env.request("/api/admin/challenges", {
      json: { text: "boss text", prize: 1, entryFee: 0, opensAt: clock.toISOString(), closesAt: new Date(clock.getTime() + HOUR).toISOString() },
      cookie: cookie!,
    });
    expect(boss.status).toBe(200);
  });

  test("validates the text, prize, fee and window", async () => {
    const empty = await create({ text: "   " });
    expect([empty.status, empty.body.error]).toEqual([400, "text_required"]);
    expect((await create({ prize: 0 })).body.error).toBe("invalid_amount");
    expect((await create({ prize: 1.5 })).body.error).toBe("invalid_amount");
    expect((await create({ entryFee: -1 })).body.error).toBe("invalid_fee");
    expect((await create({ entryFee: 2.5 })).body.error).toBe("invalid_fee");
    const r = await env.request("/api/admin/challenges", {
      json: { text: "x", prize: 1, entryFee: 0, opensAt: clock.toISOString(), closesAt: clock.toISOString() },
      cookie: adminCookie,
    });
    expect([r.status, await errorOf(r)]).toEqual([400, "invalid_window"]);
  });

  test("a free challenge (fee 0) is allowed", async () => {
    const { status, body } = await create({ entryFee: 0, text: "free entry" });
    expect([status, body.entryFee]).toEqual([200, 0]);
  });
});

describe("joining", () => {
  let feeChallenge: string;
  let freeChallenge: string;

  test("is refused before the window opens", async () => {
    const listNow = await list(p("alice"));
    feeChallenge = listNow.find((c) => c.entryFee === 10 && c.text === "The quick brown fox")!.id;
    freeChallenge = listNow.find((c) => c.entryFee === 0)!.id;
    const r = await join(p("alice"), feeChallenge);
    expect([r.status, await errorOf(r)]).toEqual([409, "outside_window"]);
  });

  test("inside the window the fee goes to escrow as a challenge_entry transaction", async () => {
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, feeChallenge));
    clock = new Date(row!.opensAt.getTime() + 1000);
    const r = await join(p("alice"), feeChallenge);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ balance: 990 });
    expect(await escrowBalance()).toBe(10);
    const history = (await (await env.request("/api/ledger/history", { cookie: p("alice").cookie })).json()) as {
      entries: { kind: string; amount: number }[];
    };
    expect(history.entries[0]).toMatchObject({ kind: "challenge_entry", amount: -10 });
  });

  test("joining twice is refused and charges nothing more", async () => {
    const r = await join(p("alice"), feeChallenge);
    expect([r.status, await errorOf(r)]).toEqual([409, "already_joined"]);
    expect(await escrowBalance()).toBe(10);
  });

  test("too few chips for the fee is refused", async () => {
    const { body } = await create({ text: "a rich challenge", prize: 50, entryFee: 5000, open: 0 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    const r = await join(p("poor"), body.id);
    expect([r.status, await errorOf(r)]).toEqual([409, "insufficient_balance"]);
    expect(await balanceOf(p("poor"))).toBe(1000);
    // Back to the main window for the rest of this describe.
    const [fox] = await env.db.select().from(challenges).where(eq(challenges.id, feeChallenge));
    clock = new Date(fox!.opensAt.getTime() + 1000);
  });

  test("a frozen player cannot join", async () => {
    await setStatus(p("frank"), "frozen");
    const r = await join(p("frank"), feeChallenge);
    expect([r.status, await errorOf(r)]).toEqual([403, "account_frozen"]);
    await setStatus(p("frank"), "active");
  });

  test("an admin holds no chips and cannot join", async () => {
    const { cookie } = await env.login("boss", PASSWORD, nextIp());
    const r = await env.request(`/api/challenges/${feeChallenge}/join`, { method: "POST", cookie: cookie! });
    expect(r.status).toBe(403);
  });

  test("bob joins; the pot is both fees", async () => {
    expect((await join(p("bob"), feeChallenge)).status).toBe(200);
    expect(await escrowBalance()).toBe(20);
    const seen = (await list(p("bob"))).find((c) => c.id === feeChallenge)!;
    expect(seen).toMatchObject({ entrants: 2, pot: 20, joined: true });
    expect((await list(p("carol"))).find((c) => c.id === feeChallenge)!.joined).toBe(false);
  });

  test("a free join moves nothing", async () => {
    const r = await join(p("carol"), freeChallenge);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ balance: 1000 });
    expect(await escrowBalance()).toBe(20);
    const [entrant] = await env.db.select().from(challengeEntrants).where(eq(challengeEntrants.challengeId, freeChallenge));
    expect(entrant!.transactionId).toBeNull();
  });

  test("ten taps at once by the same player take exactly one seat and one fee", async () => {
    const { body } = await create({ text: "race seat", prize: 5, entryFee: 10, open: 0 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    const r1 = p("r1");
    const results = await Promise.all(Array.from({ length: 10 }, () => join(r1, body.id)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(9);
    expect(await balanceOf(r1)).toBe(990);
    expect(await escrowBalance()).toBe(30);
    const seats = await env.db.select().from(challengeEntrants).where(eq(challengeEntrants.challengeId, body.id));
    expect(seats).toHaveLength(1);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});

describe("attempts", () => {
  let feeChallenge: string;
  let freeChallenge: string;

  test("setup: carol joined the free challenge, alice and bob the fee one", async () => {
    const now = await list(p("alice"));
    feeChallenge = now.find((c) => c.text === "The quick brown fox")!.id;
    freeChallenge = now.find((c) => c.text === "free entry")!.id;
  });

  test("before joining, no attempt is accepted", async () => {
    const { status, body } = await submit(p("carol"), feeChallenge, "The quick brown fox");
    expect([status, (body as AttemptBody & { error?: string }).error]).toEqual([409, "not_an_entrant"]);
  });

  test("a correct Thai attempt in one minute scores WPM × accuracy", async () => {
    const { status, body } = await submit(p("alice"), feeChallenge, "The quick brown fox");
    expect(status).toBe(200);
    // 19 code points in 60s: WPM 3.8, accuracy 1, score 3.8.
    expect(body).toMatchObject({ typed: 19, matched: 19, wpm: 3.8, accuracy: 1, score: 3.8 });
    expect(new Date(body.submittedAt).getTime()).toBeGreaterThanOrEqual(clock.getTime() - 1000);
  });

  test("a second attempt is refused, even a better one", async () => {
    const { status, body } = await submit(p("alice"), feeChallenge, "The quick brown fox", 30_000);
    expect([status, (body as AttemptBody & { error?: string }).error]).toEqual([409, "already_attempted"]);
    const [row] = await env.db
      .select()
      .from(challengeAttempts)
      .where(and(eq(challengeAttempts.challengeId, feeChallenge), eq(challengeAttempts.playerId, p("alice").id)));
    expect(Array.from(row!.text)).toHaveLength(19);
  });

  test("the keystroke timings are stored with the attempt", async () => {
    const [row] = await env.db
      .select()
      .from(challengeAttempts)
      .where(and(eq(challengeAttempts.challengeId, feeChallenge), eq(challengeAttempts.playerId, p("alice").id)));
    expect(row!.keystrokes.length).toBe(19);
    expect(row!.keystrokes[0]).toMatchObject({ at: 0, inputType: "insertText", data: "T" });
    expect(row!.durationMs).toBe(60_000);
  });

  test("a sloppy attempt scores lower on accuracy but can still win on WPM", async () => {
    const { status, body } = await submit(p("bob"), feeChallenge, "The quick brown x", 30_000);
    expect(status).toBe(200);
    // 17 typed ("x" misses the target's "f"), 16 matched, in 30s: WPM 6.8, score 6.4 — ahead of alice's 3.8.
    expect(body).toMatchObject({ typed: 17, matched: 16, wpm: 6.8 });
    expect(body.accuracy).toBeCloseTo(16 / 17);
    expect(body.score).toBeCloseTo(6.4);
  });

  test("the attempt payload is validated", async () => {
    for (const json of [{ text: "", durationMs: 500 }, { text: "x", durationMs: 0 }, { text: "x", durationMs: "5" }, { text: 5, durationMs: 500 }]) {
      const r = await attempt(p("carol"), freeChallenge, json);
      expect([r.status, await errorOf(r)]).toEqual([400, "invalid_attempt"]);
    }
    const noTimings = await attempt(p("carol"), freeChallenge, { text: "free entry", durationMs: 1000 });
    expect(noTimings.status).toBe(200);
  });

  test("a forged impossibly fast attempt is refused with nothing recorded", async () => {
    const { body } = await create({ text: "forged claim", prize: 5, entryFee: 0, open: 0 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    const carolBefore = await balanceOf(p("carol"));
    expect((await join(p("carol"), body.id)).status).toBe(200);

    // 12 code points claiming 100 ms is below the 50 ms/code-point floor: physically impossible.
    const forged = await submit(p("carol"), body.id, "forged claim", 100);
    expect([forged.status, (forged.body as AttemptBody & { error?: string }).error]).toEqual([400, "invalid_attempt"]);

    const attempts = await env.db.select().from(challengeAttempts).where(eq(challengeAttempts.challengeId, body.id));
    expect(attempts).toHaveLength(0);
    expect(await balanceOf(p("carol"))).toBe(carolBefore);
    // The seat is still there — carol may submit an honest attempt later.
    const seat = await env.db.select().from(challengeEntrants).where(eq(challengeEntrants.challengeId, body.id));
    expect(seat).toHaveLength(1);
    // Clean up: an open challenge would block the season-end tests below.
    expect((await cancel(body.id, "cleaning up")).status).toBe(200);
  });

  test("admins see every attempt with its keystrokes; players see scores only", async () => {
    const adminView = await detail(adminCookie, feeChallenge);
    expect(adminView.status).toBe(200);
    const body = adminView.body as unknown as {
      admin: { attempts: { player: string; rank: number; keystrokes: { at: number }[]; text: string; durationMs: number }[] } | null;
      attempts: { player: string; rank: number; score: number; keystrokes?: unknown }[];
    };
    expect(body.admin).not.toBeNull();
    expect(body.admin!.attempts.map((a) => [a.player, a.rank, a.keystrokes.length])).toEqual([
      ["bob", 1, 17],
      ["alice", 2, 19],
    ]);
    expect(body.admin!.attempts[0]!.text).toBe("The quick brown x");
    expect(body.admin!.attempts[0]!.durationMs).toBe(30_000);

    const playerView = await detail(p("carol").cookie, feeChallenge);
    const playerBody = playerView.body as unknown as typeof body;
    expect(playerBody.admin).toBeNull();
    expect(playerBody.attempts.map((a) => [a.player, a.rank])).toEqual([
      ["bob", 1],
      ["alice", 2],
    ]);
    expect(playerBody.attempts[0]!.score).toBeCloseTo(6.4);
    expect(playerBody.attempts[1]!.score).toBeCloseTo(3.8);
    expect("keystrokes" in playerBody.attempts[0]!).toBe(false);
    expect("text" in playerBody.attempts[0]!).toBe(false);
  });
});

describe("settlement: the window closes", () => {
  test("the winner takes prize plus pot in one challenge_prize transaction", async () => {
    const now = await list(p("alice"));
    const c = now.find((x) => x.text === "The quick brown fox")!;
    const aliceBefore = await balanceOf(p("alice"));
    const bobBefore = await balanceOf(p("bob"));

    const settled = await closeAndSettle(p("alice"), c.id);
    expect(settled.winner).toBe("bob"); // bob's score 6.4 beats alice's 3.8
    expect(settled.entrants).toBe(2);
    expect(await balanceOf(p("alice"))).toBe(aliceBefore);
    expect(await balanceOf(p("bob"))).toBe(bobBefore + 100 + 20);
    // The fox pot (20) left escrow; the race seat's lone fee (10) is still held for its own settlement.
    expect(await escrowBalance()).toBe(10);

    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, c.id));
    expect(row!.payoutTransactionId).not.toBeNull();
    expect(row!.winnerId).toBe(p("bob").id);
    expect(row!.winningAttemptId).not.toBeNull();

    // The Ledger's audit carries the transaction; the challenge.settled event carries the story.
    const prize = (await auditKinds("chips.challenge_prize_paid")).find((e) => e.payload.transactionId === row!.payoutTransactionId);
    expect(prize).toMatchObject({ actor: { username: "admin" } });
    const settledEvent = (await auditKinds("challenge.settled")).find((e) => e.payload.challengeId === c.id);
    expect(settledEvent?.payload).toMatchObject({ outcome: "won", winner: "bob", prize: 100, pot: 20 });

    const history = (await (await env.request("/api/ledger/history", { cookie: p("bob").cookie })).json()) as {
      entries: { kind: string; amount: number }[];
    };
    expect(history.entries[0]).toMatchObject({ kind: "challenge_prize", amount: 120 });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("attempts outside the window are refused", async () => {
    const { body } = await create({ text: "not open yet", prize: 10, entryFee: 0, open: 5, close: 6 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() - 1000);
    expect((await join(p("carol"), body.id)).status).toBe(409);
    const early = await submit(p("carol"), body.id, "not open yet");
    // The window gate answers before anything else about the attempt.
    expect((early.body as AttemptBody & { error?: string }).error).toBe("outside_window");

    // Carol joins and attempts inside the window; dave shows up late for both.
    clock = new Date(row!.opensAt.getTime() + 1000);
    expect((await join(p("carol"), body.id)).status).toBe(200);
    expect((await submit(p("carol"), body.id, "not open yet")).status).toBe(200);
    clock = new Date(row!.closesAt.getTime() + 1000);
    expect([ (await join(p("dave"), body.id)).status, await errorOf(await join(p("dave"), body.id)) ]).toEqual([409, "challenge_closed"]);
    const late = await submit(p("dave"), body.id, "not open yet");
    expect([late.status, (late.body as AttemptBody & { error?: string }).error]).toEqual([409, "challenge_closed"]);
    // Settlement runs on the next read — and the sweep here also settles everything else already due
    // (the free challenge carol won earlier, the race seat's lone fee, the rich challenge nobody joined).
    const seen = (await list(p("carol"))).find((c) => c.id === body.id)!;
    expect(seen.status).toBe("settled");
    expect(seen.winner).toBe("carol");
    // Carol: 1000 start + 100 for winning the free challenge + 10 here.
    expect(await balanceOf(p("carol"))).toBe(1110);
    expect(await escrowBalance()).toBe(0);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("entrants get live notifications for the result", async () => {
    const { body } = await create({ text: "live result", prize: 50, entryFee: 5, open: 0 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    await join(p("ivy"), body.id);
    await join(p("joe"), body.id);
    await submit(p("ivy"), body.id, "live result", 10_000);

    const ivyLive = env.openLive(p("ivy").cookie);
    const joeLive = env.openLive(p("joe").cookie);
    await Promise.all([ivyLive.ready, joeLive.ready]);

    await closeAndSettle(p("ivy"), body.id);

    const won = await ivyLive.waitFor(isNotification("challenge.won"));
    expect(won.notification.data).toMatchObject({ challengeId: body.id, prize: 50, pot: 10, total: 60 });
    const result = await joeLive.waitFor(isNotification("challenge.result"));
    expect(result.notification.data).toMatchObject({ challengeId: body.id, winner: "ivy", refund: 0 });
    ivyLive.close();
    joeLive.close();
  });

  test("a tie goes to the earlier finish, judged by the server clock", async () => {
    const { body } = await create({ text: "tie break", prize: 20, entryFee: 5, open: 0 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    await join(p("kim"), body.id);
    await join(p("lee"), body.id);
    await submit(p("kim"), body.id, "tie break", 60_000);
    clock = new Date(clock.getTime() + 2000);
    await submit(p("lee"), body.id, "tie break", 60_000);

    const settled = await closeAndSettle(p("kim"), body.id);
    expect(settled.winner).toBe("kim");
    // Both paid 5 to join (995 left); kim adds the 20 prize and the 10 pot.
    expect(await balanceOf(p("kim"))).toBe(1025);
    expect(await balanceOf(p("lee"))).toBe(995);
  });

  test("with no attempts, every fee is refunded and no prize is paid", async () => {
    const { body } = await create({ text: "nobody came", prize: 80, entryFee: 15, open: 0 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    await join(p("dave"), body.id);
    await join(p("erin"), body.id);
    expect(await escrowBalance()).toBe(30);
    const daveBefore = await balanceOf(p("dave"));
    const refundsBefore = await refundCount();

    const settled = await closeAndSettle(p("dave"), body.id);
    expect(settled.winner).toBeNull();
    expect(await balanceOf(p("dave"))).toBe(daveBefore + 15);
    expect(await balanceOf(p("erin"))).toBe(1000);
    expect(await escrowBalance()).toBe(0);
    const [after] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    expect(after!.status).toBe("settled");
    expect(after!.winnerId).toBeNull();
    expect(after!.payoutTransactionId).toBeNull();
    // Two challenge_refund Transactions appeared (one per paid entrant), visible in each history.
    expect(await refundCount()).toBe(refundsBefore + 2);
    const daveHistory = (await (await env.request("/api/ledger/history", { cookie: p("dave").cookie })).json()) as {
      entries: { kind: string; amount: number }[];
    };
    expect(daveHistory.entries[0]).toMatchObject({ kind: "challenge_refund", amount: 15 });
    const settledEvent = (await auditKinds("challenge.settled")).find((e) => e.payload.challengeId === body.id);
    expect(settledEvent?.payload).toMatchObject({ outcome: "no_attempts", refunded: 30 });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("past results stay viewable", async () => {
    const now = await list(p("gina"));
    const settled = now.filter((c) => c.status === "settled");
    expect(settled.length).toBeGreaterThanOrEqual(3);
    const won = settled.find((c) => c.text === "The quick brown fox")!;
    expect(won.winner).toBe("bob");
    const view = await detail(p("gina").cookie, won.id);
    const attempts = (view.body as { attempts: { player: string; rank: number }[] }).attempts;
    expect(attempts.map((a) => [a.player, a.rank])).toEqual([["bob", 1], ["alice", 2]]);
  });
});

describe("cancelling", () => {
  test("an admin cancels with a reason: every fee is refunded and entrants are told", async () => {
    const { body } = await create({ text: "cancel me", prize: 30, entryFee: 12, open: 0 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    await join(p("gina"), body.id);
    await join(p("hank"), body.id);

    const ginaLive = env.openLive(p("gina").cookie);
    await ginaLive.ready;

    const ginaBefore = await balanceOf(p("gina"));
    const refundsBefore = await refundCount();
    const r = await cancel(body.id, "nobody can make it");
    expect(await r.json()).toEqual({ refunded: 24, entrants: 2 });
    expect(await balanceOf(p("gina"))).toBe(ginaBefore + 12);
    expect(await balanceOf(p("hank"))).toBe(1000);
    expect(await escrowBalance()).toBe(0);

    const [after] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    expect(after!.status).toBe("cancelled");
    expect(after!.cancelReason).toBe("nobody can make it");

    const event = (await auditKinds("challenge.cancelled")).find((e) => e.payload.challengeId === body.id);
    expect(event?.reason).toBe("nobody can make it");
    expect(await refundCount()).toBe(refundsBefore + 2);

    const told = await ginaLive.waitFor(isNotification("challenge.cancelled"));
    expect(told.notification.data).toMatchObject({ challengeId: body.id, reason: "nobody can make it", refund: 12 });
    ginaLive.close();
  });

  test("a cancelled challenge cannot be joined, attempted or cancelled twice", async () => {
    const now = await list(p("alice"));
    const id = now.find((c) => c.text === "cancel me")!.id;
    expect([ (await join(p("ivy"), id)).status, await errorOf(await join(p("ivy"), id)) ]).toEqual([409, "challenge_cancelled"]);
    const submitted = await submit(p("gina"), id, "cancel me");
    expect((submitted.body as AttemptBody & { error?: string }).error).toBe("challenge_cancelled");
    expect([ (await cancel(id)).status, await errorOf(await cancel(id)) ]).toEqual([409, "challenge_cancelled"]);
  });

  test("a settled challenge cannot be cancelled", async () => {
    const now = await list(p("alice"));
    const id = now.find((c) => c.text === "The quick brown fox")!.id;
    const r = await cancel(id, "too late");
    expect([r.status, await errorOf(r)]).toEqual([409, "challenge_closed"]);
  });

  test("cancelling needs a reason, and only an admin cancels", async () => {
    const { body } = await create({ text: "reason needed", prize: 5, entryFee: 0, open: 0 });
    const noReason = await cancel(body.id, "   ");
    expect([noReason.status, await errorOf(noReason)]).toEqual([400, "reason_required"]);
    const playerCancel = await env.request(`/api/admin/challenges/${body.id}/cancel`, {
      json: { reason: "nope" },
      cookie: p("alice").cookie,
      method: "POST",
    });
    expect(playerCancel.status).toBe(403);
    // Cancel it for real: an open challenge would block the season-end tests below.
    expect((await cancel(body.id, "cleaning up")).status).toBe(200);
  });
});

describe("ending the season", () => {
  test("is refused while a challenge is open", async () => {
    const { body } = await create({ text: "blocks the season", prize: 10, entryFee: 0, open: 0, close: 5 });
    const r = await env.request("/api/admin/seasons/end", { json: { reason: "too soon" }, cookie: adminCookie });
    expect([r.status, await errorOf(r)]).toEqual([409, "open_challenges"]);
    await cancel(body.id, "clearing the way");
  });

  test("settles a challenge whose window just closed, then ends the season", async () => {
    // One last challenge: it closes one minute from now, so ending the season must settle it first.
    const { body } = await create({ text: "last call", prize: 10, entryFee: 5, open: 0, close: 1 / 60 });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    clock = new Date(row!.opensAt.getTime() + 1000);
    await join(p("joe"), body.id);
    await submit(p("joe"), body.id, "last call", 1000);
    clock = new Date(row!.closesAt.getTime() + 1000);

    const r = await env.request("/api/admin/seasons/end", { json: { reason: "season over" }, cookie: adminCookie });
    expect(r.status).toBe(200);
    const [after] = await env.db.select().from(challenges).where(eq(challenges.id, body.id));
    expect(after!.status).toBe("settled");
    expect(after!.winnerId).toBe(p("joe").id);
    expect(await escrowBalance()).toBe(0);
  });

  test("the ledger stays balanced after everything", async () => {
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    const [escrow] = await env.db.select().from(ledgerBalances).where(eq(ledgerBalances.account, "escrow"));
    expect(escrow!.balance).toBe(0);
    // Escrow rows exist per transaction; the sum of entries on escrow is checked by findLedgerDiscrepancies.
    const rows = (await env.db.execute(
      sql`select coalesce(sum(amount), 0)::float8 as total from ledger_entries where account = 'escrow'`,
    )) as unknown as { total: number }[];
    expect(Number(rows[0]?.total)).toBe(0);
  });
});
