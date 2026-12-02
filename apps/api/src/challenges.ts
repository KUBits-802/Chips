import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { Elysia, t } from "elysia";
import {
  challengePhase,
  checkChipAction,
  decideAttempt,
  decideJoin,
  parseAttemptInput,
  parseChallengeInput,
  parseReason,
  pickWinner,
  scoreAttempt,
  type ChallengePhase,
} from "@chips/core";
import type { Deps } from "./app.ts";
import { recordAuditEvent } from "./audit.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, challengeAttempts, challengeEntrants, challenges, type AccountRow, type ChallengeRow } from "./db/schema.ts";
import { systemClock } from "./daily-reward.ts";
import { notify } from "./live.ts";
import { postTransaction, getBalance, type PostError } from "./ledger.ts";
import { currentSeason } from "./seasons.ts";

type Session = { account: AccountRow; sessionId: string } | null;
type CurrentSession = (cookie: Record<string, { value?: unknown }>) => Promise<Session>;

/** A refusal: HTTP status plus the error kind the web app words. */
export type Refusal = { ok: false; code: 400 | 403 | 404 | 409; error: string };
const refuse = (code: Refusal["code"], error: string): Refusal => ({ ok: false, code, error });

/** The ledger errors a challenge fee or payout can hit, mapped to HTTP. */
const postRefusal = (error: PostError): Refusal =>
  error.kind === "would_go_negative"
    ? refuse(409, "insufficient_balance")
    : error.kind === "no_active_season"
      ? refuse(409, "no_active_season")
      : refuse(404, "not_found");

const toChallengeState = (c: ChallengeRow) => ({ status: c.status, opensAt: c.opensAt, closesAt: c.closesAt });

/** The phase a person sees now (core `challengePhase` over the row's stored state). */
export const phaseOf = (c: ChallengeRow, now: Date): ChallengePhase => challengePhase(toChallengeState(c), now);

/** The Pot: every Entry fee in Escrow for one Challenge. */
export const potOf = (c: ChallengeRow, entrantCount: number): number => c.entryFee * entrantCount;

export type AttemptSummaryView = {
  id: string;
  player: string;
  wpm: number;
  accuracy: number;
  score: number;
  submittedAt: string;
  /** Higher score first; a tie goes to the earlier finish — the winner order, 1-based. */
  rank: number;
};

export type ChallengeView = {
  id: string;
  text: string;
  prize: number;
  entryFee: number;
  opensAt: string;
  closesAt: string;
  status: ChallengeRow["status"];
  phase: ChallengePhase;
  entrants: number;
  pot: number;
  winner: string | null;
  cancelReason: string | null;
  createdAt: string;
  /** The viewer's own seat, when they joined. */
  joined: boolean;
  /** The viewer's own attempt, when they made one. */
  myAttempt: { wpm: number; accuracy: number; score: number; submittedAt: string } | null;
};

/** The admin's extra eyes on a Challenge: every Attempt with its recorded keystrokes. */
export type AdminAttemptView = AttemptSummaryView & { text: string; keystrokes: Record<string, unknown>[]; durationMs: number };

export type ChallengeDetailView = ChallengeView & {
  /** Every attempt, ranked. Players see scores; admins also see text and keystrokes. */
  attempts: AttemptSummaryView[];
  /** Only for an admin: the full attempt data (keystroke timings). */
  admin: { attempts: AdminAttemptView[] } | null;
};

/**
 * How many of the Season's Challenges are still undecided (`open`, or `running` in a Live race).
 * The season-end hook refuses to end a Season while this is above zero.
 */
export const countOpenChallenges = async (tx: Tx, seasonId: string): Promise<number> => {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(challenges)
    .where(and(eq(challenges.seasonId, seasonId), inArray(challenges.status, ["open", "running"])));
  return row?.n ?? 0;
};

