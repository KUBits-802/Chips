import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { FeedItem, LiveEvent, NotificationView } from "@chips/core";
import { accounts, liveOutbox, notifications } from "../src/db/schema.ts";
import { drainOutbox, notify } from "../src/live.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let n = 0;
const nextIp = () => `10.9.${Math.floor(++n / 250)}.${n % 250}`;
const PASSWORD = "a decent password";

type Player = { id: string; cookie: string; username: string };
const players: Record<string, Player> = {};
const p = (name: string): Player => players[name]!;

const seedPlayer = async (username: string, status: "active" | "pending" = "active"): Promise<Player> => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return { id: row!.id, cookie: cookie!, username };
};

const send = (from: Player, json: Record<string, unknown>) => env.request("/api/transfers", { json, cookie: from.cookie });

const isBalance = (e: LiveEvent): e is Extract<LiveEvent, { type: "balance" }> => e.type === "balance";
const isNotification = (e: LiveEvent): e is Extract<LiveEvent, { type: "notification" }> => e.type === "notification";
const isFeed = (e: LiveEvent): e is Extract<LiveEvent, { type: "feed" }> => e.type === "feed";
const isHello = (e: LiveEvent): e is Extract<LiveEvent, { type: "hello" }> => e.type === "hello";
const hasBalance = (balance: number) => (e: LiveEvent): e is Extract<LiveEvent, { type: "balance" }> =>
  e.type === "balance" && e.balance === balance;

const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

type NotificationList = { notifications: NotificationView[]; unread: number };
const listNotifications = async (who: Player): Promise<NotificationList> => {
  const response = await env.request("/api/notifications", { cookie: who.cookie });
  expect(response.status).toBe(200);
  return (await response.json()) as NotificationList;
};

beforeAll(async () => {
  env = await createTestEnv();
  for (const name of ["alice", "bob", "carol", "dave"]) players[name] = await seedPlayer(name);
  players.waiting = await seedPlayer("waiting", "pending");
  const adminCookie = await env.loginAsAdmin();
  const started = await env.request("/api/admin/seasons/start", {
    json: { reason: "test", startingBalance: 1000 },
    cookie: adminCookie,
  });
  expect(started.status).toBe(200);
});
afterAll(() => env.dispose());

describe("who may connect", () => {
  test("a signed-out client is refused", async () => {
    expect(await env.openLive().ready).toBe("rejected");
  });

  test("a pending account is refused", async () => {
    expect(await env.openLive(p("waiting").cookie).ready).toBe("rejected");
  });

  test("a member gets a hello read from Postgres", async () => {
    const live = env.openLive(p("alice").cookie);
    expect(await live.ready).toBe("open");
    const hello = await live.waitFor(isHello);
    expect(hello).toEqual({ type: "hello", balance: 1000, unread: 0 });
  });

  test("an admin connects and has no balance", async () => {
    const live = env.openLive(await env.loginAsAdmin());
    expect(await live.ready).toBe("open");
    expect(await live.waitFor(isHello)).toEqual({ type: "hello", balance: null, unread: 0 });
  });
});

describe("a transfer", () => {
  test("pushes a balance update and a notification to the recipient, and only the balance to the sender", async () => {
    const alice = env.openLive(p("alice").cookie);
    const bob = env.openLive(p("bob").cookie);
    const carol = env.openLive(p("carol").cookie);
    await Promise.all([alice.ready, bob.ready, carol.ready]);
    await Promise.all([alice.waitFor(isHello), bob.waitFor(isHello), carol.waitFor(isHello)]);

    const sent = await send(p("alice"), { kind: "transfer", to: "bob", amount: 250, note: "lunch" });
    expect(sent.status).toBe(200);

    expect((await bob.waitFor(hasBalance(1250))).balance).toBe(1250);
    const arrived = await bob.waitFor(isNotification);
    expect(arrived.notification).toMatchObject({
      kind: "transfer.received",
      read: false,
      data: { from: "alice", amount: 250, note: "lunch" },
    });
    await alice.waitFor(hasBalance(750));

    await settle();
    expect(alice.events.some(isNotification)).toBe(false);
    expect(carol.events.some((e) => isBalance(e) || isNotification(e) || isFeed(e))).toBe(false);
  });

  test("a game transfer carries the game tag", async () => {
    const bob = env.openLive(p("bob").cookie);
    await bob.waitFor(isHello);
    await send(p("carol"), { kind: "game", to: "bob", amount: 10, gameTag: "Poker" });
    const arrived = await bob.waitFor(isNotification);
    expect(arrived.notification).toMatchObject({ kind: "transfer.received", data: { from: "carol", amount: 10, gameTag: "Poker" } });
  });

  test("a failed transfer sends nothing", async () => {
    const dave = env.openLive(p("dave").cookie);
    const alice = env.openLive(p("alice").cookie);
    await Promise.all([dave.waitFor(isHello), alice.waitFor(isHello)]);
    const refused = await send(p("alice"), { kind: "transfer", to: "dave", amount: 999999 });
    expect(refused.status).toBe(409);
    await settle();
    expect(dave.events.filter((e) => !isHello(e))).toEqual([]);
    expect(alice.events.filter((e) => !isHello(e))).toEqual([]);
  });
});

