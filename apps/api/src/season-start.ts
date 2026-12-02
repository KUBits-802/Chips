import { and, asc, eq } from "drizzle-orm";
import { err, move, ok, planSeasonStart, type Result, type SeasonStartError } from "@chips/core";
import { recordAuditEvent } from "./audit.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, seasons } from "./db/schema.ts";
import { postTransaction } from "./ledger.ts";
import { currentSeason, toSeasonView, type SeasonView } from "./seasons.ts";

export type StartedSeason = { readonly season: SeasonView; readonly minted: number };

/**
 * Start a Season: one active Season only, then one `season_start` Transaction per active
 * Player (not pending, rejected or frozen), all in one database transaction.
 */
export const startSeason = (
  db: Db,
  input: { adminId: string; reason: string; startingBalance?: number },
): Promise<Result<StartedSeason, SeasonStartError>> =>
  db.transaction(async (tx): Promise<Result<StartedSeason, SeasonStartError>> => {
    const players = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.role, "player"), eq(accounts.status, "active")))
      .orderBy(asc(accounts.id));
    const plan = planSeasonStart({
      hasActiveSeason: (await currentSeason(tx)) !== null,
      reason: input.reason,
      ...(input.startingBalance !== undefined ? { startingBalance: input.startingBalance } : {}),
      playerIds: players.map((p) => p.id),
    });
    if (!plan.ok) return plan;

    // The unique index settles a race between two admins: the loser inserts nothing.
    const [row] = await tx
      .insert(seasons)
      .values({ startingBalance: plan.value.startingBalance, startedBy: input.adminId })
      .onConflictDoNothing()
      .returning();
    if (!row) return err({ kind: "season_already_active" });

    await recordAuditEvent(tx, {
      kind: "season.started",
      actorId: input.adminId,
      reason: plan.value.reason,
      seasonId: row.id,
      payload: { startingBalance: row.startingBalance, players: plan.value.playerIds.length },
    });
    for (const playerId of plan.value.playerIds) {
      await mintStartingBalance(tx, { playerId, adminId: input.adminId, reason: plan.value.reason, amount: row.startingBalance });
    }
    return ok({ season: toSeasonView(row), minted: plan.value.playerIds.length });
  });

/** Mint the Starting balance to one Player: a `season_start` Transaction. */
export const mintStartingBalance = async (
  tx: Db | Tx,
  input: { playerId: string; adminId: string; reason: string; amount: number },
): Promise<void> => {
  const posted = await postTransaction(tx, {
    kind: "season_start",
    actorId: input.adminId,
    reason: input.reason,
    entries: move({ kind: "mint" }, { kind: "player", id: input.playerId }, input.amount),
  });
  // The inputs were validated and the season exists, so a domain error here is a bug: roll everything back.
  if (!posted.ok) throw new Error(`season_start failed for ${input.playerId}: ${posted.error.kind}`);
};