/** Create a Challenge: one row in the Season plus a `challenge.created` Audit event. No chips move. */
export const createChallenge = (
  db: Db,
  adminId: string,
  raw: { text: unknown; prize: unknown; entryFee: unknown; opensAt: unknown; closesAt: unknown },
  now: Date,
): Promise<{ ok: true; value: ChallengeView } | Refusal> =>
  db.transaction(async (tx): Promise<{ ok: true; value: ChallengeView } | Refusal> => {
    const input = parseChallengeInput(raw);
    if (!input.ok) return refuse(400, input.error.kind);

    // Share-lock the Season so it cannot end between this insert and the commit.
    const season = await currentSeason(tx, { lock: true });
    if (!season) return refuse(409, "no_active_season");

    const [created] = await tx
      .insert(challenges)
      .values({
        seasonId: season.id,
        createdBy: adminId,
        text: input.value.text,
        prize: input.value.prize,
        entryFee: input.value.entryFee,
        opensAt: input.value.opensAt,
        closesAt: input.value.closesAt,
      })
      .returning();
    if (!created) throw new Error("challenge insert returned no row");

    await recordAuditEvent(tx, {
      kind: "challenge.created",
      actorId: adminId,
      seasonId: season.id,
      payload: {
        challengeId: created.id,
        prize: created.prize,
        entryFee: created.entryFee,
        opensAt: created.opensAt.toISOString(),
        closesAt: created.closesAt.toISOString(),
        textLength: Array.from(created.text).length,
      },
    });

    return {
      ok: true,
      value: challengeView(created, { entrants: 0, winner: null, joined: false, myAttempt: null }, now),
    };
  });

const challengeView = (
  c: ChallengeRow,
  parts: { entrants: number; winner: string | null; joined: boolean; myAttempt: ChallengeView["myAttempt"] },
  now: Date,
): ChallengeView => ({
  id: c.id,
  text: c.text,
  prize: c.prize,
  entryFee: c.entryFee,
  opensAt: c.opensAt.toISOString(),
  closesAt: c.closesAt.toISOString(),
  status: c.status,
  phase: phaseOf(c, now),
  entrants: parts.entrants,
  pot: potOf(c, parts.entrants),
  winner: parts.winner,
  cancelReason: c.cancelReason,
  createdAt: c.createdAt.toISOString(),
  joined: parts.joined,
  myAttempt: parts.myAttempt,
});

/** Join a Challenge: the Entry fee goes to Escrow and the seat is written, in one transaction. */
export const joinChallenge = (
  db: Db,
  playerId: string,
  challengeId: string,
  now: Date,
): Promise<{ ok: true; value: { balance: number } } | Refusal> =>
  db.transaction(async (tx): Promise<{ ok: true; value: { balance: number } } | Refusal> => {
    // The Challenge row lock serializes joins (and settlement) so nobody is ever charged twice.
    const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
    if (!c) return refuse(404, "not_found");

    const gated = decideJoin(toChallengeState(c), now);
    if (!gated.ok) return refuse(409, gated.error.kind);

    const [seat] = await tx
      .select({ id: challengeEntrants.id })
      .from(challengeEntrants)
      .where(and(eq(challengeEntrants.challengeId, challengeId), eq(challengeEntrants.playerId, playerId)));
    if (seat) return refuse(409, "already_joined");

    let transactionId: string | null = null;
    let balance: number | null = null;
    if (c.entryFee > 0) {
      const posted = await postTransaction(tx, {
        kind: "challenge_entry",
        actorId: playerId,
        entries: [
          { account: { kind: "player", id: playerId }, amount: -c.entryFee },
          { account: { kind: "escrow" }, amount: c.entryFee },
        ],
      });
      if (!posted.ok) return postRefusal(posted.error);
      transactionId = posted.value.id;
      balance = posted.value.balancesAfter[playerId] ?? null;
    } else {
      balance = await getBalance(tx, playerId);
    }

    const [entrant] = await tx
      .insert(challengeEntrants)
      .values({ challengeId, playerId, ...(transactionId ? { transactionId } : {}) })
      .onConflictDoNothing()
      .returning();
    // The Challenge lock above makes this unreachable in practice; the unique index is the backstop.
    if (!entrant) return refuse(409, "already_joined");

    await recordAuditEvent(tx, {
      kind: "challenge.joined",
      actorId: playerId,
      subjectId: playerId,
      payload: { challengeId, entrantId: entrant.id, fee: c.entryFee },
    });

    return { ok: true, value: { balance: balance ?? 0 } };
  });

