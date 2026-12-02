/** Shapes of the Daily reward API responses (`apps/api/src/daily-reward.ts`). */
export type RewardConfig = { base: number; step: number; cap: number };

export type DailyStatus = {
  day: string;
  claimedToday: boolean;
  streak: number;
  longest: number;
  nextStreakDay: number;
  nextAmount: number;
};
