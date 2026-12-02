import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { err, move, ok, planSeasonEnd, rankStandings, type Result, type SeasonEndError } from "@chips/core";
import { recordAuditEvent } from "./audit.ts";
import { countOpenChallenges, settleDueChallenges } from "./challenges.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, ledgerBalances, loans, paymentRequestShares, seasons, seasonStandings } from "./db/schema.ts";
import { postTransaction } from "./ledger.ts";
import { closeSeasonLoans } from "./loans.ts";
import { cancelAllPendingRequests } from "./payment-requests.ts";
import { currentSeason, toSeasonView, type SeasonView } from "./seasons.ts";

/** Why a Season cannot end right now (besides having no active Season or no Reason). */
export type SeasonEndBlock = { readonly kind: "open_challenges"; readonly count: number };

/**
 * HOOK for #13 (Challenges), implemented: a Season cannot end while a Challenge is undecided.
 * Counts the Season's `open` Challenges (plus `running` ones, a Live race state #14 sets).
 *
 * `endSeason` calls this inside its database transaction, AFTER taking the Season lock exclusively
 * and BEFORE anything is changed, so the count cannot race: Challenge creation share-locks the
 * Season, and settlement or cancellation flips the status before releasing the row. The route maps
 * a block to 409 `open_challenges` and the web words it (`messages.ts`).
 */
export const checkSeasonCanEnd = async (tx: Tx, seasonId: string): Promise<Result<void, SeasonEndBlock>> => {
  const open = await countOpenChallenges(tx, seasonId);
  return open > 0 ? err({ kind: "open_challenges", count: open }) : ok(undefined);
};

export type EndedSeason = {
  readonly season: SeasonView;
  /** Players whose balance was burned (balance above 0) and the chips burned. */
  readonly burned: { readonly players: number; readonly chips: number };
  readonly standings: number;
  readonly loans: { readonly cancelled: number; readonly writtenOff: number };
  readonly requestsCancelled: number;
};

/**
 * End the current Season in ONE database transaction. Nothing is left half-ended: any failure rolls it all back.
 *
 * Before the transaction: settle every Challenge whose window has closed (`settleDueChallenges`), so a
 * Challenge that just finished does not block the end. One that is still inside its window legitimately
 * blocks (`open_challenges`, 409).
 *
 * Lock order (chosen so it cannot deadlock with the other chip paths, which all lock a loan or request row
 * first and the Season second):
 *   1. every open loan and pending request share, by id;
 *   2. the Season row, EXCLUSIVELY. Every chip movement share-locks the Season, so this waits for movements in
 *      flight and holds off new ones until commit. A waiter that wakes after the commit finds no active Season
 *      and is refused (`no_active_season`). So each racing request either completed before the end or is refused.
 * Then, still inside the transaction:
 *   3. the guard hook (`checkSeasonCanEnd`);
 *   4. snapshot the Final standings;
 *   5. close loans (offered -> cancelled, active -> written_off) and cancel pending payment requests;
 *   6. burn every balance above 0 with a `season_reset` Transaction;
 *   7. mark the Season ended;
 *   8. record the `season.ended` Audit event.
 * Daily streaks are not touched.
 */
