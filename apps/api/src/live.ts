import { RedisClient } from "bun";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type {
  FeedItem,
  LiveEvent,
  LiveTarget,
  NotificationEvent,
  NotificationView,
} from "@chips/core";
import type { Db, Tx } from "./db/client.ts";
import { liveOutbox, notifications } from "./db/schema.ts";
import type { Keys, Valkey } from "./valkey.ts";

/*
 * Live updates in three steps.
 *
 *   1. Inside the caller's database transaction, `notify` / `publishBalance` / `publishFeed` write rows:
 *      a `notifications` row (the bell list) and a `live_outbox` row (the event to push).
 *      If the transaction rolls back, both vanish. Nothing was ever sent.
 *   2. Once the transaction commits, Postgres delivers the `pg_notify` sent by the same transaction.
 *      Every app instance listening wakes up, takes outbox rows with `FOR UPDATE SKIP LOCKED`,
 *      publishes them to Valkey and deletes them. A 2 second sweep covers a missed wake-up and a Valkey outage.
 *   3. Every instance is subscribed to the Valkey channel and forwards each message to its own
 *      sockets: the target account's, or all of them for "public".
 *
 * Valkey only carries the push. Chips, notifications and the outbox live in Postgres, and a socket
 * reads its starting state from Postgres when it connects.
 */

const PG_CHANNEL = "chips_live";
const SWEEP_MS = 2000;

type Handle = Db | Tx;

const enqueue = async (tx: Tx, target: LiveTarget, event: LiveEvent): Promise<void> => {
  await tx.insert(liveOutbox).values({ target: target === "public" ? "public" : target.account, event });
  await tx.execute(sql`select pg_notify(${PG_CHANNEL}, '')`);
};

type NotificationRow = typeof notifications.$inferSelect;

const toView = (row: NotificationRow): NotificationView =>
  ({
    id: row.id,
    kind: row.kind,
    data: row.data,
    at: row.createdAt.toISOString(),
    read: row.readAt !== null,
  }) as NotificationView;

/**
 * Add a notification to a player's bell and push it live. Call it inside the transaction of the thing
 * that caused it. It is sent only if that transaction commits.
 */
export const notify = async (tx: Tx, accountId: string, event: NotificationEvent): Promise<NotificationView> => {
  const [row] = await tx
    .insert(notifications)
    .values({ accountId, kind: event.kind, data: event.data })
    .returning();
  if (!row) throw new Error("notification insert returned no row");
  const view = toView(row);
  await enqueue(tx, { account: accountId }, { type: "notification", notification: view });
  return view;
};

/** Tell a player their Balance changed. `postTransaction` calls this for every player it touches. */
export const publishBalance = (tx: Tx, accountId: string, balance: number): Promise<void> =>
  enqueue(tx, { account: accountId }, { type: "balance", balance });

/** Show an item in every connected member's public feed. */
export const publishFeed = (tx: Tx, item: FeedItem): Promise<void> => enqueue(tx, "public", { type: "feed", item });

/**
 * Push a live event to one account's sockets (or every socket for "public") without adding a bell
 * notification. Used for ephemeral content that is not a record — a Live race's text reveal and
 * progress. Call inside the transaction of the thing that caused it.
 */
export const publish = (tx: Tx, target: LiveTarget, event: LiveEvent): Promise<void> => enqueue(tx, target, event);

/**
 * Publish waiting outbox rows, oldest first, and delete them. Publishing and deleting share one
 * transaction: if `publish` throws, the rows stay for the next attempt.
 */
export const drainOutbox = async (
  handle: Handle,
  publish: (message: string) => Promise<unknown>,
): Promise<"drained" | "failed"> => {
  try {
    for (;;) {
      const count = await handle.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(liveOutbox)
          .orderBy(asc(liveOutbox.id))
          .limit(100)
          .for("update", { skipLocked: true });
        for (const row of rows) await publish(JSON.stringify({ target: row.target, event: row.event }));
        if (rows.length > 0) {
          await tx.delete(liveOutbox).where(inArray(liveOutbox.id, rows.map((r) => r.id)));
        }
        return rows.length;
      });
      if (count === 0) return "drained";
    }
  } catch {
    return "failed";
  }
};

