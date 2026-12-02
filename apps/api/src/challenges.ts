import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { Elysia, t } from "elysia";
import {
  challengePhase,
  checkChipAction,
  decideAttempt,
  decideJoin,
  decideRaceAttempt,
  decideRaceStart,
  MAX_CHALLENGE_TEXT,
  parseAttemptInput,
  parseChallengeInput,
  parseRaceInput,
  parseReason,
  pickRaceWinner,
  pickWinner,
  RACE_COUNTDOWN_MS,
  raceEndsAt,
  racePhase,
  scoreAttempt,
  type ChallengeMode,
  type ChallengePhase,
  type LiveEvent,
  type RacePhase,
} from "@chips/core";
import type { Deps } from "./app.ts";
import { recordAuditEvent } from "./audit.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, challengeAttempts, challengeEntrants, challenges, type AccountRow, type ChallengeRow } from "./db/schema.ts";
import { systemClock } from "./daily-reward.ts";
import { notify, publish } from "./live.ts";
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

/** What the race guards see in a row (core `RaceState`). */
const toRaceState = (c: ChallengeRow) => ({ mode: c.mode, status: c.status, startsAt: c.startsAt, timeLimitMs: c.timeLimitMs });

/** The phase a person sees now (core `challengePhase` over the row's stored state). */
export const phaseOf = (c: ChallengeRow, now: Date): ChallengePhase => challengePhase(toChallengeState(c), now);

