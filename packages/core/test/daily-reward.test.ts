import { describe, expect, test } from "bun:test";
import {
  DEFAULT_REWARD_CONFIG,
  bangkokDay,
  dailyRewardStatus,
  parseRewardConfig,
  planClaim,
  rewardAmount,
  type RewardConfig,
  type StreakState,
} from "../src/index.ts";

const at = (iso: string) => new Date(iso);
const NEW: StreakState = { lastClaimDay: null, streak: 0, longest: 0 };
const config = DEFAULT_REWARD_CONFIG;

describe("bangkokDay", () => {
  test("23:59 and 00:00 +07:00 fall on different days", () => {
    expect(bangkokDay(at("2026-03-10T23:59:59+07:00"))).toBe("2026-03-10");
    expect(bangkokDay(at("2026-03-11T00:00:00+07:00"))).toBe("2026-03-11");
  });
  test("is not the UTC date", () => {
    expect(bangkokDay(at("2026-03-10T18:00:00Z"))).toBe("2026-03-11");
    expect(bangkokDay(at("2026-03-10T16:59:59Z"))).toBe("2026-03-10");
  });
  test("rolls over month and year ends", () => {
    expect(bangkokDay(at("2026-12-31T17:00:00Z"))).toBe("2027-01-01");
  });
});

describe("rewardAmount", () => {
  test("is base + step x (day - 1), capped", () => {
    expect([1, 2, 3, 5, 6, 7, 30].map((d) => rewardAmount(config, d))).toEqual([100, 120, 140, 180, 200, 200, 200]);
  });
  test("a zero step pays the base every day", () => {
    expect(rewardAmount({ base: 50, step: 0, cap: 500 }, 9)).toBe(50);
  });
});

describe("planClaim", () => {
  test("first ever claim is streak day 1", () => {
    const plan = planClaim(NEW, config, at("2026-03-10T09:00:00+07:00"));
    expect(plan).toEqual({ ok: true, value: { day: "2026-03-10", streak: 1, amount: 100, longest: 1 } });
  });

  test("a second claim the same Bangkok day is refused, even at 23:59", () => {
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 3, longest: 3 };
    const plan = planClaim(state, config, at("2026-03-10T23:59:59+07:00"));
    expect(plan).toEqual({ ok: false, error: { kind: "already_claimed", day: "2026-03-10" } });
  });

  test("a claim at 00:00 the next day continues the streak", () => {
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 3, longest: 3 };
    const plan = planClaim(state, config, at("2026-03-11T00:00:00+07:00"));
    expect(plan).toEqual({ ok: true, value: { day: "2026-03-11", streak: 4, amount: 160, longest: 4 } });
  });

  test("claiming 23:59 then 00:01 across midnight counts as consecutive days", () => {
    const first = planClaim(NEW, config, at("2026-03-10T23:59:00+07:00"));
    if (!first.ok) throw new Error("expected ok");
    const state: StreakState = { lastClaimDay: first.value.day, streak: first.value.streak, longest: first.value.longest };
    const second = planClaim(state, config, at("2026-03-11T00:01:00+07:00"));
    expect(second.ok && second.value.streak).toBe(2);
  });

  test("missing a whole day restarts at day 1 but keeps the longest streak", () => {
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 5, longest: 5 };
    const plan = planClaim(state, config, at("2026-03-12T08:00:00+07:00"));
    expect(plan).toEqual({ ok: true, value: { day: "2026-03-12", streak: 1, amount: 100, longest: 5 } });
  });

  test("the amount stops growing at the cap while the streak keeps counting", () => {
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 9, longest: 9 };
    const plan = planClaim(state, config, at("2026-03-11T08:00:00+07:00"));
    expect(plan).toEqual({ ok: true, value: { day: "2026-03-11", streak: 10, amount: 200, longest: 10 } });
  });

  test("uses the config given, so a rate change applies to the next claim", () => {
    const next: RewardConfig = { base: 10, step: 5, cap: 12 };
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 1, longest: 1 };
    const plan = planClaim(state, next, at("2026-03-11T08:00:00+07:00"));
    expect(plan.ok && plan.value.amount).toBe(12);
  });

  test("streaks continue across month and year boundaries", () => {
    const state: StreakState = { lastClaimDay: "2026-12-31", streak: 2, longest: 2 };
    const plan = planClaim(state, config, at("2027-01-01T01:00:00+07:00"));
    expect(plan.ok && plan.value.streak).toBe(3);
  });
});

describe("dailyRewardStatus", () => {
  test("new player: streak 0, next is day 1, claimable", () => {
    expect(dailyRewardStatus(NEW, config, at("2026-03-10T09:00:00+07:00"))).toEqual({
      day: "2026-03-10",
      claimedToday: false,
      streak: 0,
      longest: 0,
      nextStreakDay: 1,
      nextAmount: 100,
    });
  });
  test("claimed today: the streak is shown, the next amount is tomorrow's", () => {
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 3, longest: 4 };
    expect(dailyRewardStatus(state, config, at("2026-03-10T23:59:00+07:00"))).toMatchObject({
      claimedToday: true,
      streak: 3,
      longest: 4,
      nextStreakDay: 4,
      nextAmount: 160,
    });
  });
  test("claimed yesterday: the streak is still alive and today is claimable", () => {
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 3, longest: 3 };
    expect(dailyRewardStatus(state, config, at("2026-03-11T00:00:00+07:00"))).toMatchObject({
      claimedToday: false,
      streak: 3,
      nextStreakDay: 4,
      nextAmount: 160,
    });
  });
  test("a missed day shows streak 0 and the day-1 amount, matching planClaim", () => {
    const state: StreakState = { lastClaimDay: "2026-03-10", streak: 3, longest: 3 };
    const now = at("2026-03-12T10:00:00+07:00");
    const status = dailyRewardStatus(state, config, now);
    expect(status).toMatchObject({ streak: 0, nextStreakDay: 1, nextAmount: 100 });
    const plan = planClaim(state, config, now);
    expect(plan.ok && plan.value.amount).toBe(status.nextAmount);
  });
});

describe("parseRewardConfig", () => {
  test("accepts whole numbers with cap >= base and step >= 0", () => {
    expect(parseRewardConfig({ base: 100, step: 0, cap: 100 })).toEqual({ ok: true, value: { base: 100, step: 0, cap: 100 } });
  });
  test.each([
    { base: 0, step: 20, cap: 200 },
    { base: 100, step: -1, cap: 200 },
    { base: 100, step: 20, cap: 99 },
    { base: 1.5, step: 20, cap: 200 },
    { base: 100, step: 20, cap: 2e12 },
    { base: "100", step: 20, cap: 200 },
    null,
  ])("rejects %j", (raw) => {
    expect(parseRewardConfig(raw)).toEqual({ ok: false, error: { kind: "invalid_config" } });
  });
});
