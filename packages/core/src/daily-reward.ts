import { MAX_AMOUNT } from "./ledger.ts";
import { err, ok, type Result } from "./result.ts";

/**
 * The Daily reward and Streak rules. Pure: state, config and the current instant in,
 * a plan or a domain error out. The clock is a parameter, never read here.
 * A Bangkok calendar day is a UTC+7 date (Thailand has no daylight saving).
 */

export const DAILY_REWARD_AUDIT_KINDS = ["daily_reward.rate_changed"] as const;

/** A Bangkok calendar day as `YYYY-MM-DD`. Sorts and compares as text. */
export type BangkokDay = string;

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const bangkokDay = (at: Date): BangkokDay => new Date(at.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);

/** The Bangkok day after `day`. */
export const nextBangkokDay = (day: BangkokDay): BangkokDay =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

export type RewardConfig = { readonly base: number; readonly step: number; readonly cap: number };

export const DEFAULT_REWARD_CONFIG: RewardConfig = { base: 100, step: 20, cap: 200 };

export type InvalidRewardConfig = { readonly kind: "invalid_config" };

const wholeChips = (n: unknown, min: number): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= MAX_AMOUNT;

/** base >= 1, step >= 0, cap >= base, all whole Chips. Use at the boundary of the rate editor. */
export const parseRewardConfig = (raw: unknown): Result<RewardConfig, InvalidRewardConfig> => {
  if (typeof raw !== "object" || raw === null) return err({ kind: "invalid_config" });
  const { base, step, cap } = raw as Record<string, unknown>;
  if (!wholeChips(base, 1) || !wholeChips(step, 0) || !wholeChips(cap, 1) || cap < base)
    return err({ kind: "invalid_config" });
  return ok({ base, step, cap });
};

/** base + step x (streakDay - 1), capped. */
export const rewardAmount = (config: RewardConfig, streakDay: number): number =>
  Math.min(config.cap, config.base + config.step * (streakDay - 1));

/** What is stored per Player. Independent of Seasons: it carries over. */
export type StreakState = {
  readonly lastClaimDay: BangkokDay | null;
  /** The streak as of `lastClaimDay` (it may have lapsed since; see `liveStreak`). */
  readonly streak: number;
  readonly longest: number;
};

/** The streak as a Player sees it now: alive if they claimed today or yesterday, otherwise 0. */
const liveStreak = (state: StreakState, today: BangkokDay): number => {
  if (state.lastClaimDay === null) return 0;
  return state.lastClaimDay === today || nextBangkokDay(state.lastClaimDay) === today ? state.streak : 0;
};

export type ClaimPlan = {
  readonly day: BangkokDay;
  readonly streak: number;
  readonly amount: number;
  readonly longest: number;
};

export type ClaimError = { readonly kind: "already_claimed"; readonly day: BangkokDay };

export const planClaim = (state: StreakState, config: RewardConfig, now: Date): Result<ClaimPlan, ClaimError> => {
  const day = bangkokDay(now);
  if (state.lastClaimDay !== null && state.lastClaimDay >= day) return err({ kind: "already_claimed", day });
  const streak = liveStreak(state, day) + 1;
  return ok({ day, streak, amount: rewardAmount(config, streak), longest: Math.max(state.longest, streak) });
};

export type DailyRewardStatus = {
  readonly day: BangkokDay;
  readonly claimedToday: boolean;
  /** The current streak (0 when it lapsed or never started). */
  readonly streak: number;
  readonly longest: number;
  /** The streak day the next claim will be, and what it pays. */
  readonly nextStreakDay: number;
  readonly nextAmount: number;
};

export const dailyRewardStatus = (state: StreakState, config: RewardConfig, now: Date): DailyRewardStatus => {
  const day = bangkokDay(now);
  const streak = liveStreak(state, day);
  return {
    day,
    claimedToday: state.lastClaimDay === day,
    streak,
    longest: state.longest,
    nextStreakDay: streak + 1,
    nextAmount: rewardAmount(config, streak + 1),
  };
};
