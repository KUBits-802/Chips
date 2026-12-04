import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Elysia, t } from "elysia";
import {
  checkChipAction,
  decideShare,
  parseRequestInput,
  REQUEST_TTL_MS,
  requestExpiresAt,
  shareStatus,
  type GameTag,
  type ShareClosed,
  type ShareStatus,
} from "@chips/core";
import type { Deps } from "./app.ts";
import { memberGuard, playerGuard, type CurrentSession } from "./guards.ts";
import { recordAuditEvent } from "./audit.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, paymentRequests, paymentRequestShares } from "./db/schema.ts";
import { systemClock } from "./daily-reward.ts";
import { allowWrite, clientIp } from "./rate-limit.ts";
import { notify } from "./live.ts";
import { currentSeason } from "./seasons.ts";
import { sendChipsIn } from "./transfers.ts";

/** A refusal: HTTP status plus the error kind the web app words. */
export type Refusal = { ok: false; code: 400 | 403 | 404 | 409; error: string };
const refuse = (code: Refusal["code"], error: string): Refusal => ({ ok: false, code, error });

const closedRefusal = (closed: ShareClosed): Refusal => refuse(409, closed.kind);

export type RequestView = {
  id: string;
  amount: number;
  gameTag: string;
  createdAt: string;
  expiresAt: string;
  shares: { id: string; payer: string; status: ShareStatus }[];
};

export type IncomingView = {
  id: string;
  requestId: string;
  from: string;
  amount: number;
  gameTag: string;
  createdAt: string;
  expiresAt: string;
};

/**
 * Write `expired` (and its Audit event) for every pending share past 24 hours.
 * This is housekeeping, not correctness: every action and every read judges expiry from the
 * creation time (core `shareStatus`), so a share nobody swept is still refused.
 * The UPDATE locks each row, so two callers never both write the event for one share.
 */
export const expireDueShares = async (tx: Tx, now: Date): Promise<number> => {
  const cutoff = new Date(now.getTime() - REQUEST_TTL_MS);
  const rows = await tx
    .update(paymentRequestShares)
    .set({ status: "expired", decidedAt: now })
    .from(paymentRequests)
    .where(
      and(
        eq(paymentRequestShares.requestId, paymentRequests.id),
        eq(paymentRequestShares.status, "pending"),
        sql`${paymentRequests.createdAt} <= ${cutoff.toISOString()}::timestamptz`,
      ),
    )
    .returning({
      shareId: paymentRequestShares.id,
      requestId: paymentRequestShares.requestId,
      payerId: paymentRequestShares.payerId,
      requesterId: paymentRequests.requesterId,
      amount: paymentRequests.amount,
      gameTag: paymentRequests.gameTag,
    });
  for (const row of rows) {
    await recordAuditEvent(tx, {
      kind: "request.expired",
      actorId: row.requesterId,
      subjectId: row.payerId,
      payload: { requestId: row.requestId, shareId: row.shareId, amount: row.amount, gameTag: row.gameTag },
    });
  }
  return rows.length;
};

type ShareRow = {
  shareId: string;
  requestId: string;
  payerId: string;
  payerName: string;
  status: ShareStatus;
  requesterId: string;
  requesterName: string;
  amount: number;
  gameTag: string;
  gameTagKey: string;
  createdAt: Date;
};

/** Lock the shares matching `where` (FOR UPDATE on the share rows only) and read their request and names. */
const lockShares = async (tx: Tx, where: ReturnType<typeof eq>): Promise<ShareRow[]> => {
  const rows = await tx
    .select({
      shareId: paymentRequestShares.id,
      requestId: paymentRequests.id,
      payerId: paymentRequestShares.payerId,
      status: paymentRequestShares.status,
      requesterId: paymentRequests.requesterId,
      amount: paymentRequests.amount,
      gameTag: paymentRequests.gameTag,
      gameTagKey: paymentRequests.gameTagKey,
      createdAt: paymentRequests.createdAt,
    })
    .from(paymentRequestShares)
    .innerJoin(paymentRequests, eq(paymentRequests.id, paymentRequestShares.requestId))
    .where(where)
    .orderBy(paymentRequestShares.id)
    .for("update", { of: paymentRequestShares });
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.flatMap((r) => [r.payerId, r.requesterId]))];
  const names = new Map(
    (await tx.select({ id: accounts.id, username: accounts.username }).from(accounts).where(inArray(accounts.id, ids))).map(
      (a) => [a.id, a.username] as const,
    ),
  );
  return rows.map((r) => ({
    ...r,
    status: r.status as ShareStatus,
    payerName: names.get(r.payerId) ?? "",
    requesterName: names.get(r.requesterId) ?? "",
  }));
};

