import { describe, expect, test } from "bun:test";
import { DEFAULT_STARTING_BALANCE, planSeasonEnd, planSeasonStart, rankStandings } from "../src/index.ts";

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

describe("rankStandings", () => {
  test("ranks by balance, highest first, with ties sharing a rank and the next rank skipped", () => {
    const standings = rankStandings([
      { playerId: "a", username: "alice", balance: 300 },
      { playerId: "b", username: "bob", balance: 900 },
      { playerId: "c", username: "cara", balance: 300 },
      { playerId: "d", username: "dan", balance: 0 },
    ]);
    expect(standings.map((s) => [s.rank, s.username, s.balance])).toEqual([
      [1, "bob", 900],
      [2, "alice", 300],
      [2, "cara", 300],
      [4, "dan", 0],
    ]);
  });

  test("nobody to rank gives an empty list", () => {
    expect(rankStandings([])).toEqual([]);
  });
});

describe("planSeasonEnd", () => {
  test("needs an active season and a Reason", () => {
    expect(planSeasonEnd({ hasActiveSeason: false, reason: "r" })).toEqual({ ok: false, error: { kind: "no_active_season" } });
    expect(planSeasonEnd({ hasActiveSeason: true, reason: " " })).toEqual({ ok: false, error: { kind: "reason_required" } });
    expect(planSeasonEnd({ hasActiveSeason: true, reason: " party over " })).toEqual({ ok: true, value: { reason: "party over" } });
  });
});