export const unreadCount = async (db: Handle, accountId: string): Promise<number> => {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.accountId, accountId), isNull(notifications.readAt)));
  return row?.n ?? 0;
};

/** A player's notifications, newest first, plus the unread count. */
export const listNotifications = async (
  db: Handle,
  accountId: string,
  limit: number,
): Promise<{ notifications: NotificationView[]; unread: number }> => {
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.accountId, accountId))
    .orderBy(desc(notifications.id))
    .limit(limit);
  return { notifications: rows.map(toView), unread: await unreadCount(db, accountId) };
};

/** Mark some (or all, when `ids` is undefined) of the player's own notifications read. Returns the new unread count. */
export const markNotificationsRead = async (db: Handle, accountId: string, ids?: readonly number[]): Promise<number> => {
  const own = and(eq(notifications.accountId, accountId), isNull(notifications.readAt));
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(ids === undefined ? own : and(own, inArray(notifications.id, [...ids])));
  return unreadCount(db, accountId);
};

/** What the hub needs from a socket. */
export type Sink = { send: (data: string) => unknown };

export type LiveHubDeps = {
  readonly db: Db;
  /** The shared client, used only to publish. A subscribed connection cannot publish, so the hub opens its own to subscribe. */
  readonly valkey: Valkey;
  readonly valkeyUrl: string;
  readonly keys: Keys;
};

export type LiveHub = {
  /** Start draining the outbox and forwarding Valkey messages. Call on server start. */
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  /** Register a socket for an account. Returns the function that removes it. */
  readonly attach: (accountId: string, sink: Sink) => () => void;
};

export const createLiveHub = (deps: LiveHubDeps): LiveHub => {
  const { db, valkey, keys } = deps;
  const channel = keys.liveChannel;
  const sockets = new Map<string, Set<Sink>>();
  let subscriber: RedisClient | null = null;
  let unlisten: (() => Promise<void>) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let draining = false;
  let again = false;
  let stopped = true;

  const deliver = (message: string) => {
    let parsed: { target: string; event: LiveEvent };
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    const text = JSON.stringify(parsed.event);
    const targets =
      parsed.target === "public" ? [...sockets.values()].flatMap((s) => [...s]) : [...(sockets.get(parsed.target) ?? [])];
    for (const sink of targets) sink.send(text);
  };

  const drain = async (): Promise<void> => {
    if (draining) {
      again = true;
      return;
    }
    draining = true;
    try {
      do {
        again = false;
        if (stopped) return;
        await drainOutbox(db, (m) => valkey.publish(channel, m));
      } while (again);
    } finally {
      draining = false;
    }
  };

  const ensureSubscribed = async (): Promise<void> => {
    if (subscriber?.connected) return;
    subscriber?.close();
    subscriber = null;
    const next = new RedisClient(deps.valkeyUrl);
    try {
      await next.subscribe(channel, deliver);
      subscriber = next;
    } catch {
      next.close();
    }
  };

  return {
    async start() {
      stopped = false;
      await ensureSubscribed();
      const listener = await db.$client.listen(PG_CHANNEL, () => void drain());
      unlisten = () => listener.unlisten();
      timer = setInterval(() => {
        void ensureSubscribed();
        void drain();
      }, SWEEP_MS);
      void drain();
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await unlisten?.().catch(() => {});
      unlisten = null;
      subscriber?.close();
      subscriber = null;
      sockets.clear();
    },
    attach(accountId, sink) {
      const set = sockets.get(accountId) ?? new Set<Sink>();
      set.add(sink);
      sockets.set(accountId, set);
      return () => {
        set.delete(sink);
        if (set.size === 0 && sockets.get(accountId) === set) sockets.delete(accountId);
      };
    },
  };
};
