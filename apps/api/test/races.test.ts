import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { LiveEvent } from "@chips/core";
import { accounts, challenges, ledgerBalances, ledgerTransactions } from "../src/db/schema.ts";
import { findLedgerDiscrepancies } from "../src/ledger.ts";
import { createTestEnv, type LiveClient, type TestEnv } from "./harness.ts";

const START = new Date("2026-03-10T12:00:00Z");
let clock = START;
const HOUR = 60 * 60 * 1000;
/** The server-set countdown between the admin's start and the text reveal (core `RACE_COUNTDOWN_MS`). */
const COUNTDOWN_MS = 5_000;

let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.11.${Math.floor(++n / 250)}.${n % 250}`;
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

const balanceOf = async (who: Player): Promise<number> =>
  ((await (await env.request("/api/ledger/balance", { cookie: who.cookie })).json()) as { balance: number }).balance;

const escrowBalance = async (): Promise<number> => {
  const [row] = await env.db.select({ balance: ledgerBalances.balance }).from(ledgerBalances).where(eq(ledgerBalances.account, "escrow"));
  return row?.balance ?? 0;
};

type StartBody = { challengeId: string; startsAt: string; serverNow: string; entrants: number; timeLimitMs: number };

type RaceBody = {
  id: string;
  text: string | null;
  mode: string;
  status: string;
  phase: string;
  racePhase: string | null;
  startsAt: string | null;
  timeLimitMs: number | null;
  entrants: number;
  pot: number;
  winner: string | null;
  joined: boolean;
};

type AttemptBody = {
  typed: number;
  matched: number;
  wpm: number;
  accuracy: number;
  score: number;
  submittedAt: string;
  won?: boolean;
  prize?: number;
  pot?: number;
};

/** Create a Live race through the admin route. */
const createRace = async (
  input: { text?: string; prize?: number; entryFee?: number; timeLimitMs?: number | undefined; mode?: string } = {},
): Promise<{ status: number; body: (RaceBody & { error?: string }) }> => {
  const r = await env.request("/api/admin/challenges", {
    json: {
      text: input.text ?? "แข่งพิมพ์ดีด",
      prize: input.prize ?? 100,
      entryFee: input.entryFee ?? 10,
      mode: input.mode ?? "race",
      ...(input.timeLimitMs !== undefined || input.mode === undefined ? { timeLimitMs: input.timeLimitMs ?? 60_000 } : {}),
      opensAt: clock.toISOString(),
      closesAt: new Date(clock.getTime() + HOUR).toISOString(),
    },
    cookie: adminCookie,
  });
  return { status: r.status, body: (await r.json()) as RaceBody & { error?: string } };
};

const createAsync = async (input: { text?: string; entryFee?: number } = {}): Promise<RaceBody & { error?: string }> => {
  const r = await env.request("/api/admin/challenges", {
    json: {
      text: input.text ?? "โจทย์ปกติ",
      prize: 20,
      entryFee: input.entryFee ?? 0,
      opensAt: clock.toISOString(),
      closesAt: new Date(clock.getTime() + HOUR).toISOString(),
    },
    cookie: adminCookie,
  });
  return (await r.json()) as RaceBody & { error?: string };
};

const detail = async (cookie: string, id: string): Promise<{ status: number; body: Record<string, unknown> }> => {
  const r = await env.request(`/api/challenges/${id}`, { cookie });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

const join = (who: Player, id: string) => env.request(`/api/challenges/${id}/join`, { method: "POST", cookie: who.cookie });

const start = async (id: string): Promise<{ status: number; body: (StartBody & { error?: string }) }> => {
  const r = await env.request(`/api/admin/challenges/${id}/start`, { method: "POST", cookie: adminCookie });
  return { status: r.status, body: (await r.json()) as StartBody & { error?: string } };
};

const progress = async (who: Player, id: string, typed: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
  const r = await env.request(`/api/challenges/${id}/progress`, { json: { typed }, cookie: who.cookie });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

const attempt = async (
  who: Player,
  id: string,
  text: string,
  durationMs = 20_000,
): Promise<{ status: number; body: AttemptBody & { error?: string } }> => {
  const r = await env.request(`/api/challenges/${id}/attempt`, {
    json: {
      text,
      durationMs,
      keystrokes: Array.from(text).map((data, i) => ({ at: Math.round((durationMs * i) / Math.max(Array.from(text).length, 1)), inputType: "insertText", data })),
    },
    cookie: who.cookie,
  });
  return { status: r.status, body: (await r.json()) as AttemptBody & { error?: string } };
};

const errorOf = async (r: Response): Promise<string> => ((await r.json()) as { error: string }).error;

type AuditEvent = { kind: string; actor: { username: string } | null; payload: Record<string, unknown> };
const auditKinds = async (kind: string): Promise<AuditEvent[]> => {
  const r = await env.request(`/api/audit?kind=${kind}&limit=100`, { cookie: adminCookie });
  return ((await r.json()) as { events: AuditEvent[] }).events;
};

const isNotification = (kind: string) => (e: LiveEvent): e is Extract<LiveEvent, { type: "notification" }> =>
  e.type === "notification" && e.notification.kind === kind;
const isRaceStarted = (e: LiveEvent): e is Extract<LiveEvent, { type: "race.started" }> => e.type === "race.started";
const isRaceProgress = (e: LiveEvent): e is Extract<LiveEvent, { type: "race.progress" }> => e.type === "race.progress";

const openBoth = async (a: Player, b: Player): Promise<[LiveClient, LiveClient]> => {
  const aLive = env.openLive(a.cookie);
  const bLive = env.openLive(b.cookie);
  await Promise.all([aLive.ready, bLive.ready]);
  return [aLive, bLive];
};

beforeAll(async () => {
  env = await createTestEnv({ now: () => clock });
  adminCookie = await env.loginAsAdmin();
  for (const name of ["alice", "bob", "carol", "dave", "frank", "gina", "hank"]) players[name] = await seedPlayer(name);
  const r = await env.request("/api/admin/seasons/start", { json: { reason: "race season", startingBalance: 1000 }, cookie: adminCookie });
  expect(r.status).toBe(200);
});
afterAll(() => env.dispose());

describe("creating a Live race", () => {
  test("a race stores the mode and the time limit, and the text stays hidden", async () => {
    const { status, body } = await createRace({ prize: 100, entryFee: 10, timeLimitMs: 60_000 });
    expect(status).toBe(200);
    expect(body).toMatchObject({ mode: "race", status: "open", racePhase: "lobby", timeLimitMs: 60_000, startsAt: null, text: null, entrants: 0, pot: 0 });

    const seen = await detail(p("alice").cookie, body.id);
    expect(seen.body).toMatchObject({ mode: "race", text: null, racePhase: "lobby" });
    // Even the admin sees no text before the start: the reveal is the only way it crosses the wire.
    const admin = await detail(adminCookie, body.id);
    expect(admin.body.text).toBeNull();
  });

  test("async challenges are unchanged (mode defaults, text visible)", async () => {
    const body = await createAsync();
    expect(body).toMatchObject({ mode: "async", racePhase: null, timeLimitMs: null });
    const seen = await detail(p("alice").cookie, body.id);
    expect(seen.body.text).toBe("โจทย์ปกติ");
  });

  test("race fields are validated", async () => {
    const noLimit = await createRace({ timeLimitMs: undefined, mode: "race" });
    expect([noLimit.status, noLimit.body.error]).toEqual([400, "invalid_time_limit"]);
    const tooShort = await createRace({ timeLimitMs: 100 });
    expect([tooShort.status, tooShort.body.error]).toEqual([400, "invalid_time_limit"]);
    const tooLong = await createRace({ timeLimitMs: 601_000 });
    expect(tooLong.body.error).toBe("invalid_time_limit");
    const unknownMode = await createRace({ mode: "sprint", timeLimitMs: undefined });
    expect([unknownMode.status, unknownMode.body.error]).toEqual([400, "invalid_mode"]);
  });
});

describe("the race flow: two racers over two sockets", () => {
  let race: string;
  let aliceLive: LiveClient;
  let bobLive: LiveClient;

  test("racers join the lobby; the Entry fees sit in Escrow", async () => {
    const { body } = await createRace({ text: "สวัสดีครับ", prize: 100, entryFee: 10 });
    race = body.id;
    expect((await join(p("alice"), race)).status).toBe(200);
    expect((await join(p("bob"), race)).status).toBe(200);
    const seen = (await (await env.request("/api/challenges", { cookie: p("alice").cookie })).json()) as { challenges: RaceBody[] };
    const listed = seen.challenges.find((c) => c.id === race)!;
    expect(listed).toMatchObject({ entrants: 2, pot: 20, text: null, racePhase: "lobby" });
    expect(await escrowBalance()).toBe(20);
    expect(await balanceOf(p("alice"))).toBe(990);
  });

  test("the lobby refuses attempts, progress and early typing", async () => {
    const early = await attempt(p("alice"), race, "สวัสดีครับ");
    expect([early.status, early.body.error]).toEqual([409, "race_not_started"]);
    const ping = await progress(p("alice"), race, 3);
    expect([ping.status, ping.body.error]).toEqual([409, "race_not_started"]);
  });

  test("the admin starts the race: both sockets get the same server-set countdown, text still hidden", async () => {
    [aliceLive, bobLive] = await openBoth(p("alice"), p("bob"));

    const { status, body } = await start(race);
    expect(status).toBe(200);
    expect(body).toMatchObject({ challengeId: race, entrants: 2, timeLimitMs: 60_000 });
    const startsAt = new Date(body.startsAt as string).getTime();
    expect(startsAt - clock.getTime()).toBe(COUNTDOWN_MS);

    // The countdown reaches both racers live, carrying the same server moment.
    const [aliceTold, bobTold] = await Promise.all([
      aliceLive.waitFor(isNotification("race.starting")),
      bobLive.waitFor(isNotification("race.starting")),
    ]);
    expect(aliceTold.notification.data).toEqual({
      challengeId: race,
      startsAt: body.startsAt as string,
      serverNow: body.serverNow as string,
      timeLimitMs: 60_000,
    });
    // Start sync: both racers were told the identical start moment.
    expect(bobTold.notification.data).toEqual(aliceTold.notification.data);

    // Status moved, the window is closed to joins, and no client has the text.
    const seen = await detail(p("bob").cookie, race);
    expect(seen.body).toMatchObject({ status: "running", racePhase: "countdown", text: null });
    expect([ (await join(p("carol"), race)).status, await errorOf(await join(p("carol"), race)) ]).toEqual([409, "challenge_closed"]);
    const early = await attempt(p("bob"), race, "สวัสดีครับ");
    expect([early.status, early.body.error]).toEqual([409, "race_not_started"]);
    const doubleStart = await start(race);
    expect([doubleStart.status, doubleStart.body.error]).toEqual([409, "race_already_started"]);
  });

  test("at the start moment the server pushes the same text to both racers (no request needed)", async () => {
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    clock = new Date(row!.startsAt!.getTime() + 100);
    const [aliceReveal, bobReveal] = await Promise.all([
      aliceLive.waitFor(isRaceStarted),
      bobLive.waitFor(isRaceStarted),
    ]);
    expect(aliceReveal.data.challengeId).toBe(race);
    expect(bobReveal.data.challengeId).toBe(race);
    expect(aliceReveal.data.text).toBe("สวัสดีครับ");
    // Start sync: both racers saw the identical reveal, driven by the server clock.
    expect(bobReveal.data).toEqual(aliceReveal.data);
    expect(bobReveal.data.timeLimitMs).toBe(60_000);

    // The stored reveal lets reads show the text from now on.
    const seen = await detail(p("alice").cookie, race);
    expect(seen.body).toMatchObject({ racePhase: "live", text: "สวัสดีครับ" });
  });

  test("progress reaches every racer live", async () => {
    const ping = await progress(p("alice"), race, 4);
    expect(ping.status).toBe(200);
    expect(ping.body).toEqual({ typed: 4, total: 10 });

    const [aliceSees, bobSees] = await Promise.all([aliceLive.waitFor(isRaceProgress), bobLive.waitFor(isRaceProgress)]);
    for (const seen of [aliceSees, bobSees]) {
      expect(seen.data).toEqual({ challengeId: race, playerId: p("alice").id, player: "alice", typed: 4, total: 10 });
    }

    const bobPing = await progress(p("bob"), race, 7);
    expect(bobPing.status).toBe(200);
    const fromBob = await aliceLive.waitFor((e): e is Extract<LiveEvent, { type: "race.progress" }> => isRaceProgress(e) && e.data.playerId === p("bob").id);
    expect(fromBob.data.typed).toBe(7);

    const fractional = await progress(p("alice"), race, 1.5);
    expect([fractional.status, fractional.body.error]).toEqual([400, "invalid_progress"]);
    const negative = await progress(p("alice"), race, -1);
    expect([negative.status, negative.body.error]).toEqual([400, "invalid_progress"]);
    const outsider = await progress(p("carol"), race, 1);
    expect([outsider.status, outsider.body.error]).toEqual([409, "not_an_entrant"]);
  });

  test("a sloppy finish does not end the race; the first fully accurate finish wins it all", async () => {
    // A non-entrant cannot race in even while the race is live.
    const outsider = await attempt(p("carol"), race, "สวัสดีครับ");
    expect([outsider.status, outsider.body.error]).toEqual([409, "not_an_entrant"]);

    // Bob finishes first but sloppy: one code point misses, so the race continues.
    const bobGo = await attempt(p("bob"), race, "สวัสดีครัฟ", 8_000);
    expect(bobGo.status).toBe(200);
    expect(bobGo.body).toMatchObject({ typed: 10, matched: 9, accuracy: 0.9, won: false });
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    expect(row!.status).toBe("running");
    expect(row!.winnerId).toBeNull();

    // Alice finishes accurately: the server judges her the winner and settles at once.
    const aliceBefore = await balanceOf(p("alice"));
    const aliceGo = await attempt(p("alice"), race, "สวัสดีครับ", 12_000);
    expect(aliceGo.status).toBe(200);
    expect(aliceGo.body).toMatchObject({ accuracy: 1, won: true, prize: 100, pot: 20 });

    const after = await detail(adminCookie, race);
    expect(after.body).toMatchObject({ status: "settled", winner: "alice", racePhase: null });
    expect(await balanceOf(p("alice"))).toBe(aliceBefore + 100 + 20);
    expect(await balanceOf(p("bob"))).toBe(990);
    expect(await escrowBalance()).toBe(0);

    const [settled] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    expect(settled!.winnerId).toBe(p("alice").id);
    expect(settled!.payoutTransactionId).not.toBeNull();
    expect(settled!.revealedAt).not.toBeNull();

    // Both racers hear it live.
    const won = await aliceLive.waitFor(isNotification("challenge.won"));
    expect(won.notification.data).toMatchObject({ challengeId: race, prize: 100, pot: 20, total: 120 });
    const result = await bobLive.waitFor(isNotification("challenge.result"));
    expect(result.notification.data).toMatchObject({ challengeId: race, winner: "alice", refund: 0 });

    const started = (await auditKinds("race.started")).find((e) => e.payload.challengeId === race);
    expect(started).toMatchObject({ actor: { username: "admin" }, payload: { entrants: 2, timeLimitMs: 60_000 } });
    const settledEvent = (await auditKinds("challenge.settled")).find((e) => e.payload.challengeId === race);
    expect(settledEvent?.payload).toMatchObject({ outcome: "won", winner: "alice", prize: 100, pot: 20 });

    // After the finish nothing is accepted: not a late attempt, not a stray progress ping.
    const bobAgain = await attempt(p("bob"), race, "สวัสดีครับ");
    expect([bobAgain.status, bobAgain.body.error]).toEqual([409, "challenge_closed"]);
    const ping = await progress(p("alice"), race, 5);
    expect([ping.status, ping.body.error]).toEqual([409, "challenge_closed"]);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    aliceLive.close();
    bobLive.close();
  });
});

describe("nobody finishes accurately before the limit", () => {
  test("every fee is refunded and no prize is paid", async () => {
    const { body } = await createRace({ text: "ไม่มีใครแม่น", prize: 50, entryFee: 15, timeLimitMs: 30_000 });
    const race = body.id;
    expect((await join(p("frank"), race)).status).toBe(200);
    expect((await join(p("gina"), race)).status).toBe(200);
    expect(await escrowBalance()).toBe(30);

    const { status } = await start(race);
    expect(status).toBe(200);
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    clock = new Date(row!.startsAt!.getTime() + 100);

    // Both race, both finish sloppy.
    expect((await attempt(p("frank"), race, "ไม่มีใครแม่นๆ", 25_000)).status).toBe(200);
    expect((await attempt(p("gina"), race, "ไม่มีแม่น", 20_000)).status).toBe(200);
    const stillLive = await detail(adminCookie, race);
    expect(stillLive.body).toMatchObject({ status: "running", racePhase: "live" });

    // The limit passes: the next read sweeps the race into settlement with refunds only.
    clock = new Date(row!.startsAt!.getTime() + 30_000 + 100);
    const seen = (await (await env.request("/api/challenges", { cookie: p("frank").cookie })).json()) as { challenges: RaceBody[] };
    const settled = seen.challenges.find((c) => c.id === race)!;
    expect(settled).toMatchObject({ status: "settled", winner: null, racePhase: null });

    expect(await balanceOf(p("frank"))).toBe(1000);
    expect(await balanceOf(p("gina"))).toBe(1000);
    expect(await escrowBalance()).toBe(0);
    const [after] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    expect(after!.winnerId).toBeNull();
    expect(after!.payoutTransactionId).toBeNull();

    const refunds = (await auditKinds("challenge.settled")).find((e) => e.payload.challengeId === race);
    expect(refunds?.payload).toMatchObject({ outcome: "no_accurate_attempt", refunded: 30 });
    const prizeTx = await env.db.select({ id: ledgerTransactions.id }).from(ledgerTransactions).where(eq(ledgerTransactions.kind, "challenge_prize"));
    expect(prizeTx.find((t) => t.id === after!.payoutTransactionId)).toBeUndefined();

    // The bell tells each racer the race ended with refunds, and words it as a race.
    const notes = await env.request("/api/notifications?limit=30", { cookie: p("gina").cookie });
    const list = (await notes.json()) as { notifications: { kind: string; data: Record<string, unknown> }[] };
    expect(list.notifications.find((x) => x.kind === "challenge.result")?.data).toMatchObject({ challengeId: race, winner: null, refund: 15, race: true });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("an attempt after the limit is refused", async () => {
    const { body } = await createRace({ text: "สายเกินไป", prize: 10, entryFee: 0, timeLimitMs: 30_000 });
    const race = body.id;
    expect((await join(p("frank"), race)).status).toBe(200);
    await start(race);
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    clock = new Date(row!.startsAt!.getTime() + 30_000 + 100);
    // A read sweeps first, so the race is settled and the attempt is closed.
    await env.request("/api/challenges", { cookie: p("frank").cookie });
    const late = await attempt(p("frank"), race, "สายเกินไป");
    expect([late.status, late.body.error]).toEqual([409, "challenge_closed"]);
  });
});

describe("guards around starting and racing", () => {
  test("a race with no entrants cannot start", async () => {
    const { body } = await createRace({ text: "ล้อมโล่ง", prize: 5, entryFee: 0 });
    const r = await start(body.id);
    expect([r.status, r.body.error]).toEqual([409, "no_entrants"]);
  });

  test("start, progress and attempt refuse an async challenge", async () => {
    const async = await createAsync();
    const s = await start(async.id);
    expect([s.status, s.body.error]).toEqual([400, "not_a_race"]);
    const ping = await progress(p("alice"), async.id, 1);
    expect([ping.status, ping.body.error]).toEqual([400, "not_a_race"]);
  });

  test("a started race accepts no more joins until it settles", async () => {
    const { body } = await createRace({ text: "ปิดล้อม", prize: 5, entryFee: 0, timeLimitMs: 30_000 });
    const race = body.id;
    expect((await join(p("hank"), race)).status).toBe(200);
    expect((await start(race)).status).toBe(200);
    expect([ (await join(p("carol"), race)).status, await errorOf(await join(p("carol"), race)) ]).toEqual([409, "challenge_closed"]);
    // Once the race is live the entrant's progress flows.
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    clock = new Date(row!.startsAt!.getTime() + 100);
    const ping = await progress(p("hank"), race, 0);
    expect(ping.status).toBe(200);

    // A running race blocks the season end: clear every leftover lobby challenge first so the
    // only undecided Challenge left is this race.
    const left = (await (await env.request("/api/challenges", { cookie: p("hank").cookie })).json()) as { challenges: RaceBody[] };
    for (const c of left.challenges.filter((x) => x.status === "open")) {
      await env.request(`/api/admin/challenges/${c.id}/cancel`, { json: { reason: "clearing the field" }, cookie: adminCookie, method: "POST" });
    }
    const endR = await env.request("/api/admin/seasons/end", { json: { reason: "too soon" }, cookie: adminCookie });
    expect([endR.status, await errorOf(endR)]).toEqual([409, "open_challenges"]);
    clock = new Date(row!.startsAt!.getTime() + 30_000 + 100);
    await env.request("/api/challenges", { cookie: p("hank").cookie });
    const ended = await env.request("/api/admin/seasons/end", { json: { reason: "season over" }, cookie: adminCookie });
    expect(ended.status).toBe(200);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});

describe("cancelling a race mid-flight", () => {
  test("a cancelled running race refunds every racer, reveals nothing, and no longer blocks the season end", async () => {
    // The previous describe ended its season; this one runs on a fresh one.
    clock = new Date(START.getTime() + 10 * HOUR);
    const r = await env.request("/api/admin/seasons/start", { json: { reason: "race cancel season", startingBalance: 1000 }, cookie: adminCookie });
    expect(r.status).toBe(200);

    const { body } = await createRace({ text: "ยกเลิกกลางทาง", prize: 40, entryFee: 10, timeLimitMs: 30_000 });
    const race = body.id;
    expect((await join(p("frank"), race)).status).toBe(200);
    expect((await join(p("gina"), race)).status).toBe(200);
    expect(await balanceOf(p("frank"))).toBe(990);
    expect(await balanceOf(p("gina"))).toBe(990);
    expect(await escrowBalance()).toBe(20);

    const frankLive = env.openLive(p("frank").cookie);
    const ginaLive = env.openLive(p("gina").cookie);
    await Promise.all([frankLive.ready, ginaLive.ready]);

    const { status } = await start(race);
    expect(status).toBe(200);
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    expect(row!.status).toBe("running");

    // Cancel during the countdown (well before the reveal moment).
    clock = new Date(clock.getTime() + 500);
    const cancelled = await env.request(`/api/admin/challenges/${race}/cancel`, { json: { reason: "the text was broken" }, cookie: adminCookie });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({ refunded: 20, entrants: 2 });

    // Both racers are made whole; nobody wins.
    expect(await balanceOf(p("frank"))).toBe(1000);
    expect(await balanceOf(p("gina"))).toBe(1000);
    expect(await escrowBalance()).toBe(0);
    const [after] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    expect(after!.status).toBe("cancelled");
    expect(after!.cancelReason).toBe("the text was broken");
    expect(after!.winnerId).toBeNull();
    expect(after!.payoutTransactionId).toBeNull();

    // Well past the start moment the reveal still never fires: no race.started event, no text.
    clock = new Date(row!.startsAt!.getTime() + 1100);
    await Bun.sleep(2500);
    for (const live of [frankLive, ginaLive]) expect(live.events.some(isRaceStarted)).toBe(false);
    const seen = await detail(adminCookie, race);
    expect(seen.body).toMatchObject({ status: "cancelled", racePhase: null, text: null, winner: null });

    // The cancelled race accepts no progress and no attempts.
    const ping = await progress(p("frank"), race, 3);
    expect([ping.status, ping.body.error]).toEqual([409, "challenge_cancelled"]);
    const late = await attempt(p("frank"), race, "ยกเลิกกลางทาง");
    expect([late.status, late.body.error]).toEqual([409, "challenge_cancelled"]);

    // The bell tells each racer, carrying their refund.
    const notes = await env.request("/api/notifications?limit=30", { cookie: p("gina").cookie });
    const list = (await notes.json()) as { notifications: { kind: string; data: Record<string, unknown> }[] };
    expect(list.notifications.find((x) => x.kind === "challenge.cancelled")?.data).toMatchObject({
      challengeId: race,
      reason: "the text was broken",
      refund: 10,
    });

    // The cancelled race is no longer undecided, so the season can end.
    const endR = await env.request("/api/admin/seasons/end", { json: { reason: "wrapping up" }, cookie: adminCookie });
    expect(endR.status).toBe(200);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
    frankLive.close();
    ginaLive.close();
  });

  test("an already-settled race still refuses cancellation", async () => {
    clock = new Date(clock.getTime() + HOUR);
    const r = await env.request("/api/admin/seasons/start", { json: { reason: "one more season", startingBalance: 1000 }, cookie: adminCookie });
    expect(r.status).toBe(200);

    const { body } = await createRace({ text: "จบแล้ว", prize: 10, entryFee: 5, timeLimitMs: 30_000 });
    const race = body.id;
    expect((await join(p("hank"), race)).status).toBe(200);
    await start(race);
    const [row] = await env.db.select().from(challenges).where(eq(challenges.id, race));
    clock = new Date(row!.startsAt!.getTime() + 30_000 + 100);
    // A read sweeps the race into its refund settlement first.
    const seen = (await (await env.request("/api/challenges", { cookie: p("hank").cookie })).json()) as { challenges: RaceBody[] };
    expect(seen.challenges.find((c) => c.id === race)!.status).toBe("settled");

    const late = await env.request(`/api/admin/challenges/${race}/cancel`, { json: { reason: "too late" }, cookie: adminCookie });
    expect([late.status, await errorOf(late)]).toEqual([409, "challenge_closed"]);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});