export const endSeason = async (
  db: Db,
  input: { adminId: string; reason: string; now: Date },
): Promise<Result<EndedSeason, SeasonEndError | SeasonEndBlock>> => {
  // Outside the transaction on purpose: settlement locks a Challenge first and the Season second,
  // the reverse of this function's order. Settled Challenges cannot deadlock the end below.
  await settleDueChallenges(db, input.now);
  return db.transaction(async (tx): Promise<Result<EndedSeason, SeasonEndError | SeasonEndBlock>> => {
    await tx.select({ id: loans.id }).from(loans).where(inArray(loans.status, ["offered", "active"])).orderBy(asc(loans.id)).for("update");
    await tx
      .select({ id: paymentRequestShares.id })
      .from(paymentRequestShares)
      .where(eq(paymentRequestShares.status, "pending"))
      .orderBy(asc(paymentRequestShares.id))
      .for("update");

    const season = await currentSeason(tx, { lock: "exclusive" });
    const plan = planSeasonEnd({ hasActiveSeason: season !== null, reason: input.reason });
    if (!plan.ok) return plan;
    if (!season) throw new Error("planSeasonEnd accepted a missing season");

    const blocked = await checkSeasonCanEnd(tx, season.id);
    if (!blocked.ok) return blocked;

    // Players who hold (or could hold) a Balance: approved accounts, frozen ones included.
    const rows = await tx
      .select({ playerId: accounts.id, username: accounts.username, balance: sql<number>`coalesce(${ledgerBalances.balance}, 0)::float8` })
      .from(accounts)
      .leftJoin(ledgerBalances, eq(ledgerBalances.account, sql`${accounts.id}::text`))
      .where(and(eq(accounts.role, "player"), inArray(accounts.status, ["active", "frozen"])))
      .orderBy(asc(accounts.id));
    const standings = rankStandings(rows.map((r) => ({ ...r, balance: Number(r.balance) })));
    if (standings.length > 0) {
      await tx.insert(seasonStandings).values(
        standings.map((s) => ({ seasonId: season.id, playerId: s.playerId, username: s.username, rank: s.rank, finalBalance: s.balance })),
      );
    }

    const closure = await closeSeasonLoans(tx, { seasonId: season.id, adminId: input.adminId, now: input.now });
    const requestsCancelled = await cancelAllPendingRequests(tx, input.now);

    const burned = { players: 0, chips: 0 };
    for (const s of [...standings].sort((a, b) => (a.playerId < b.playerId ? -1 : 1))) {
      if (s.balance === 0) continue;
      const posted = await postTransaction(tx, {
        kind: "season_reset",
        actorId: input.adminId,
        reason: plan.value.reason,
        entries: move({ kind: "player", id: s.playerId }, { kind: "burn" }, s.balance),
      });
      // The Season is locked and the balance was just read, so a domain error here is a bug: roll everything back.
      if (!posted.ok) throw new Error(`season_reset failed for ${s.playerId}: ${posted.error.kind}`);
      burned.players += 1;
      burned.chips += s.balance;
    }

    // The wall clock, read after every chip movement of the Season committed or was refused.
    const [ended] = await tx.update(seasons).set({ status: "ended", endedAt: sql`clock_timestamp()` }).where(eq(seasons.id, season.id)).returning();
    if (!ended) throw new Error("season row vanished");

    await recordAuditEvent(tx, {
      kind: "season.ended",
      actorId: input.adminId,
      reason: plan.value.reason,
      seasonId: season.id,
      payload: {
        players: standings.length,
        burned: burned.chips,
        burnedPlayers: burned.players,
        loansCancelled: closure.cancelled,
        loansWrittenOff: closure.writtenOff,
        requestsCancelled,
      },
    });

    return ok({
      season: toSeasonView(ended),
      burned,
      standings: standings.length,
      loans: { cancelled: closure.cancelled, writtenOff: closure.writtenOff },
      requestsCancelled,
    });
  });
};

export type StandingView = { readonly rank: number; readonly playerId: string; readonly username: string; readonly finalBalance: number };

/** The archived Final standings of a Season (rank, then username), or null when no such Season exists. */
export const getSeasonStandings = async (db: Db, seasonId: string): Promise<{ season: SeasonView; standings: StandingView[] } | null> => {
  const [season] = await db.select().from(seasons).where(eq(seasons.id, seasonId));
  if (!season) return null;
  const rows = await db
    .select()
    .from(seasonStandings)
    .where(eq(seasonStandings.seasonId, seasonId))
    .orderBy(asc(seasonStandings.rank), asc(seasonStandings.username));
  return {
    season: toSeasonView(season),
    standings: rows.map((r) => ({ rank: r.rank, playerId: r.playerId, username: r.username, finalBalance: r.finalBalance })),
  };
};
