import { eq } from "drizzle-orm";
import { Elysia, t } from "elysia";
import {
  checkChipAction,
  dailyRewardStatus,
  move,
  parseReason,
  parseRewardConfig,
  planClaim,
  type DailyRewardStatus,
  type RewardConfig,
  type StreakState,
} from "@chips/core";
import { recordAuditEvent } from "./audit.ts";
import type { Deps } from "./app.ts";
import type { Db, Tx } from "./db/client.ts";
import { accounts, dailyClaims, dailyRewardConfig, dailyStreaks, type AccountRow } from "./db/schema.ts";
import { getBalance, postTransaction, type PostError } from "./ledger.ts";

/** The wall clock. Tests pass their own through `Deps.now` so "now" can sit on either side of Bangkok midnight. */
export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

export const getRewardConfig = async (db: Db | Tx): Promise<RewardConfig> => {
  const [row] = await db.select().from(dailyRewardConfig);
  if (!row) throw new Error("daily_reward_config row is missing (the migration seeds it)");
  return { base: row.base, step: row.step, cap: row.cap };
};

const NO_STREAK: StreakState = { lastClaimDay: null, streak: 0, longest: 0 };

export const getStreak = async (db: Db | Tx, playerId: string): Promise<StreakState> => {
  const [row] = await db.select().from(dailyStreaks).where(eq(dailyStreaks.playerId, playerId));
  return row ? { lastClaimDay: row.lastClaimDay, streak: row.streak, longest: row.longest } : NO_STREAK;
};

/** Thrown inside the claim transaction when the unique (player, day) key refuses the row, so the chips roll back with it. */
class DuplicateClaim extends Error {}

export type ClaimResult =
  | { readonly ok: true; readonly amount: number; readonly status: DailyRewardStatus; readonly balance: number }
  | { readonly ok: false; readonly error: "already_claimed" | "no_active_season" | "account_frozen" | "forbidden" | "not_approved" };

/**
 * Claim today's Daily reward: one database transaction holding the streak update, the
 * `daily_reward` Ledger Transaction (from Mint) with its Audit event, and the claim row.
 * The unique key (player, Bangkok day) on `daily_claims` is what refuses a second claim,
 * even when two requests race: the loser's whole transaction, chips included, rolls back.
 */
export const claimDailyReward = async (db: Db, playerId: string, now: Date): Promise<ClaimResult> => {
  try {
    return await db.transaction(async (tx): Promise<ClaimResult> => {
      // Re-check on the locked row: a freeze that raced with the request still wins.
      const [account] = await tx.select().from(accounts).where(eq(accounts.id, playerId)).for("share");
      const allowed = account ? checkChipAction(account) : null;
      if (!allowed) return { ok: false, error: "forbidden" };
      if (!allowed.ok) return { ok: false, error: allowed.error.kind };

      const [existing] = await tx.select().from(dailyStreaks).where(eq(dailyStreaks.playerId, playerId)).for("update");
      const state: StreakState = existing
        ? { lastClaimDay: existing.lastClaimDay, streak: existing.streak, longest: existing.longest }
        : NO_STREAK;
      const config = await getRewardConfig(tx);

      const plan = planClaim(state, config, now);
      if (!plan.ok) return { ok: false, error: "already_claimed" };
      const { day, streak, amount, longest } = plan.value;

      const posted = await postTransaction(tx, {
        kind: "daily_reward",
        actorId: playerId,
        entries: move({ kind: "mint" }, { kind: "player", id: playerId }, amount),
        note: `Daily reward, streak day ${streak}`,
      });
      if (!posted.ok) return { ok: false, error: toClaimError(posted.error) };

      const [claim] = await tx
        .insert(dailyClaims)
        .values({ playerId, day, streak, amount, transactionId: posted.value.id, seasonId: posted.value.seasonId })
        .onConflictDoNothing({ target: [dailyClaims.playerId, dailyClaims.day] })
        .returning({ id: dailyClaims.id });
      if (!claim) throw new DuplicateClaim();

      await tx
        .insert(dailyStreaks)
        .values({ playerId, streak, longest, lastClaimDay: day })
        .onConflictDoUpdate({ target: dailyStreaks.playerId, set: { streak, longest, lastClaimDay: day } });

      const after: StreakState = { lastClaimDay: day, streak, longest };
      return {
        ok: true,
        amount,
        status: dailyRewardStatus(after, config, now),
        balance: posted.value.balancesAfter[playerId] ?? (await getBalance(tx, playerId)),
      };
    });
  } catch (e) {
    if (e instanceof DuplicateClaim) return { ok: false, error: "already_claimed" };
    throw e;
  }
};