/** Submit the one Attempt: server-scored against the challenge text, in one transaction. */
export const submitAttempt = (
  db: Db,
  playerId: string,
  challengeId: string,
  raw: { text: unknown; keystrokes?: unknown; durationMs: unknown },
  now: Date,
): Promise<
  | { ok: true; value: { typed: number; matched: number; wpm: number; accuracy: number; score: number; submittedAt: string } }
  | Refusal
> =>
  db.transaction(async (tx) => {
    const input = parseAttemptInput(raw);
    if (!input.ok) return refuse(400, input.error.kind);

    const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
    if (!c) return refuse(404, "not_found");

    const gated = decideAttempt(toChallengeState(c), now);
    if (!gated.ok) return refuse(409, gated.error.kind);

    const [seat] = await tx
      .select({ id: challengeEntrants.id })
      .from(challengeEntrants)
      .where(and(eq(challengeEntrants.challengeId, challengeId), eq(challengeEntrants.playerId, playerId)));
    if (!seat) return refuse(409, "not_an_entrant");

    const [existing] = await tx
      .select({ id: challengeAttempts.id })
      .from(challengeAttempts)
      .where(and(eq(challengeAttempts.challengeId, challengeId), eq(challengeAttempts.playerId, playerId)));
    if (existing) return refuse(409, "already_attempted");

    const scored = scoreAttempt({ target: c.text, attemptText: input.value.text, durationMs: input.value.durationMs });
    const [attempt] = await tx
      .insert(challengeAttempts)
      .values({
        challengeId,
        playerId,
        text: input.value.text,
        keystrokes: input.value.keystrokes.map((k) => ({ ...k })),
        durationMs: input.value.durationMs,
        wpm: scored.wpm,
        accuracy: scored.accuracy,
        score: scored.score,
        submittedAt: now,
      })
      .returning();
    if (!attempt) throw new Error("attempt insert returned no row");

    await recordAuditEvent(tx, {
      kind: "challenge.attempted",
      actorId: playerId,
      subjectId: playerId,
      payload: { challengeId, attemptId: attempt.id, wpm: scored.wpm, accuracy: scored.accuracy, score: scored.score },
    });

    return {
      ok: true as const,
      value: {
        typed: scored.typed,
        matched: scored.matched,
        wpm: scored.wpm,
        accuracy: scored.accuracy,
        score: scored.score,
        submittedAt: attempt.submittedAt.toISOString(),
      },
    };
  });

type SettleOutcome =
  | { readonly kind: "won"; readonly winnerId: string; readonly winnerName: string; readonly prize: number; readonly pot: number }
  | { readonly kind: "refunded"; readonly refunded: number };

/**
 * Settle one Challenge whose window has closed: the highest-scoring Attempt wins the Prize (from
 * Mint) plus the whole Pot (from Escrow) in one `challenge_prize` Transaction; with no attempts,
 * every fee is refunded and no prize is paid. Everything — chips, status, Audit event, live
 * notifications — happens in one database transaction. Returns null when there is nothing to do
 * (unknown id, not `open`, or the window is still open).
 */
