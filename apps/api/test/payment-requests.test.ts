import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { LiveEvent } from "@chips/core";
import { accounts, paymentRequestShares } from "../src/db/schema.ts";
import { findLedgerDiscrepancies } from "../src/ledger.ts";
import { cancelAllPendingRequests, payShare } from "../src/payment-requests.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

const START = new Date("2026-03-10T12:00:00Z");
let clock = START;
const HOUR = 60 * 60 * 1000;
const setClock = (iso: string | number) => {
  clock = typeof iso === "number" ? new Date(START.getTime() + iso) : new Date(iso);
};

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

const setStatus = (who: Player, status: "active" | "frozen") =>
  env.db.update(accounts).set({ status }).where(eq(accounts.id, who.id));

const balanceOf = async (who: Player): Promise<number> =>
  ((await (await env.request("/api/ledger/balance", { cookie: who.cookie })).json()) as { balance: number }).balance;

type Share = { id: string; payer: string; status: string };
type RequestBody = { id: string; amount: number; gameTag: string; createdAt: string; expiresAt: string; shares: Share[] };
type Incoming = { id: string; requestId: string; from: string; amount: number; gameTag: string; expiresAt: string };

const ask = (from: Player, json: Record<string, unknown>) => env.request("/api/requests", { json, cookie: from.cookie });
const create = async (from: Player, payers: string[], amount = 100, gameTag = "Pok Deng"): Promise<RequestBody> => {
  const response = await ask(from, { payers, amount, gameTag });
  expect(response.status).toBe(200);
  return (await response.json()) as RequestBody;
};
const shareOf = (request: RequestBody, payer: string): string => request.shares.find((s) => s.payer === payer)!.id;
const act = (who: Player, action: "pay" | "decline" | "cancel", shareId: string) =>
  env.request(`/api/requests/shares/${shareId}/${action}`, { method: "POST", cookie: who.cookie });
const incoming = async (who: Player): Promise<Incoming[]> =>
  ((await (await env.request("/api/requests/incoming", { cookie: who.cookie })).json()) as { requests: Incoming[] }).requests;
const mine = async (who: Player): Promise<RequestBody[]> =>
  ((await (await env.request("/api/requests/mine", { cookie: who.cookie })).json()) as { requests: RequestBody[] }).requests;
const errorOf = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;

type AuditEvent = { kind: string; actor: { username: string } | null; subject: { username: string } | null; payload: Record<string, unknown> };
const auditKinds = async (kind: string): Promise<AuditEvent[]> => {
  const response = await env.request(`/api/audit?kind=${kind}&limit=100`, { cookie: adminCookie });
  return ((await response.json()) as { events: AuditEvent[] }).events;
};

/** A notification of this kind; with `tag`, only the one about that game tag (older events may still be draining). */
const isNotification =
  (kind: string, tag?: string) =>
  (e: LiveEvent): e is Extract<LiveEvent, { type: "notification" }> =>
    e.type === "notification" &&
    e.notification.kind === kind &&
    (tag === undefined || ("gameTag" in e.notification.data && e.notification.data.gameTag === tag));

beforeAll(async () => {
  env = await createTestEnv({ now: () => clock });
  adminCookie = await env.loginAsAdmin();
  for (const name of ["alice", "bob", "carol", "dave", "erin", "frank", "gina", "hank", "ivy", "joe", "kim", "lee", "poor"]) {
    players[name] = await seedPlayer(name);
  }
  await env.seedAccount({ username: "boss", password: PASSWORD, role: "admin", status: "active" });
});
afterAll(() => env.dispose());