/** The race phase a person sees now (core `racePhase`); null outside a race lifecycle. */
export const racePhaseOf = (c: ChallengeRow, now: Date): RacePhase | null => racePhase(toRaceState(c), now);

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
  /**
   * The text to type. Null for a Live race that has not revealed yet: the server withholds it
   * from every client until the start moment, when it is pushed to the entrants' sockets.
   */
  text: string | null;
  prize: number;
  entryFee: number;
  opensAt: string;
  closesAt: string;
  status: ChallengeRow["status"];
  phase: ChallengePhase;
  /** `"race"` marks a Live race: same money rules, a shared server-driven clock. */
  mode: ChallengeMode;
  /** Live race only: when the race starts (the reveal moment), set once the admin starts it. */
  startsAt: string | null;
  /** Live race only: the typing window in milliseconds, running from `startsAt` for everyone. */
  timeLimitMs: number | null;
  /** Live race only: lobby -> countdown -> live -> over; null for async challenges and settled races. */
  racePhase: RacePhase | null;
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
  /** The server's clock at this response, so a countdown can ignore the device clock's skew. */
  serverNow: string;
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
  raw: { text: unknown; prize: unknown; entryFee: unknown; opensAt: unknown; closesAt: unknown; mode?: unknown; timeLimitMs?: unknown },
  now: Date,
): Promise<{ ok: true; value: ChallengeView } | Refusal> =>
  db.transaction(async (tx): Promise<{ ok: true; value: ChallengeView } | Refusal> => {
    const input = parseChallengeInput(raw);
    if (!input.ok) return refuse(400, input.error.kind);
    const race = parseRaceInput({ mode: raw.mode, timeLimitMs: raw.timeLimitMs });
    if (!race.ok) return refuse(400, race.error.kind);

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
        mode: race.value.mode,
        ...(race.value.timeLimitMs !== null ? { timeLimitMs: race.value.timeLimitMs } : {}),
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
        mode: created.mode,
        ...(created.timeLimitMs !== null ? { timeLimitMs: created.timeLimitMs } : {}),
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
  /** The race text stays hidden until the server reveals it (core #14: never sent before the start). */
  text: c.mode === "race" && c.revealedAt === null ? null : c.text,
  prize: c.prize,
  entryFee: c.entryFee,
  opensAt: c.opensAt.toISOString(),
  closesAt: c.closesAt.toISOString(),
  status: c.status,
  phase: phaseOf(c, now),
  mode: c.mode,
  startsAt: c.startsAt ? c.startsAt.toISOString() : null,
  timeLimitMs: c.timeLimitMs,
  racePhase: racePhaseOf(c, now),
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

/**
 * Submit the one Attempt: server-scored against the challenge text, in one transaction. In a Live
 * race the gate is the race clock, a finished attempt is pushed to every entrant's socket as
 * progress, and a fully accurate finish (the whole text covered) settles the race at once — the
 * earliest such finish, judged by the server, takes the Prize and the Pot.
 */
export const submitAttempt = (
  db: Db,
  playerId: string,
  challengeId: string,
  raw: { text: unknown; keystrokes?: unknown; durationMs: unknown },
  now: Date,
): Promise<
  | {
      ok: true;
      value: {
        typed: number;
        matched: number;
        wpm: number;
        accuracy: number;
        score: number;
        submittedAt: string;
        /** Live race only: whether this attempt won, and what it paid. */
        won?: boolean;
        prize?: number;
        pot?: number;
      };
    }
  | Refusal
> =>
  db.transaction(async (tx) => {
    const input = parseAttemptInput(raw);
    if (!input.ok) return refuse(400, input.error.kind);

    const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
    if (!c) return refuse(404, "not_found");

    // An async challenge keeps its window gate; a Live race is gated by the server-set race clock.
    const gated = c.mode === "race" ? decideRaceAttempt(toRaceState(c), now) : decideAttempt(toChallengeState(c), now);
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

    if (c.mode === "race") {
      // Every racer sees the finish on the progress board; the Attempt itself is server-scored.
      const [name] = await tx.select({ username: accounts.username }).from(accounts).where(eq(accounts.id, playerId));
      const entrants = await tx
        .select({ playerId: challengeEntrants.playerId })
        .from(challengeEntrants)
        .where(eq(challengeEntrants.challengeId, challengeId));
      const event: LiveEvent = {
        type: "race.progress",
        data: { challengeId, playerId, player: name?.username ?? playerId, typed: scored.typed, total: Array.from(c.text).length },
      };
      for (const e of entrants) await publish(tx, { account: e.playerId }, event);

      // The first fully accurate finish over the whole text wins and settles in this transaction.
      const outcome = await settleRaceInTx(tx, challengeId, now);
      if (outcome && outcome.kind === "won") {
        const wonHere = outcome.winnerId === playerId;
        return {
          ok: true as const,
          value: {
            typed: scored.typed,
            matched: scored.matched,
            wpm: scored.wpm,
            accuracy: scored.accuracy,
            score: scored.score,
            submittedAt: attempt.submittedAt.toISOString(),
            won: wonHere,
            ...(wonHere ? { prize: outcome.prize, pot: outcome.pot } : {}),
          },
        };
      }
      return {
        ok: true as const,
        value: {
          typed: scored.typed,
          matched: scored.matched,
          wpm: scored.wpm,
          accuracy: scored.accuracy,
          score: scored.score,
          submittedAt: attempt.submittedAt.toISOString(),
          won: false,
        },
      };
    }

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

type EntrantRow = { readonly entrantId: string; readonly playerId: string; readonly transactionId: string | null };

type AttemptRow = {
  readonly id: string;
  readonly playerId: string;
  readonly text: string;
  readonly wpm: number;
  readonly accuracy: number;
  readonly score: number;
  readonly submittedAt: Date;
};

/**
 * Settlement's shared prologue: the Challenge row locked for update, its entrants locked in join
 * order, its attempts, and the entrants' usernames. Returns null when the row is gone.
 */
const readSettlement = async (
  tx: Tx,
  challengeId: string,
): Promise<{ c: ChallengeRow; entrants: EntrantRow[]; attempts: AttemptRow[]; names: Map<string, string> } | null> => {
  const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
  if (!c) return null;
  const entrants = await tx
    .select({ entrantId: challengeEntrants.id, playerId: challengeEntrants.playerId, transactionId: challengeEntrants.transactionId })
    .from(challengeEntrants)
    .where(eq(challengeEntrants.challengeId, challengeId))
    .orderBy(asc(challengeEntrants.id))
    .for("update", { of: challengeEntrants });
  const attempts = await tx
    .select({
      id: challengeAttempts.id,
      playerId: challengeAttempts.playerId,
      text: challengeAttempts.text,
      wpm: challengeAttempts.wpm,
      accuracy: challengeAttempts.accuracy,
      score: challengeAttempts.score,
      submittedAt: challengeAttempts.submittedAt,
    })
    .from(challengeAttempts)
    .where(eq(challengeAttempts.challengeId, challengeId));
  const ids = entrants.length > 0 ? entrants.map((e) => e.playerId) : [c.createdBy];
  const names = new Map(
    (await tx.select({ id: accounts.id, username: accounts.username }).from(accounts).where(inArray(accounts.id, ids))).map(
      (a) => [a.id, a.username] as const,
    ),
  );
  return { c, entrants, attempts, names };
};

/**
 * The one payout path, shared by async settlement and the Live race: the winner receives the Prize
 * (from Mint) plus the whole Pot (from Escrow) in one `challenge_prize` Transaction; the Challenge
 * is marked settled; the Audit event and the entrants' notifications ride the same transaction.
 */
const payWinnerAndSettle = async (
  tx: Tx,
  c: ChallengeRow,
  entrants: readonly EntrantRow[],
  winner: AttemptRow,
  pot: number,
  names: Map<string, string>,
  now: Date,
): Promise<SettleOutcome> => {
  const winnerPlayerId = winner.playerId;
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
      winningAttemptId: winner.id,
      payoutTransactionId: posted.value.id,
      settledAt: now,
    })
    .where(eq(challenges.id, c.id));

  const winnerName = names.get(winnerPlayerId) ?? winnerPlayerId;
  await recordAuditEvent(tx, {
    kind: "challenge.settled",
    actorId: c.createdBy,
    seasonId: c.seasonId,
    payload: {
      challengeId: c.id,
      outcome: "won",
      winner: winnerName,
      attemptId: winner.id,
      wpm: winner.wpm,
      accuracy: winner.accuracy,
      score: winner.score,
      prize: c.prize,
      pot,
    },
  });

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
};

/**
 * The one refund path, shared by async settlement, the Live race and admin cancellation's cousin:
 * every paid Entry fee goes back from Escrow (one `challenge_refund` Transaction per entrant), no
 * prize is paid, the Challenge is marked settled, and every entrant is told in the same transaction.
 */
const refundEveryoneAndSettle = async (
  tx: Tx,
  c: ChallengeRow,
  entrants: readonly EntrantRow[],
  now: Date,
  outcome: "no_attempts" | "no_accurate_attempt",
): Promise<SettleOutcome> => {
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
      data: { challengeId: c.id, winner: null, refund: c.entryFee, ...(outcome === "no_accurate_attempt" ? { race: true } : {}) },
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
    payload: { challengeId: c.id, outcome, entrants: entrants.length, refunded },
  });
  return { kind: "refunded", refunded };
};