export const settleChallenge = (db: Db, challengeId: string, now: Date): Promise<SettleOutcome | null> =>
  db.transaction(async (tx): Promise<SettleOutcome | null> => {
    const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
    if (!c || c.status !== "open" || now.getTime() < c.closesAt.getTime()) return null;

    const entrants = await tx
      .select({ entrantId: challengeEntrants.id, playerId: challengeEntrants.playerId, transactionId: challengeEntrants.transactionId })
      .from(challengeEntrants)
      .where(eq(challengeEntrants.challengeId, challengeId))
      .orderBy(asc(challengeEntrants.id))
      .for("update", { of: challengeEntrants });

    const attemptRows = await tx
      .select({
        id: challengeAttempts.id,
        playerId: challengeAttempts.playerId,
        score: challengeAttempts.score,
        wpm: challengeAttempts.wpm,
        accuracy: challengeAttempts.accuracy,
        submittedAt: challengeAttempts.submittedAt,
      })
      .from(challengeAttempts)
      .where(eq(challengeAttempts.challengeId, challengeId));

    const names = new Map(
      (
        await tx
          .select({ id: accounts.id, username: accounts.username })
          .from(accounts)
          .where(inArray(accounts.id, entrants.length > 0 ? entrants.map((e) => e.playerId) : [c.createdBy]))
      ).map((a) => [a.id, a.username] as const),
    );

    const winner = pickWinner(
      attemptRows.map((a) => ({ attemptId: a.id, score: a.score, submittedAt: a.submittedAt })),
    );
    const pot = potOf(c, entrants.length);

    if (!winner) {
      // Nobody attempted: refund every paid fee, pay no prize.
      let refunded = 0;
      for (const e of entrants) {
        if (e.transactionId === null) continue;
        const posted = await postTransaction(tx, {
          kind: "challenge_refund",
          actorId: c.createdBy,
          entries: [
            { account: { kind: "escrow" }, amount: -c.entryFee },
            { account: { kind: "player", id: e.playerId }, amount: c.entryFee },
          ],
        });
        if (!posted.ok) throw new Error(`challenge_refund failed for ${e.playerId}: ${posted.error.kind}`);
        refunded += c.entryFee;
        await notify(tx, e.playerId, {
          kind: "challenge.result",
          data: { challengeId: c.id, winner: null, refund: c.entryFee },
        });
      }
      await tx
        .update(challenges)
        .set({ status: "settled", settledAt: now })
        .where(eq(challenges.id, c.id));
      await recordAuditEvent(tx, {
        kind: "challenge.settled",
        actorId: c.createdBy,
        seasonId: c.seasonId,
        payload: { challengeId: c.id, outcome: "no_attempts", entrants: entrants.length, refunded },
      });
      return { kind: "refunded", refunded };
    }

    const winningAttempt = attemptRows.find((a) => a.id === winner.attemptId)!;
    const winnerPlayerId = winningAttempt.playerId;
    const entries = [
      { account: { kind: "player", id: winnerPlayerId } as const, amount: c.prize + pot },
      { account: { kind: "mint" } as const, amount: -c.prize },
      ...(pot > 0 ? [{ account: { kind: "escrow" } as const, amount: -pot }] : []),
    ];
    const posted = await postTransaction(tx, {
      kind: "challenge_prize",
      actorId: c.createdBy,
      entries,
    });
    if (!posted.ok) throw new Error(`challenge_prize failed for ${winnerPlayerId}: ${posted.error.kind}`);

    await tx
      .update(challenges)
      .set({
        status: "settled",
        winnerId: winnerPlayerId,
        winningAttemptId: winner.attemptId,
        payoutTransactionId: posted.value.id,
        settledAt: now,
      })
      .where(eq(challenges.id, c.id));

    await recordAuditEvent(tx, {
      kind: "challenge.settled",
      actorId: c.createdBy,
      seasonId: c.seasonId,
      payload: {
        challengeId: c.id,
        outcome: "won",
        winner: names.get(winnerPlayerId) ?? winnerPlayerId,
        attemptId: winner.attemptId,
        wpm: winningAttempt.wpm,
        accuracy: winningAttempt.accuracy,
        score: winningAttempt.score,
        prize: c.prize,
        pot,
      },
    });

    const winnerName = names.get(winnerPlayerId) ?? winnerPlayerId;
    for (const e of entrants) {
      if (e.playerId === winnerPlayerId) {
        await notify(tx, e.playerId, {
          kind: "challenge.won",
          data: { challengeId: c.id, prize: c.prize, pot, total: c.prize + pot },
        });
      } else {
        await notify(tx, e.playerId, { kind: "challenge.result", data: { challengeId: c.id, winner: winnerName, refund: 0 } });
      }
    }

    return { kind: "won", winnerId: winnerPlayerId, winnerName, prize: c.prize, pot };
  });