const notificationData = (row: ShareRow) => ({
  amount: row.amount,
  gameTag: row.gameTag,
  requestId: row.requestId,
  shareId: row.shareId,
});

type Created = { ok: true; value: RequestView } | Refusal;

/** Create a request and one pending share per Payer, tell each Payer. One transaction. */
export const createRequest = (
  db: Db,
  now: Date,
  requesterId: string,
  input: { payers: readonly string[]; amount: number; gameTag: GameTag },
): Promise<Created> =>
  db.transaction(async (tx): Promise<Created> => {
    const [requester] = await tx.select().from(accounts).where(eq(accounts.id, requesterId)).for("share");
    if (!requester) return refuse(404, "not_found");
    const allowed = checkChipAction(requester);
    if (!allowed.ok) return refuse(403, allowed.error.kind);
    if (!(await currentSeason(tx))) return refuse(409, "no_active_season");

    const payers = await tx
      .select()
      .from(accounts)
      .where(inArray(accounts.username, [...input.payers]))
      .orderBy(accounts.id)
      .for("share");
    for (const name of input.payers) {
      const payer = payers.find((p) => p.username === name);
      if (!payer) return refuse(404, "payer_not_found");
      if (payer.id === requester.id) return refuse(400, "cannot_request_from_self");
      if (payer.role === "admin") return refuse(400, "payer_is_admin");
      if (payer.status !== "active") return refuse(409, "payer_not_active");
    }

    const [request] = await tx
      .insert(paymentRequests)
      .values({
        requesterId,
        amount: input.amount,
        gameTag: input.gameTag.label,
        gameTagKey: input.gameTag.key,
        createdAt: now,
      })
      .returning();
    if (!request) throw new Error("request insert returned no row");

    const shares: RequestView["shares"] = [];
    for (const name of input.payers) {
      const payer = payers.find((p) => p.username === name)!;
      const [share] = await tx.insert(paymentRequestShares).values({ requestId: request.id, payerId: payer.id }).returning();
      if (!share) throw new Error("share insert returned no row");
      shares.push({ id: share.id, payer: payer.username, status: "pending" });
      await recordAuditEvent(tx, {
        kind: "request.created",
        actorId: requesterId,
        subjectId: payer.id,
        payload: { requestId: request.id, shareId: share.id, amount: input.amount, gameTag: input.gameTag.label },
      });
      await notify(tx, payer.id, {
        kind: "request.received",
        data: { from: requester.username, amount: input.amount, gameTag: input.gameTag.label, requestId: request.id, shareId: share.id },
      });
    }
    return {
      ok: true,
      value: {
        id: request.id,
        amount: request.amount,
        gameTag: request.gameTag,
        createdAt: request.createdAt.toISOString(),
        expiresAt: requestExpiresAt(request.createdAt).toISOString(),
        shares,
      },
    };
  });

type Settled = { ok: true; value: { status: ShareStatus; balance?: number } } | Refusal;

const idMatch = (id: string) => eq(paymentRequestShares.id, id);