describe("creating a request", () => {
  test("is refused before a season starts", async () => {
    const r = await ask(p("alice"), { payers: ["bob"], amount: 10, gameTag: "Poker" });
    expect(r.status).toBe(409);
    expect(await errorOf(r)).toBe("no_active_season");
  });

  test("a season starts", async () => {
    const r = await env.request("/api/admin/seasons/start", { json: { reason: "test", startingBalance: 1000 }, cookie: adminCookie });
    expect(r.status).toBe(200);
  });

  test("makes one pending share per payer, with the tag normalized and 24h expiry", async () => {
    const request = await create(p("alice"), [" Bob", "carol", "BOB"], 150, "  pok   deng ");
    expect(request).toMatchObject({ amount: 150, gameTag: "pok deng", createdAt: START.toISOString() });
    expect(request.expiresAt).toBe(new Date(START.getTime() + 24 * HOUR).toISOString());
    expect(request.shares.map((s) => [s.payer, s.status])).toEqual([
      ["bob", "pending"],
      ["carol", "pending"],
    ]);
    // Nobody paid anything yet.
    expect(await balanceOf(p("bob"))).toBe(1000);
    expect(await balanceOf(p("alice"))).toBe(1000);
  });

  test("each payer sees it as incoming, the requester does not", async () => {
    const [seen] = await incoming(p("bob"));
    expect(seen).toMatchObject({ from: "alice", amount: 150, gameTag: "pok deng" });
    expect(await incoming(p("alice"))).toEqual([]);
    expect(await incoming(p("dave"))).toEqual([]);
  });

  test("writes a request.created audit event per payer", async () => {
    const events = await auditKinds("request.created");
    const forAlice = events.filter((e) => e.actor?.username === "alice");
    expect(forAlice.map((e) => e.subject?.username).sort()).toEqual(["bob", "carol"]);
    expect(forAlice[0]!.payload).toMatchObject({ amount: 150, gameTag: "pok deng" });
  });

  test("refuses asking yourself", async () => {
    const r = await ask(p("alice"), { payers: ["bob", "Alice"], amount: 10, gameTag: "x" });
    expect(r.status).toBe(400);
    expect(await errorOf(r)).toBe("cannot_request_from_self");
  });

  test("refuses asking an admin, a frozen account or someone unknown", async () => {
    const admin = await ask(p("alice"), { payers: ["boss"], amount: 10, gameTag: "x" });
    expect([admin.status, await errorOf(admin)]).toEqual([400, "payer_is_admin"]);

    await setStatus(p("dave"), "frozen");
    const frozen = await ask(p("alice"), { payers: ["bob", "dave"], amount: 10, gameTag: "x" });
    expect([frozen.status, await errorOf(frozen)]).toEqual([409, "payer_not_active"]);
    await setStatus(p("dave"), "active");

    const unknown = await ask(p("alice"), { payers: ["nobody"], amount: 10, gameTag: "x" });
    expect([unknown.status, await errorOf(unknown)]).toEqual([404, "payer_not_found"]);
    // A refused request left nothing behind: no pending share for bob from the refused calls.
    expect((await incoming(p("bob"))).length).toBe(1);
  });

  test("a frozen requester and an admin cannot ask", async () => {
    await setStatus(p("erin"), "frozen");
    const frozen = await ask(p("erin"), { payers: ["bob"], amount: 10, gameTag: "x" });
    expect([frozen.status, await errorOf(frozen)]).toEqual([403, "account_frozen"]);
    await setStatus(p("erin"), "active");

    const { cookie } = await env.login("boss", PASSWORD, nextIp());
    const r = await env.request("/api/requests", { json: { payers: ["bob"], amount: 10, gameTag: "x" }, cookie: cookie! });
    expect(r.status).toBe(403);
  });

  test("validates amount, tag and payer count", async () => {
    const bad = async (json: Record<string, unknown>) => {
      const r = await ask(p("alice"), json);
      return [r.status, await errorOf(r)];
    };
    expect(await bad({ payers: ["bob"], amount: 0, gameTag: "x" })).toEqual([400, "invalid_amount"]);
    expect(await bad({ payers: ["bob"], amount: "ten", gameTag: "x" })).toEqual([400, "invalid_amount"]);
    expect(await bad({ payers: ["bob"], amount: 10, gameTag: "  " })).toEqual([400, "game_tag_required"]);
    expect(await bad({ payers: ["bob"], amount: 10, gameTag: "x".repeat(40) })).toEqual([400, "game_tag_too_long"]);
    expect(await bad({ payers: [], amount: 10, gameTag: "x" })).toEqual([400, "payers_required"]);
    expect(await bad({ payers: Array.from({ length: 11 }, (_, i) => `u${i}`), amount: 10, gameTag: "x" })).toEqual([
      400,
      "too_many_payers",
    ]);
  });
});