/**
 * Settle every Challenge whose window has closed, one transaction each. Housekeeping on the
 * read/join path (like `expireDueShares`), and called before a Season ends so a Challenge whose
 * window just closed does not block the end. `SKIP LOCKED` keeps concurrent sweeps apart.
 */
export const settleDueChallenges = async (db: Db, now: Date): Promise<number> => {
  const due = await db
    .select({ id: challenges.id })
    .from(challenges)
    .where(and(eq(challenges.status, "open"), lte(challenges.closesAt, now)))
    .orderBy(asc(challenges.closesAt))
    .limit(50)
    .for("update", { skipLocked: true });
  let settled = 0;
  for (const { id } of due) {
    const outcome = await settleChallenge(db, id, now);
    if (outcome) settled += 1;
  }
  return settled;
};

/** An Admin cancels a Challenge with a Reason: status moves and every fee is refunded. */
export const cancelChallenge = (
  db: Db,
  adminId: string,
  challengeId: string,
  reason: string,
  now: Date,
): Promise<{ ok: true; value: { refunded: number; entrants: number } } | Refusal> =>
  db.transaction(async (tx): Promise<{ ok: true; value: { refunded: number; entrants: number } } | Refusal> => {
    const parsedReason = parseReason(reason);
    if (!parsedReason.ok) return refuse(400, parsedReason.error.kind);

    const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
    if (!c) return refuse(404, "not_found");
    if (c.status === "cancelled") return refuse(409, "challenge_cancelled");
    if (c.status !== "open") return refuse(409, "challenge_closed");

    const entrants = await tx
      .select({ entrantId: challengeEntrants.id, playerId: challengeEntrants.playerId, transactionId: challengeEntrants.transactionId })
      .from(challengeEntrants)
      .where(eq(challengeEntrants.challengeId, challengeId))
      .orderBy(asc(challengeEntrants.id))
      .for("update", { of: challengeEntrants });

    let refunded = 0;
    for (const e of entrants) {
      if (e.transactionId === null) continue;
      const posted = await postTransaction(tx, {
        kind: "challenge_refund",
        actorId: adminId,
        reason: parsedReason.value,
        entries: [
          { account: { kind: "escrow" }, amount: -c.entryFee },
          { account: { kind: "player", id: e.playerId }, amount: c.entryFee },
        ],
      });
      if (!posted.ok) throw new Error(`challenge_refund failed for ${e.playerId}: ${posted.error.kind}`);
      refunded += c.entryFee;
    }

    await tx
      .update(challenges)
      .set({ status: "cancelled", cancelReason: parsedReason.value, cancelledAt: now })
      .where(eq(challenges.id, c.id));

    await recordAuditEvent(tx, {
      kind: "challenge.cancelled",
      actorId: adminId,
      seasonId: c.seasonId,
      reason: parsedReason.value,
      payload: { challengeId: c.id, entrants: entrants.length, refunded },
    });

    for (const e of entrants) {
      await notify(tx, e.playerId, {
        kind: "challenge.cancelled",
        data: { challengeId: c.id, reason: parsedReason.value, refund: e.transactionId === null ? 0 : c.entryFee },
      });
    }

    return { ok: true, value: { refunded, entrants: entrants.length } };
  });