/** The Payer pays their share: a real `game` transfer to the Requester, linked to the share. */
export const payShare = (db: Db, now: Date, payerId: string, shareId: string): Promise<Settled> =>
  db.transaction(async (tx): Promise<Settled> => {
    // The share row lock is what serializes two taps: the second waits, then sees `paid`.
    const [row] = await lockShares(tx, and(idMatch(shareId), eq(paymentRequestShares.payerId, payerId))!);
    if (!row) return refuse(404, "request_not_found");
    const decided = decideShare({ status: row.status, createdAt: row.createdAt }, "pay", now);
    if (!decided.ok) return closedRefusal(decided.error);

    const sent = await sendChipsIn(
      tx,
      payerId,
      { kind: "game", to: row.requesterName, amount: row.amount, gameTag: { label: row.gameTag, key: row.gameTagKey } },
      { quiet: true },
    );
    if (!sent.ok) return refuse(sent.code, sent.error === "insufficient_balance" ? "insufficient_for_request" : sent.error);

    await tx
      .update(paymentRequestShares)
      .set({ status: "paid", transactionId: sent.value.id, decidedAt: now })
      .where(idMatch(shareId));
    await recordAuditEvent(tx, {
      kind: "request.paid",
      actorId: payerId,
      subjectId: row.requesterId,
      payload: { requestId: row.requestId, shareId, transactionId: sent.value.id, amount: row.amount, gameTag: row.gameTag },
    });
    await notify(tx, row.requesterId, {
      kind: "request.paid",
      data: { from: row.payerName, ...notificationData(row), transactionId: sent.value.id },
    });
    return { ok: true, value: { status: "paid", balance: sent.value.balance } };
  });

/** The Payer says no. The Requester is told. */
export const declineShare = (db: Db, now: Date, payerId: string, shareId: string): Promise<Settled> =>
  db.transaction(async (tx): Promise<Settled> => {
    const [row] = await lockShares(tx, and(idMatch(shareId), eq(paymentRequestShares.payerId, payerId))!);
    if (!row) return refuse(404, "request_not_found");
    const decided = decideShare({ status: row.status, createdAt: row.createdAt }, "decline", now);
    if (!decided.ok) return closedRefusal(decided.error);
    await tx.update(paymentRequestShares).set({ status: "declined", decidedAt: now }).where(idMatch(shareId));
    await recordAuditEvent(tx, {
      kind: "request.declined",
      actorId: payerId,
      subjectId: row.requesterId,
      payload: { requestId: row.requestId, shareId, amount: row.amount, gameTag: row.gameTag },
    });
    await notify(tx, row.requesterId, { kind: "request.declined", data: { from: row.payerName, ...notificationData(row) } });
    return { ok: true, value: { status: "declined" } };
  });

/** Cancel every still-pending share in `rows`: Audit event and a notification to each Payer. Returns how many. */
const cancelRows = async (
  tx: Tx,
  rows: ShareRow[],
  now: Date,
  by: { actorId: string | null; reason?: "season_ended" },
): Promise<number> => {
  let cancelled = 0;
  for (const row of rows) {
    if (!decideShare({ status: row.status, createdAt: row.createdAt }, "cancel", now).ok) continue;
    await tx.update(paymentRequestShares).set({ status: "cancelled", decidedAt: now }).where(idMatch(row.shareId));
    await recordAuditEvent(tx, {
      kind: "request.cancelled",
      actorId: by.actorId ?? row.requesterId,
      subjectId: row.payerId,
      payload: {
        requestId: row.requestId,
        shareId: row.shareId,
        amount: row.amount,
        gameTag: row.gameTag,
        ...(by.reason ? { reason: by.reason } : {}),
      },
    });
    await notify(tx, row.payerId, {
      kind: "request.cancelled",
      data: { from: row.requesterName, ...notificationData(row), ...(by.reason ? { reason: by.reason } : {}) },
    });
    cancelled += 1;
  }
  return cancelled;
};

/** The Requester withdraws one unpaid share. */
export const cancelShare = (db: Db, now: Date, requesterId: string, shareId: string): Promise<Settled> =>
  db.transaction(async (tx): Promise<Settled> => {
    const [row] = await lockShares(tx, idMatch(shareId));
    if (!row || row.requesterId !== requesterId) return refuse(404, "request_not_found");
    const decided = decideShare({ status: row.status, createdAt: row.createdAt }, "cancel", now);
    if (!decided.ok) return closedRefusal(decided.error);
    await cancelRows(tx, [row], now, { actorId: requesterId });
    return { ok: true, value: { status: "cancelled" } };
  });