/**
 * Settle one async Challenge whose window has closed: the highest-scoring Attempt wins. With no
 * attempts, every fee is refunded and no prize is paid. Returns null when there is nothing to do
 * (unknown id, not `open`, or the window is still open).
 */
export const settleChallenge = (db: Db, challengeId: string, now: Date): Promise<SettleOutcome | null> =>
  db.transaction(async (tx): Promise<SettleOutcome | null> => {
    const read = await readSettlement(tx, challengeId);
    if (!read || read.c.status !== "open" || now.getTime() < read.c.closesAt.getTime()) return null;
    const { c, entrants, attempts, names } = read;

    const winner = pickWinner(attempts.map((a) => ({ attemptId: a.id, score: a.score, submittedAt: a.submittedAt })));
    const pot = potOf(c, entrants.length);

    if (!winner) return refundEveryoneAndSettle(tx, c, entrants, now, "no_attempts");
    return payWinnerAndSettle(tx, c, entrants, attempts.find((a) => a.id === winner.attemptId)!, pot, names, now);
  });

/**
 * Settle one Live race: the earliest fully accurate finish wins (server-judged, the whole text
 * covered), paying the Prize plus the Pot exactly like an async settlement. Before the limit has
 * passed there is nothing to do (null) — the race keeps going; after it, every fee is refunded
 * and no prize is paid. A race is settled the moment its winning attempt lands (in the same
 * transaction), so this path also runs when nobody finishes accurately in time.
 */
export const settleRace = (db: Db, challengeId: string, now: Date): Promise<SettleOutcome | null> =>
  db.transaction((tx) => settleRaceInTx(tx, challengeId, now));

/** The settlement above, inside a caller's transaction (a winning attempt settles its own race). */
const settleRaceInTx = async (tx: Tx, challengeId: string, now: Date): Promise<SettleOutcome | null> => {
  const read = await readSettlement(tx, challengeId);
  if (!read || read.c.mode !== "race" || read.c.status !== "running") return null;
  const { c, entrants, attempts, names } = read;

  const targetLength = Array.from(c.text).length;
  const winner = pickRaceWinner(
    attempts.map((a) => ({ attemptId: a.id, accuracy: a.accuracy, typed: Array.from(a.text).length, submittedAt: a.submittedAt })),
    targetLength,
  );
  const pot = potOf(c, entrants.length);

  if (winner) return payWinnerAndSettle(tx, c, entrants, attempts.find((a) => a.id === winner.attemptId)!, pot, names, now);
  const endsAt = raceEndsAt(toRaceState(c));
  if (!endsAt || now.getTime() < endsAt.getTime()) return null;
  return refundEveryoneAndSettle(tx, c, entrants, now, "no_accurate_attempt");
};