describe("a tip", () => {
  test("notifies the recipient and shows in every member's public feed", async () => {
    const bob = env.openLive(p("bob").cookie);
    const carol = env.openLive(p("carol").cookie);
    const admin = env.openLive(await env.loginAsAdmin());
    await Promise.all([bob.waitFor(isHello), carol.waitFor(isHello), admin.waitFor(isHello)]);

    const sent = await send(p("alice"), { kind: "tip", to: "bob", amount: 50, note: "nice hand" });
    expect(sent.status).toBe(200);

    const arrived = await bob.waitFor((e): e is Extract<LiveEvent, { type: "notification" }> => isNotification(e) && e.notification.kind === "tip.received");
    expect(arrived.notification.data).toMatchObject({ from: "alice", amount: 50, message: "nice hand" });

    const expected: Partial<FeedItem> = { kind: "tip", from: "alice", to: "bob", amount: 50, message: "nice hand" };
    for (const watcher of [bob, carol, admin]) expect((await watcher.waitFor(isFeed)).item).toMatchObject(expected);

    await settle();
    expect(carol.events.some(isNotification)).toBe(false);
    expect(carol.events.some(isBalance)).toBe(false);
  });
});

describe("rollback", () => {
  test("a rolled-back transaction never sends or stores a notification", async () => {
    const bob = env.openLive(p("bob").cookie);
    await bob.waitFor(isHello);
    const before = await listNotifications(p("bob"));

    await expect(
      env.db.transaction(async (tx) => {
        await notify(tx, p("bob").id, { kind: "tip.received", data: { from: "ghost", amount: 1, transactionId: "x" } });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    await settle();
    expect(bob.events.filter((e) => !isHello(e))).toEqual([]);
    expect(await listNotifications(p("bob"))).toEqual(before);
    expect(await env.db.select().from(liveOutbox)).toEqual([]);
  });

  test("a transfer that rolls back after posting sends no balance event", async () => {
    const dave = env.openLive(p("dave").cookie);
    await dave.waitFor(isHello);
    const { postTransaction } = await import("../src/ledger.ts");
    const { move } = await import("@chips/core");
    await expect(
      env.db.transaction(async (tx) => {
        const posted = await postTransaction(tx, {
          kind: "transfer",
          actorId: p("alice").id,
          entries: move({ kind: "player", id: p("alice").id }, { kind: "player", id: p("dave").id }, 5),
        });
        expect(posted.ok).toBe(true);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");
    await settle();
    expect(dave.events.filter((e) => !isHello(e))).toEqual([]);
  });
});

describe("the notification list", () => {
  test("is read back from Postgres, newest first, and marks read", async () => {
    const before = await listNotifications(p("bob"));
    expect(before.notifications.map((x) => x.kind)).toEqual(["tip.received", "transfer.received", "transfer.received"]);
    expect(before.unread).toBe(3);

    const first = before.notifications[0]!;
    const one = await env.request("/api/notifications/read", { json: { ids: [first.id] }, cookie: p("bob").cookie });
    expect(await one.json()).toEqual({ unread: 2 });

    const all = await env.request("/api/notifications/read", { json: {}, cookie: p("bob").cookie });
    expect(await all.json()).toEqual({ unread: 0 });
    const after = await listNotifications(p("bob"));
    expect(after.notifications.every((x) => x.read)).toBe(true);
  });

  test("a player never reads or marks another player's notifications", async () => {
    const bobs = (await listNotifications(p("bob"))).notifications;
    expect((await listNotifications(p("carol"))).notifications).toEqual([]);
    await env.db.update(notifications).set({ readAt: null }).where(eq(notifications.accountId, p("bob").id));
    const attempt = await env.request("/api/notifications/read", { json: { ids: bobs.map((x) => x.id) }, cookie: p("carol").cookie });
    expect(await attempt.json()).toEqual({ unread: 0 });
    expect((await listNotifications(p("bob"))).unread).toBe(3);
  });

  test("requires a signed-in member", async () => {
    expect((await env.request("/api/notifications")).status).toBe(401);
    expect((await env.request("/api/notifications", { cookie: p("waiting").cookie })).status).toBe(403);
  });
});

describe("losing Valkey", () => {
  test("an event that cannot be published stays in the outbox and goes out when publishing works again", async () => {
    // One database transaction that we roll back: the hub's own drain cannot see these rows.
    await env.db
      .transaction(async (tx) => {
        await tx.insert(liveOutbox).values({ target: "public", event: { type: "balance", balance: 1 } });
        const failing = async () => {
          throw new Error("valkey is down");
        };
        expect(await drainOutbox(tx, failing)).toBe("failed");
        expect(await tx.select().from(liveOutbox)).toHaveLength(1);

        const published: string[] = [];
        expect(await drainOutbox(tx, async (m) => void published.push(m))).toBe("drained");
        expect(published).toHaveLength(1);
        expect(JSON.parse(published[0]!)).toEqual({ target: "public", event: { type: "balance", balance: 1 } });
        expect(await tx.select().from(liveOutbox)).toEqual([]);
        throw new Error("rollback");
      })
      .catch((e: Error) => expect(e.message).toBe("rollback"));
  });

  test("chips and notifications live in Postgres: a client that was offline reads them back on connect", async () => {
    const sent = await send(p("alice"), { kind: "transfer", to: "dave", amount: 100 });
    expect(sent.status).toBe(200);
    const dave = env.openLive(p("dave").cookie);
    expect(await dave.waitFor(isHello)).toEqual({ type: "hello", balance: 1100, unread: 1 });
    expect((await listNotifications(p("dave"))).notifications[0]).toMatchObject({ kind: "transfer.received", data: { amount: 100 } });
  });
});

describe("a restart", () => {
  test("a client reconnecting to a restarted app gets the true balance and unread count", async () => {
    await env.restart();
    const cookie = (await env.login("dave", PASSWORD, nextIp())).cookie!;
    const live = env.openLive(cookie);
    expect(await live.waitFor(isHello)).toMatchObject({ balance: 1100, unread: 1 });
    await send({ ...p("alice") }, { kind: "transfer", to: "dave", amount: 1 });
    await live.waitFor(hasBalance(1101));
  });
});