/** The Requester withdraws everything still unpaid on a request. 409 `nothing_to_cancel` when nothing is pending. */
export const cancelRequest = (
  db: Db,
  now: Date,
  requesterId: string,
  requestId: string,
): Promise<{ ok: true; value: { cancelled: number } } | Refusal> =>
  db.transaction(async (tx) => {
    const rows = await lockShares(tx, eq(paymentRequestShares.requestId, requestId));
    if (rows.length === 0 || rows.some((r) => r.requesterId !== requesterId)) return refuse(404, "request_not_found");
    const cancelled = await cancelRows(tx, rows, now, { actorId: requesterId });
    if (cancelled === 0) return refuse(409, "nothing_to_cancel");
    return { ok: true, value: { cancelled } } as const;
  });

/**
 * For season end (#12): cancel every pending request, in the caller's transaction. Call it before
 * the Season is marked ended. Shares already past 24 hours are marked expired instead; the rest
 * become `cancelled`, each with a `request.cancelled` Audit event (`reason: "season_ended"`, actor
 * = the Requester) and a notification to the Payer. Returns how many shares it cancelled.
 */
export const cancelAllPendingRequests = async (tx: Tx, now: Date): Promise<number> => {
  await expireDueShares(tx, now);
  const rows = await lockShares(tx, eq(paymentRequestShares.status, "pending"));
  return cancelRows(tx, rows, now, { actorId: null, reason: "season_ended" });
};

/** Pending shares addressed to this Payer, newest first. */
export const listIncoming = async (db: Db, payerId: string, now: Date): Promise<IncomingView[]> => {
  const rows = await db
    .select({
      id: paymentRequestShares.id,
      requestId: paymentRequests.id,
      from: accounts.username,
      amount: paymentRequests.amount,
      gameTag: paymentRequests.gameTag,
      createdAt: paymentRequests.createdAt,
      status: paymentRequestShares.status,
    })
    .from(paymentRequestShares)
    .innerJoin(paymentRequests, eq(paymentRequests.id, paymentRequestShares.requestId))
    .innerJoin(accounts, eq(accounts.id, paymentRequests.requesterId))
    .where(and(eq(paymentRequestShares.payerId, payerId), eq(paymentRequestShares.status, "pending")))
    .orderBy(desc(paymentRequests.createdAt));
  return rows
    .filter((r) => shareStatus({ status: r.status as ShareStatus, createdAt: r.createdAt }, now) === "pending")
    .map((r) => ({
      id: r.id,
      requestId: r.requestId,
      from: r.from,
      amount: r.amount,
      gameTag: r.gameTag,
      createdAt: r.createdAt.toISOString(),
      expiresAt: requestExpiresAt(r.createdAt).toISOString(),
    }));
};

/** The Requester's own requests, newest first, each share with its status as of `now`. */
export const listMine = async (db: Db, requesterId: string, now: Date, limit = 20): Promise<RequestView[]> => {
  const requests = await db
    .select()
    .from(paymentRequests)
    .where(eq(paymentRequests.requesterId, requesterId))
    .orderBy(desc(paymentRequests.createdAt))
    .limit(limit);
  if (requests.length === 0) return [];
  const shares = await db
    .select({
      id: paymentRequestShares.id,
      requestId: paymentRequestShares.requestId,
      payer: accounts.username,
      status: paymentRequestShares.status,
    })
    .from(paymentRequestShares)
    .innerJoin(accounts, eq(accounts.id, paymentRequestShares.payerId))
    .where(
      inArray(
        paymentRequestShares.requestId,
        requests.map((r) => r.id),
      ),
    )
    .orderBy(accounts.username);
  return requests.map((r) => ({
    id: r.id,
    amount: r.amount,
    gameTag: r.gameTag,
    createdAt: r.createdAt.toISOString(),
    expiresAt: requestExpiresAt(r.createdAt).toISOString(),
    shares: shares
      .filter((s) => s.requestId === r.id)
      .map((s) => ({ id: s.id, payer: s.payer, status: shareStatus({ status: s.status as ShareStatus, createdAt: r.createdAt }, now) })),
  }));
};