/**
 * Housekeeping on the read/join path (like `expireDueShares`): settle every Challenge whose window
 * has closed AND every Live race whose typing window has passed, one transaction each. Also called
 * before a Season ends so an undecided Challenge that just finished does not block the end.
 * `SKIP LOCKED` keeps concurrent sweeps apart.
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
  const dueRaces = await db
    .select({ id: challenges.id })
    .from(challenges)
    .where(
      and(
        eq(challenges.status, "running"),
        eq(challenges.mode, "race"),
        lte(challenges.startsAt, new Date(now.getTime() - 1)),
        sql`${challenges.startsAt} + make_interval(secs => ${challenges.timeLimitMs} / 1000.0) <= ${now.toISOString()}`,
      ),
    )
    .orderBy(asc(challenges.startsAt))
    .limit(50)
    .for("update", { skipLocked: true });
  for (const { id } of dueRaces) {
    const outcome = await settleRace(db, id, now);
    if (outcome) settled += 1;
  }
  return settled;
};

/**
 * Reveal every Live race whose start moment has arrived: mark it revealed and push the text to
 * each entrant's sockets. This is the only way race text crosses the wire — the challenge views
 * withhold it (`revealedAt === null`) so it cannot reach any client before the start. Idempotent:
 * the `revealedAt` guard keeps a race from revealing twice. Returns the races revealed.
 */
export const revealDueRaces = async (db: Db, now: Date): Promise<number> => {
  const due = await db
    .select({ id: challenges.id })
    .from(challenges)
    .where(and(eq(challenges.status, "running"), eq(challenges.mode, "race"), isNull(challenges.revealedAt), lte(challenges.startsAt, now)))
    .orderBy(asc(challenges.startsAt))
    .limit(50)
    .for("update", { skipLocked: true });
  let revealed = 0;
  for (const { id } of due) {
    const done = await db.transaction(async (tx): Promise<boolean> => {
      const [c] = await tx.select().from(challenges).where(eq(challenges.id, id)).for("update");
      if (!c || c.mode !== "race" || c.status !== "running" || c.revealedAt !== null || !c.startsAt) return false;
      await tx.update(challenges).set({ revealedAt: now }).where(eq(challenges.id, c.id));
      const entrants = await tx
        .select({ playerId: challengeEntrants.playerId })
        .from(challengeEntrants)
        .where(eq(challengeEntrants.challengeId, c.id));
      const event: LiveEvent = {
        type: "race.started",
        data: { challengeId: c.id, text: c.text, timeLimitMs: c.timeLimitMs ?? 0, startedAt: c.startsAt.toISOString() },
      };
      for (const e of entrants) await publish(tx, { account: e.playerId }, event);
      return true;
    });
    if (done) revealed += 1;
  }
  return revealed;
};

/**
 * One tick of the race clock, run on an interval by the app (and before any challenge read):
 * reveals races whose start moment has arrived and settles races past their limit, so the reveal
 * and the refunds never wait for a request.
 */
export const runRaceTicks = async (db: Db, now: Date): Promise<void> => {
  await revealDueRaces(db, now);
  await settleDueChallenges(db, now);
};

/**
 * Start a Live race from the lobby: status moves to `running` and `startsAt` is set one server-set
 * countdown ahead. Every entrant is told the same start moment over the live socket the moment
 * this commits — the race text does not travel with it; the reveal push at `startsAt` carries it.
 */
export const startRace = (
  db: Db,
  adminId: string,
  challengeId: string,
  now: Date,
): Promise<
  | { ok: true; value: { challengeId: string; startsAt: string; serverNow: string; entrants: number; timeLimitMs: number } }
  | Refusal
