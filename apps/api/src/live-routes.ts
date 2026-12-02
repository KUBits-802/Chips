import { Elysia, t } from "elysia";
import type { LiveEvent } from "@chips/core";
import type { Deps } from "./app.ts";
import { runRaceTicks } from "./challenges.ts";
import { systemClock } from "./daily-reward.ts";
import type { AccountRow } from "./db/schema.ts";
import { getBalance } from "./ledger.ts";
import { createLiveHub, listNotifications, markNotificationsRead, unreadCount } from "./live.ts";

type Session = { account: AccountRow; sessionId: string } | null;
type CurrentSession = (cookie: Record<string, { value?: unknown }>) => Promise<Session>;

/** Removes a socket from the hub when it closes. */
const closers = new WeakMap<object, () => void>();

/** How often the app drives the race clock: reveals land within this of the start moment. */
const RACE_TICK_MS = 1000;

/**
 * The live socket `GET /api/live` (cookie session, approved accounts only) and the notification list.
 * The hub starts and stops with the server (`listen` / `stop`); `app.handle` alone does not start it.
 * A tick interval drives the race clock (`runRaceTicks`): reveals the text at the start moment and
 * settles races past their limit without waiting for any request.
 */
export const liveRoutes = (deps: Deps, currentSession: CurrentSession) => {
  const { db } = deps;
  const hub = createLiveHub(deps);
  const clock = () => (deps.now ?? systemClock)();
  let raceTicker: ReturnType<typeof setInterval> | null = null;

  return new Elysia({ name: "live" })
    .onStart(() => {
      void hub.start();
      raceTicker = setInterval(() => void runRaceTicks(db, clock()), RACE_TICK_MS);
    })
    .onStop(() => {
      if (raceTicker) clearInterval(raceTicker);
      raceTicker = null;
      void hub.stop();
    })
    .macro({
      member: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          if (session.account.status === "pending") return status(403, { error: "not_approved" as const });
          return session;
        },
      },
    })
    .ws("/live", {
      member: true,
      async open(ws) {
        const { account } = ws.data;
        const sink = { send: (data: string) => ws.raw.send(data) };
        const detach = hub.attach(account.id, sink);
        closers.set(ws.raw, detach);
        // Attached first, so nothing between the read and the first push is missed.
        const hello: LiveEvent = {
          type: "hello",
          balance: account.role === "player" ? await getBalance(db, account.id) : null,
          unread: await unreadCount(db, account.id),
        };
        ws.raw.send(JSON.stringify(hello));
      },
      close(ws) {
        closers.get(ws.raw)?.();
        closers.delete(ws.raw);
      },
    })
    /** The player's recent notifications (newest first) and the unread count. */
    .get(
      "/notifications",
      ({ account, query }) => listNotifications(db, account.id, Math.min(query.limit ?? 30, 100)),
      { member: true, query: t.Object({ limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })) }) },
    )
    /** Mark the given notifications (or all, when `ids` is omitted) read. Only the caller's own are touched. */
    .post(
      "/notifications/read",
      async ({ account, body }) => ({ unread: await markNotificationsRead(db, account.id, body.ids) }),
      { member: true, body: t.Object({ ids: t.Optional(t.Array(t.Integer())) }) },
    );
};