/** One Challenge row joined with the aggregates every view needs. */
const readAggregates = async (handle: Db | Tx, rows: ChallengeRow[], viewerId: string, now: Date): Promise<ChallengeView[]> => {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const counts = await handle
    .select({ challengeId: challengeEntrants.challengeId, n: sql<number>`count(*)::int` })
    .from(challengeEntrants)
    .where(inArray(challengeEntrants.challengeId, ids))
    .groupBy(challengeEntrants.challengeId);
  const winners = await handle
    .select({ id: accounts.id, username: accounts.username })
    .from(accounts)
    .where(inArray(accounts.id, rows.filter((r) => r.winnerId !== null).map((r) => r.winnerId!)));
  const mine = await handle
    .select({
      challengeId: challengeEntrants.challengeId,
      wpm: challengeAttempts.wpm,
      accuracy: challengeAttempts.accuracy,
      score: challengeAttempts.score,
      submittedAt: challengeAttempts.submittedAt,
    })
    .from(challengeEntrants)
    .leftJoin(
      challengeAttempts,
      and(eq(challengeAttempts.challengeId, challengeEntrants.challengeId), eq(challengeAttempts.playerId, viewerId)),
    )
    .where(and(inArray(challengeEntrants.challengeId, ids), eq(challengeEntrants.playerId, viewerId)));

  return rows.map((c) => {
    const myRow = mine.find((m) => m.challengeId === c.id);
    const myAttempt =
      myRow && myRow.score !== null && myRow.wpm !== null && myRow.accuracy !== null && myRow.submittedAt !== null
        ? {
            wpm: myRow.wpm,
            accuracy: myRow.accuracy,
            score: myRow.score,
            submittedAt: myRow.submittedAt.toISOString(),
          }
        : null;
    return challengeView(
      c,
      {
        entrants: counts.find((k) => k.challengeId === c.id)?.n ?? 0,
        winner: c.winnerId ? (winners.find((w) => w.id === c.winnerId)?.username ?? null) : null,
        joined: myRow !== undefined,
        myAttempt,
      },
      now,
    );
  });
};

/** Every Challenge, newest window first. */
export const listChallenges = async (db: Db, viewerId: string, now: Date, limit = 100): Promise<ChallengeView[]> => {
  const rows = await db.select().from(challenges).orderBy(desc(challenges.closesAt)).limit(limit);
  return readAggregates(db, rows, viewerId, now);
};

/** One Challenge with every attempt ranked; admins also get the raw attempt data. */
export const getChallenge = async (
  db: Db,
  challengeId: string,
  viewer: AccountRow,
  now: Date,
): Promise<ChallengeDetailView | null> => {
  const [row] = await db.select().from(challenges).where(eq(challenges.id, challengeId));
  if (!row) return null;
  const [view] = await readAggregates(db, [row], viewer.id, now);
  if (!view) return null;

  const attemptRows = await db
    .select({
      id: challengeAttempts.id,
      playerId: challengeAttempts.playerId,
      text: challengeAttempts.text,
      keystrokes: challengeAttempts.keystrokes,
      durationMs: challengeAttempts.durationMs,
      wpm: challengeAttempts.wpm,
      accuracy: challengeAttempts.accuracy,
      score: challengeAttempts.score,
      submittedAt: challengeAttempts.submittedAt,
    })
    .from(challengeAttempts)
    .where(eq(challengeAttempts.challengeId, challengeId));
  const names = new Map(
    attemptRows.length
      ? (await db.select({ id: accounts.id, username: accounts.username }).from(accounts).where(inArray(accounts.id, attemptRows.map((a) => a.playerId)))).map(
          (a) => [a.id, a.username] as const,
        )
      : [],
  );

  const ranked = [...attemptRows].sort((a, b) => b.score - a.score || a.submittedAt.getTime() - b.submittedAt.getTime() || (a.id < b.id ? -1 : 1));
  const summaries: AttemptSummaryView[] = ranked.map((a, i) => ({
    id: a.id,
    player: names.get(a.playerId) ?? a.playerId,
    wpm: a.wpm,
    accuracy: a.accuracy,
    score: a.score,
    submittedAt: a.submittedAt.toISOString(),
    rank: i + 1,
  }));
  const adminAttempts: AdminAttemptView[] = ranked.map((a, i) => ({
    ...summaries[i]!,
    text: a.text,
    keystrokes: a.keystrokes,
    durationMs: a.durationMs,
  }));

  return { ...view, attempts: summaries, ...(viewer.role === "admin" ? { admin: { attempts: adminAttempts } } : { admin: null }) };
};