/**
 * Payment request routes. Guards are the shared bodies from `guards.ts` (macros do not cross
 * plugin boundaries): `member` for reads, `player` (active players only) for everything that
 * changes a request. The clock is `deps.now`, so tests can move time without sleeping.
 */
export const paymentRequestRoutes = (deps: Deps, currentSession: CurrentSession) => {
  const { db, valkey, keys } = deps;
  const clock = () => (deps.now ?? systemClock)();

  /** Housekeeping before a read or action; see `expireDueShares`. Never needed for correctness. */
  const sweep = (now: Date) => db.transaction((tx) => expireDueShares(tx, now));

  /** The write budget shared by every state-changing request route. */
  const allowed = (ip: string, accountId: string) => allowWrite(valkey, keys, ip, accountId);

  return new Elysia({ name: "payment-requests" })
    .macro({
      member: memberGuard(currentSession),
      player: playerGuard(currentSession),
    })
    .post(
      "/requests",
      async ({ account, body, request, status }) => {
        if (!(await allowed(clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const input = parseRequestInput(body, account.username);
        if (!input.ok) return status(400, { error: input.error.kind });
        const now = clock();
        await sweep(now);
        const done = await createRequest(db, now, account.id, input.value);
        return done.ok ? done.value : status(done.code, { error: done.error });
      },
      {
        player: true,
        // `amount` is `unknown` on purpose: core `parseAmount` answers 400 `invalid_amount` (not Elysia's 422).
        body: t.Object({ payers: t.Array(t.String()), amount: t.Unknown(), gameTag: t.String() }),
      },
    )
    /** Pending requests addressed to the caller. */
    .get(
      "/requests/incoming",
      async ({ account }) => {
        const now = clock();
        await sweep(now);
        return { requests: await listIncoming(db, account.id, now) };
      },
      { member: true },
    )
    /** The caller's own requests with every share's status. */
    .get(
      "/requests/mine",
      async ({ account }) => {
        const now = clock();
        await sweep(now);
        return { requests: await listMine(db, account.id, now) };
      },
      { member: true },
    )
    .post(
      "/requests/shares/:id/pay",
      async ({ account, params, request, status }) => {
        if (!(await allowed(clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const now = clock();
        await sweep(now);
        const done = await payShare(db, now, account.id, params.id);
        return done.ok ? done.value : status(done.code, { error: done.error });
      },
      { player: true, params: t.Object({ id: t.String({ format: "uuid" }) }) },
    )
    .post(
      "/requests/shares/:id/decline",
      async ({ account, params, request, status }) => {
        if (!(await allowed(clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const now = clock();
        await sweep(now);
        const done = await declineShare(db, now, account.id, params.id);
        return done.ok ? done.value : status(done.code, { error: done.error });
      },
      { player: true, params: t.Object({ id: t.String({ format: "uuid" }) }) },
    )
    .post(
      "/requests/shares/:id/cancel",
      async ({ account, params, request, status }) => {
        if (!(await allowed(clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const now = clock();
        await sweep(now);
        const done = await cancelShare(db, now, account.id, params.id);
        return done.ok ? done.value : status(done.code, { error: done.error });
      },
      { player: true, params: t.Object({ id: t.String({ format: "uuid" }) }) },
    )
    .post(
      "/requests/:id/cancel",
      async ({ account, params, request, status }) => {
        if (!(await allowed(clientIp(request), account.id))) return status(429, { error: "too_many_attempts" as const });
        const now = clock();
        await sweep(now);
        const done = await cancelRequest(db, now, account.id, params.id);
        return done.ok ? done.value : status(done.code, { error: done.error });
      },
      { player: true, params: t.Object({ id: t.String({ format: "uuid" }) }) },
    );
};