> =>
  db.transaction(async (tx): Promise<{ ok: true; value: { challengeId: string; startsAt: string; serverNow: string; entrants: number; timeLimitMs: number } } | Refusal> => {
    const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
    if (!c) return refuse(404, "not_found");

    const [countRow] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(challengeEntrants)
      .where(eq(challengeEntrants.challengeId, challengeId));
    const entrantCount = countRow?.n ?? 0;

    const gated = decideRaceStart(toRaceState(c), entrantCount);
    if (!gated.ok) return refuse(gated.error.kind === "not_a_race" ? 400 : 409, gated.error.kind);

    const startsAt = new Date(now.getTime() + RACE_COUNTDOWN_MS);
    await tx.update(challenges).set({ status: "running", startsAt }).where(eq(challenges.id, c.id));

    await recordAuditEvent(tx, {
      kind: "race.started",
      actorId: adminId,
      seasonId: c.seasonId,
      payload: { challengeId: c.id, startsAt: startsAt.toISOString(), entrants: entrantCount, timeLimitMs: c.timeLimitMs ?? 0 },
    });

    const entrants = await tx
      .select({ playerId: challengeEntrants.playerId })
      .from(challengeEntrants)
      .where(eq(challengeEntrants.challengeId, challengeId));
    for (const e of entrants) {
      await notify(tx, e.playerId, {
        kind: "race.starting",
        data: { challengeId: c.id, startsAt: startsAt.toISOString(), serverNow: now.toISOString(), timeLimitMs: c.timeLimitMs ?? 0 },
      });
    }

    return {
      ok: true,
      value: { challengeId: c.id, startsAt: startsAt.toISOString(), serverNow: now.toISOString(), entrants: entrantCount, timeLimitMs: c.timeLimitMs ?? 0 },
    };
  });

/**
 * One racer's live progress ping: validated, gated by the race clock, and fanned out to every
 * entrant's sockets (the pinger included, so every board is fed the same way). Display only —
 * the server re-scores every Attempt, so a lying client can decorate nothing but its own row.
 */
export const publishRaceProgress = (
  db: Db,
  playerId: string,
  challengeId: string,
  rawTyped: unknown,
  now: Date,
): Promise<{ ok: true; value: { typed: number; total: number } } | Refusal> =>
  db.transaction(async (tx): Promise<{ ok: true; value: { typed: number; total: number } } | Refusal> => {
    const [c] = await tx.select().from(challenges).where(eq(challenges.id, challengeId)).for("update");
    if (!c) return refuse(404, "not_found");
    if (c.mode !== "race") return refuse(400, "not_a_race");

    const gated = decideRaceAttempt(toRaceState(c), now);
    if (!gated.ok) return refuse(409, gated.error.kind);

    const [seat] = await tx
      .select({ id: challengeEntrants.id })
      .from(challengeEntrants)
      .where(and(eq(challengeEntrants.challengeId, challengeId), eq(challengeEntrants.playerId, playerId)));
    if (!seat) return refuse(409, "not_an_entrant");

    if (typeof rawTyped !== "number" || !Number.isSafeInteger(rawTyped) || rawTyped < 0 || rawTyped > MAX_CHALLENGE_TEXT) {
      return refuse(400, "invalid_progress");
    }

    const [name] = await tx.select({ username: accounts.username }).from(accounts).where(eq(accounts.id, playerId));
    const entrants = await tx
      .select({ playerId: challengeEntrants.playerId })
      .from(challengeEntrants)
      .where(eq(challengeEntrants.challengeId, challengeId));
    const event: LiveEvent = {
      type: "race.progress",
      data: { challengeId, playerId, player: name?.username ?? playerId, typed: rawTyped, total: Array.from(c.text).length },
    };
    for (const e of entrants) await publish(tx, { account: e.playerId }, event);
    return { ok: true, value: { typed: rawTyped, total: event.data.total } };
  });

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

  return { ...view, attempts: summaries, ...(viewer.role === "admin" ? { admin: { attempts: adminAttempts } } : { admin: null }), serverNow: now.toISOString() };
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
        // `mode` and `timeLimitMs` are `unknown` on purpose: core `parseRaceInput` answers 400 (not Elysia's 422).
        body: t.Object({
          text: t.String(),
          prize: t.Unknown(),
          entryFee: t.Unknown(),
          opensAt: t.String(),
          closesAt: t.String(),
          mode: t.Optional(t.Unknown()),
          timeLimitMs: t.Optional(t.Unknown()),
        }),
      },
    )
    .post(
      "/admin/challenges/:id/start",
      async ({ account, params, status }) => {
        const started = await startRace(db, account.id, params.id, clock());
        return started.ok ? started.value : status(started.code, { error: started.error });
      },
      { admin: true, params: t.Object({ id: t.String({ format: "uuid" }) }) },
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
    )
    .post(
      "/challenges/:id/progress",
      async ({ account, params, body, status }) => {
        const pinged = await publishRaceProgress(db, account.id, params.id, body.typed, clock());
        return pinged.ok ? pinged.value : status(pinged.code, { error: pinged.error });
      },
      {
        player: true,
        params: t.Object({ id: t.String({ format: "uuid" }) }),
        // `typed` is `unknown` on purpose: the route answers 400 `invalid_progress` (not Elysia's 422).
        body: t.Object({ typed: t.Unknown() }),
      },
    );
};