/**
 * Challenge routes. Own guards (macros do not cross plugin boundaries):
 * `member` for reads, `player` for joining and attempts, `admin` for creating and cancelling.
 * The clock is `deps.now`, so tests can move time without sleeping.
 */
export const challengeRoutes = (deps: Deps, currentSession: CurrentSession) => {
  const { db } = deps;
  const clock = () => (deps.now ?? systemClock)();
  /** Housekeeping before a read or action; see `settleDueChallenges`. Never needed for correctness. */
  const sweep = (now: Date) => settleDueChallenges(db, now);

  return new Elysia({ name: "challenges" })
    .macro({
      member: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          if (session.account.status === "pending") return status(403, { error: "not_approved" as const });
          return session;
        },
      },
      player: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          const allowed = checkChipAction(session.account);
          if (!allowed.ok) return status(403, { error: allowed.error.kind });
          return session;
        },
      },
      admin: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          if (session.account.role !== "admin" || session.account.status !== "active")
            return status(403, { error: "forbidden" as const });
          return session;
        },
      },
    })
    .post(
      "/admin/challenges",
      async ({ account, body, status }) => {
        const created = await createChallenge(db, account.id, body, clock());
        return created.ok ? created.value : status(created.code, { error: created.error });
      },
      {
        admin: true,
        body: t.Object({
          text: t.String(),
          prize: t.Unknown(),
          entryFee: t.Unknown(),
          opensAt: t.String(),
          closesAt: t.String(),
        }),
      },
    )
    .post(
      "/admin/challenges/:id/cancel",
      async ({ account, params, body, status }) => {
        const cancelled = await cancelChallenge(db, account.id, params.id, body.reason, clock());
        return cancelled.ok ? cancelled.value : status(cancelled.code, { error: cancelled.error });
      },
      { admin: true, params: t.Object({ id: t.String({ format: "uuid" }) }), body: t.Object({ reason: t.String() }) },
    )
    .get(
      "/challenges",
      async ({ account }) => {
        const now = clock();
        await sweep(now);
        return { challenges: await listChallenges(db, account.id, now) };
      },
      { member: true },
    )
    .get(
      "/challenges/:id",
      async ({ account, params, status }) => {
        const now = clock();
        await sweep(now);
        const detail = await getChallenge(db, params.id, account, now);
        return detail ?? status(404, { error: "not_found" as const });
      },
      { member: true, params: t.Object({ id: t.String({ format: "uuid" }) }) },
    )
    .post(
      "/challenges/:id/join",
      async ({ account, params, status }) => {
        const now = clock();
        await sweep(now);
        const joined = await joinChallenge(db, account.id, params.id, now);
        return joined.ok ? joined.value : status(joined.code, { error: joined.error });
      },
      { player: true, params: t.Object({ id: t.String({ format: "uuid" }) }) },
    )
    .post(
      "/challenges/:id/attempt",
      async ({ account, params, body, status }) => {
        const now = clock();
        await sweep(now);
        const submitted = await submitAttempt(db, account.id, params.id, body, now);
        return submitted.ok ? submitted.value : status(submitted.code, { error: submitted.error });
      },
      {
        player: true,
        params: t.Object({ id: t.String({ format: "uuid" }) }),
        // `text` is `unknown` on purpose: core `parseAttemptInput` answers 400 `invalid_attempt` (not Elysia's 422).
        body: t.Object({ text: t.Unknown(), durationMs: t.Unknown(), keystrokes: t.Optional(t.Unknown()) }),
      },
    );
};