const toClaimError = (e: PostError): "no_active_season" => {
  // The only domain failure a mint-to-player daily_reward can hit is a missing Season; anything else is a bug.
  if (e.kind === "no_active_season") return "no_active_season";
  throw new Error(`daily_reward could not be posted: ${e.kind}`);
};

export const changeRewardConfig = async (
  db: Db,
  input: { adminId: string; config: RewardConfig; reason: string },
): Promise<{ before: RewardConfig; after: RewardConfig }> =>
  db.transaction(async (tx) => {
    const [row] = await tx.select().from(dailyRewardConfig).for("update");
    if (!row) throw new Error("daily_reward_config row is missing");
    const before = { base: row.base, step: row.step, cap: row.cap };
    await tx.update(dailyRewardConfig).set({ ...input.config, updatedBy: input.adminId, updatedAt: new Date() });
    await recordAuditEvent(tx, {
      kind: "daily_reward.rate_changed",
      actorId: input.adminId,
      reason: input.reason,
      payload: { before, after: input.config },
    });
    return { before, after: input.config };
  });

type CurrentSession = (cookie: Record<string, { value?: unknown }>) => Promise<{ account: AccountRow; sessionId: string } | null>;

/**
 * Daily reward routes.
 *   GET  /api/daily-reward              member: the rates, and a Player's streak status (null for an Admin)
 *   POST /api/daily-reward/claim        player: claim today's reward
 *   POST /api/admin/daily-reward/rates  admin: change base/step/cap with a Reason
 */
export const dailyReward = (deps: Deps, currentSession: CurrentSession) => {
  const { db } = deps;
  const now = deps.now ?? systemClock;

  return new Elysia({ name: "daily-reward" })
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
    .get(
      "/daily-reward",
      async ({ account }) => {
        const config = await getRewardConfig(db);
        const status = account.role === "player" ? dailyRewardStatus(await getStreak(db, account.id), config, now()) : null;
        return { config, status };
      },
      { member: true },
    )
    .post(
      "/daily-reward/claim",
      async ({ account, status }) => {
        const claimed = await claimDailyReward(db, account.id, now());
        if (claimed.ok) return { amount: claimed.amount, status: claimed.status, balance: claimed.balance };
        // account_frozen / forbidden / not_approved are caught by the `player` guard; they only show here when a freeze races the request.
        return claimed.error === "account_frozen" || claimed.error === "forbidden" || claimed.error === "not_approved"
          ? status(403, { error: claimed.error })
          : status(409, { error: claimed.error });
      },
      { player: true },
    )
    .post(
      "/admin/daily-reward/rates",
      async ({ account, body, status }) => {
        const reason = parseReason(body.reason);
        if (!reason.ok) return status(400, { error: "reason_required" as const });
        const config = parseRewardConfig(body);
        if (!config.ok) return status(400, { error: "invalid_config" as const });
        return changeRewardConfig(db, { adminId: account.id, config: config.value, reason: reason.value });
      },
      { admin: true, body: t.Object({ base: t.Number(), step: t.Number(), cap: t.Number(), reason: t.String() }) },
    );
};
