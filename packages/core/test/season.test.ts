import { describe, expect, test } from "bun:test";
import { DEFAULT_STARTING_BALANCE, planSeasonStart } from "../src/index.ts";

describe("planSeasonStart", () => {
  test("defaults to 1,000 chips and mints once to each active player", () => {
    const plan = planSeasonStart({ hasActiveSeason: false, reason: " new year ", playerIds: ["a", "b"] });
    expect(DEFAULT_STARTING_BALANCE).toBe(1000);
    expect(plan).toEqual({ ok: true, value: { startingBalance: 1000, reason: "new year", playerIds: ["a", "b"] } });
  });

  test("refuses to start while a season is active", () => {
    expect(planSeasonStart({ hasActiveSeason: true, reason: "r", playerIds: [] })).toEqual({
      ok: false,
      error: { kind: "season_already_active" },
    });
  });

  test("needs a Reason", () => {
    expect(planSeasonStart({ hasActiveSeason: false, reason: " ", playerIds: [] })).toEqual({
      ok: false,
      error: { kind: "reason_required" },
    });
  });

  test("a starting balance must be a positive safe integer", () => {
    for (const bad of [0, -1, 2.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(planSeasonStart({ hasActiveSeason: false, reason: "r", startingBalance: bad, playerIds: [] })).toEqual({
        ok: false,
        error: { kind: "invalid_amount" },
      });
    }
    expect(planSeasonStart({ hasActiveSeason: false, reason: "r", startingBalance: 250, playerIds: [] })).toMatchObject({
      ok: true,
      value: { startingBalance: 250 },
    });
  });
});