describe("paying", () => {
  test("makes a real game transfer with the request's tag, linked to the share", async () => {
    const [request] = (await mine(p("alice"))).filter((r) => r.gameTag === "pok deng");
    const shareId = shareOf(request!, "bob");
    const r = await act(p("bob"), "pay", shareId);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: "paid", balance: 850 });
    expect(await balanceOf(p("bob"))).toBe(850);
    expect(await balanceOf(p("alice"))).toBe(1150);

    const [row] = await env.db.select().from(paymentRequestShares).where(eq(paymentRequestShares.id, shareId));
    expect(row!.status).toBe("paid");
    expect(row!.transactionId).not.toBeNull();

    const history = (await (await env.request("/api/ledger/history", { cookie: p("bob").cookie })).json()) as {
      entries: { kind: string; amount: number; gameTag?: string | null }[];
    };
    expect(history.entries[0]).toMatchObject({ kind: "game", amount: -150 });

    const settled = (await auditKinds("chips.game_settled")).find((e) => e.actor?.username === "bob");
    expect(settled?.payload).toMatchObject({ gameTag: "pok deng", transactionKind: "game" });
    const paid = (await auditKinds("request.paid")).find((e) => e.actor?.username === "bob");
    expect(paid).toMatchObject({ subject: { username: "alice" } });
    expect(paid?.payload).toMatchObject({ transactionId: row!.transactionId });
  });

  test("the game tag shows up in tag suggestions like any game transfer", async () => {
    const r = await env.request("/api/game-tags?q=pok", { cookie: p("alice").cookie });
    expect(((await r.json()) as { tags: { label: string }[] }).tags.map((t) => t.label)).toContain("pok deng");
  });

  test("paying the same share twice is refused and moves nothing", async () => {
    const [request] = (await mine(p("alice"))).filter((r) => r.gameTag === "pok deng");
    const r = await act(p("bob"), "pay", shareOf(request!, "bob"));
    expect([r.status, await errorOf(r)]).toEqual([409, "already_paid"]);
    expect(await balanceOf(p("bob"))).toBe(850);
  });

  test("shares are independent: carol still owes", async () => {
    const [seen] = await incoming(p("carol"));
    expect(seen?.from).toBe("alice");
    expect(await incoming(p("bob"))).toEqual([]);
  });

  test("another player cannot pay, decline or see someone else's share", async () => {
    const [request] = (await mine(p("alice"))).filter((r) => r.gameTag === "pok deng");
    const shareId = shareOf(request!, "carol");
    for (const action of ["pay", "decline"] as const) {
      const r = await act(p("dave"), action, shareId);
      expect([r.status, await errorOf(r)]).toEqual([404, "request_not_found"]);
    }
    const cancel = await act(p("dave"), "cancel", shareId);
    expect(cancel.status).toBe(404);
    expect(await balanceOf(p("carol"))).toBe(1000);
  });

  test("too few chips is refused with a hint to ask for a loan, and the share stays pending", async () => {
    const request = await create(p("alice"), ["poor"], 5000, "Big pot");
    const r = await act(p("poor"), "pay", shareOf(request, "poor"));
    expect([r.status, await errorOf(r)]).toEqual([409, "insufficient_for_request"]);
    expect(await balanceOf(p("poor"))).toBe(1000);
    expect((await incoming(p("poor"))).some((i) => i.requestId === request.id)).toBe(true);
  });

  test("a frozen payer cannot pay", async () => {
    const request = await create(p("alice"), ["frank"], 10, "Frozen pay");
    await setStatus(p("frank"), "frozen");
    const r = await act(p("frank"), "pay", shareOf(request, "frank"));
    expect([r.status, await errorOf(r)]).toEqual([403, "account_frozen"]);
    await setStatus(p("frank"), "active");
  });

  test("a frozen requester cannot be paid; the share stays pending", async () => {
    const request = await create(p("gina"), ["hank"], 10, "Frozen requester");
    await setStatus(p("gina"), "frozen");
    const r = await act(p("hank"), "pay", shareOf(request, "hank"));
    expect(r.status).toBe(409);
    expect(await balanceOf(p("hank"))).toBe(1000);
    await setStatus(p("gina"), "active");
    expect((await act(p("hank"), "pay", shareOf(request, "hank"))).status).toBe(200);
  });

  test("ten taps at once on the same share pay it exactly once", async () => {
    const request = await create(p("ivy"), ["joe"], 100, "Race");
    const shareId = shareOf(request, "joe");
    const results = await Promise.all(Array.from({ length: 10 }, () => act(p("joe"), "pay", shareId)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);
    expect(await balanceOf(p("joe"))).toBe(900);
    expect(await balanceOf(p("ivy"))).toBe(1100);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("pay racing decline and cancel settles the share once", async () => {
    const request = await create(p("kim"), ["lee"], 100, "Three way");
    const shareId = shareOf(request, "lee");
    const results = await Promise.all([
      act(p("lee"), "pay", shareId),
      act(p("lee"), "decline", shareId),
      act(p("kim"), "cancel", shareId),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const [row] = await env.db.select().from(paymentRequestShares).where(eq(paymentRequestShares.id, shareId));
    const paid = row!.status === "paid";
    expect(await balanceOf(p("lee"))).toBe(paid ? 900 : 1000);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});

describe("declining and cancelling", () => {
  test("a payer declines: the share closes, nothing moves, an audit event is written", async () => {
    const request = await create(p("alice"), ["dave"], 40, "Decline me");
    const r = await act(p("dave"), "decline", shareOf(request, "dave"));
    expect(await r.json()).toEqual({ status: "declined" });
    expect(await balanceOf(p("dave"))).toBe(1000);
    expect((await auditKinds("request.declined")).some((e) => e.actor?.username === "dave" && e.subject?.username === "alice")).toBe(true);

    const again = await act(p("dave"), "pay", shareOf(request, "dave"));
    expect([again.status, await errorOf(again)]).toEqual([409, "already_declined"]);
    expect(await incoming(p("dave"))).toEqual([]);
  });

  test("the requester cancels one share; the other payer can still pay", async () => {
    const request = await create(p("alice"), ["erin", "frank"], 25, "Cancel one");
    const r = await act(p("alice"), "cancel", shareOf(request, "erin"));
    expect(await r.json()).toEqual({ status: "cancelled" });
    const events = await auditKinds("request.cancelled");
    expect(events.some((e) => e.actor?.username === "alice" && e.subject?.username === "erin")).toBe(true);

    const refused = await act(p("erin"), "pay", shareOf(request, "erin"));
    expect([refused.status, await errorOf(refused)]).toEqual([409, "request_cancelled"]);
    expect((await act(p("frank"), "pay", shareOf(request, "frank"))).status).toBe(200);

    const view = (await mine(p("alice"))).find((x) => x.id === request.id)!;
    expect(view.shares.map((s) => [s.payer, s.status])).toEqual([
      ["erin", "cancelled"],
      ["frank", "paid"],
    ]);
  });

  test("cancelling the whole request cancels only the unpaid parts", async () => {
    const request = await create(p("alice"), ["gina", "hank", "ivy"], 10, "Cancel all");
    expect((await act(p("hank"), "pay", shareOf(request, "hank"))).status).toBe(200);
    const r = await env.request(`/api/requests/${request.id}/cancel`, { method: "POST", cookie: p("alice").cookie });
    expect(await r.json()).toEqual({ cancelled: 2 });
    const view = (await mine(p("alice"))).find((x) => x.id === request.id)!;
    expect(view.shares.map((s) => s.status)).toEqual(["cancelled", "paid", "cancelled"]);

    const second = await env.request(`/api/requests/${request.id}/cancel`, { method: "POST", cookie: p("alice").cookie });
    expect([second.status, await errorOf(second)]).toEqual([409, "nothing_to_cancel"]);
  });

  test("a paid share cannot be cancelled, and only the requester can cancel", async () => {
    const request = await create(p("alice"), ["joe"], 10, "Paid cancel");
    expect((await act(p("joe"), "pay", shareOf(request, "joe"))).status).toBe(200);
    const late = await act(p("alice"), "cancel", shareOf(request, "joe"));
    expect([late.status, await errorOf(late)]).toEqual([409, "already_paid"]);

    const other = await create(p("alice"), ["kim"], 10, "Not yours");
    const stranger = await env.request(`/api/requests/${other.id}/cancel`, { method: "POST", cookie: p("kim").cookie });
    expect(stranger.status).toBe(404);
  });
});

describe("expiry at 24 hours, derived from the creation time", () => {
  test("a share is payable until 24h, then refused with no sweeper having run", async () => {
    setClock("2026-03-12T00:00:00Z");
    const request = await create(p("alice"), ["bob", "carol"], 60, "Expiry");
    const createdAt = clock;
    const bobShare = shareOf(request, "bob");
    const carolShare = shareOf(request, "carol");

    // Move to one millisecond before expiry: still payable.
    clock = new Date(createdAt.getTime() + 24 * HOUR - 1);
    expect((await act(p("bob"), "pay", bobShare)).status).toBe(200);

    // At exactly 24h, call the pay function directly: no route, no sweep, nothing has marked it expired.
    clock = new Date(createdAt.getTime() + 24 * HOUR);
    const [before] = await env.db.select().from(paymentRequestShares).where(eq(paymentRequestShares.id, carolShare));
    expect(before!.status).toBe("pending");
    const direct = await payShare(env.db, clock, p("carol").id, carolShare);
    expect(direct).toEqual({ ok: false, code: 409, error: "request_expired" });
    const [after] = await env.db.select().from(paymentRequestShares).where(eq(paymentRequestShares.id, carolShare));
    expect(after!.status).toBe("pending");
    expect(await balanceOf(p("carol"))).toBe(1000);
  });

  test("over HTTP: expired parts cannot be paid, declined or cancelled and leave the incoming list", async () => {
    setClock("2026-03-14T00:00:00Z");
    const request = await create(p("alice"), ["dave"], 60, "Expiry http");
    const shareId = shareOf(request, "dave");
    clock = new Date(clock.getTime() + 25 * HOUR);

    for (const [who, action] of [[p("dave"), "pay"], [p("dave"), "decline"], [p("alice"), "cancel"]] as const) {
      const r = await act(who, action, shareId);
      expect([r.status, await errorOf(r)]).toEqual([409, "request_expired"]);
    }
    expect(await incoming(p("dave"))).toEqual([]);
    expect(await balanceOf(p("dave"))).toBe(1000);
    const view = (await mine(p("alice"))).find((x) => x.id === request.id)!;
    expect(view.shares[0]!.status).toBe("expired");
  });

  test("expiry writes one audit event per expired share, however often it is looked at", async () => {
    setClock("2026-03-20T00:00:00Z");
    const request = await create(p("alice"), ["erin"], 5, "Expiry audit");
    clock = new Date(clock.getTime() + 30 * HOUR);
    await incoming(p("erin"));
    await incoming(p("erin"));
    await mine(p("alice"));
    const expired = (await auditKinds("request.expired")).filter((e) => e.payload.requestId === request.id);
    expect(expired).toHaveLength(1);
    expect(expired[0]).toMatchObject({ subject: { username: "erin" } });
    const [row] = await env.db.select().from(paymentRequestShares).where(eq(paymentRequestShares.id, shareOf(request, "erin")));
    expect(row!.status).toBe("expired");
  });
});

describe("season end hook", () => {
  test("cancelAllPendingRequests cancels what is pending, expires what is late, and leaves paid shares", async () => {
    setClock("2026-04-01T00:00:00Z");
    const old = await create(p("alice"), ["bob"], 5, "Old");
    clock = new Date(clock.getTime() + 30 * HOUR);
    const fresh = await create(p("alice"), ["carol", "dave"], 5, "Fresh");
    expect((await act(p("dave"), "pay", shareOf(fresh, "dave"))).status).toBe(200);

    const cancelled = await env.db.transaction((tx) => cancelAllPendingRequests(tx, clock));
    expect(cancelled).toBe(1);

    const view = await mine(p("alice"));
    const status = (id: string, payer: string) => view.find((x) => x.id === id)!.shares.find((s) => s.payer === payer)!.status;
    expect(status(old.id, "bob")).toBe("expired");
    expect(status(fresh.id, "carol")).toBe("cancelled");
    expect(status(fresh.id, "dave")).toBe("paid");
    const events = await auditKinds("request.cancelled");
    expect(events.some((e) => e.payload.reason === "season_ended" && e.subject?.username === "carol")).toBe(true);
    expect(await env.db.transaction((tx) => cancelAllPendingRequests(tx, clock))).toBe(0);
  });
});

describe("live notifications", () => {
  test("create, pay, decline and cancel each tell the other side", async () => {
    setClock("2026-05-01T00:00:00Z");
    const payerLive = env.openLive(p("lee").cookie);
    const requesterLive = env.openLive(p("kim").cookie);
    await Promise.all([payerLive.ready, requesterLive.ready]);

    const request = await create(p("kim"), ["lee"], 10, "Live one");
    const received = await payerLive.waitFor(isNotification("request.received", "Live one"));
    expect(received.notification.data).toMatchObject({ from: "kim", amount: 10, gameTag: "Live one" });

    expect((await act(p("lee"), "pay", shareOf(request, "lee"))).status).toBe(200);
    const paid = await requesterLive.waitFor(isNotification("request.paid", "Live one"));
    expect(paid.notification.data).toMatchObject({ from: "lee", amount: 10 });
    // The requester gets one bell entry for a paid request, not also a transfer.received.
    await Bun.sleep(200);
    expect(requesterLive.events.some(isNotification("transfer.received"))).toBe(false);

    const second = await create(p("kim"), ["lee"], 20, "Live two");
    expect((await act(p("lee"), "decline", shareOf(second, "lee"))).status).toBe(200);
    const declined = await requesterLive.waitFor(isNotification("request.declined", "Live two"));
    expect(declined.notification.data).toMatchObject({ from: "lee", amount: 20 });

    const third = await create(p("kim"), ["lee"], 30, "Live three");
    expect((await act(p("kim"), "cancel", shareOf(third, "lee"))).status).toBe(200);
    const cancelled = await payerLive.waitFor(isNotification("request.cancelled", "Live three"));
    expect(cancelled.notification.data).toMatchObject({ from: "kim" });

    payerLive.close();
    requesterLive.close();
  });
});
