import { describe, expect, test } from "bun:test";
import {
  MAX_RACE_TIME_LIMIT_MS,
  MIN_RACE_TIME_LIMIT_MS,
  RACE_COUNTDOWN_MS,
  decideRaceAttempt,
  decideRaceStart,
  isRaceFinish,
  parseRaceInput,
  pickRaceWinner,
  racePhase,
  scoreAttempt,
  type RaceState,
} from "../src/index.ts";

const at = (iso: string) => new Date(iso);
const START = "2026-03-10T12:00:00Z";

/** A race that is live right now: started 5s ago with a 60s limit. */
const live = (overrides: Partial<RaceState> = {}): RaceState => ({
  mode: "race",
  status: "running",
  startsAt: at("2026-03-10T12:00:00Z"),
  timeLimitMs: 60_000,
  ...overrides,
});

describe("parseRaceInput", () => {
  test("a missing mode is an async challenge with no time limit", () => {
    expect(parseRaceInput({ mode: undefined, timeLimitMs: undefined })).toEqual({
      ok: true,
      value: { mode: "async", timeLimitMs: null },
    });
  });

  test("a race carries a whole time limit inside the bounds", () => {
    const parsed = parseRaceInput({ mode: "race", timeLimitMs: 60_000 });
    expect(parsed).toEqual({ ok: true, value: { mode: "race", timeLimitMs: 60_000 } });
    expect(parseRaceInput({ mode: "race", timeLimitMs: MIN_RACE_TIME_LIMIT_MS }).ok).toBe(true);
    expect(parseRaceInput({ mode: "race", timeLimitMs: MAX_RACE_TIME_LIMIT_MS }).ok).toBe(true);
  });

  test("a time limit outside the bounds, fractional or non-numeric is refused", () => {
    for (const timeLimitMs of [MIN_RACE_TIME_LIMIT_MS - 1, MAX_RACE_TIME_LIMIT_MS + 1, 1.5, "60", null, Number.NaN]) {
      expect(parseRaceInput({ mode: "race", timeLimitMs })).toEqual({ ok: false, error: { kind: "invalid_time_limit" } });
    }
  });

  test("a race without a time limit is refused; an async challenge with one is too", () => {
    expect(parseRaceInput({ mode: "race", timeLimitMs: undefined })).toEqual({ ok: false, error: { kind: "invalid_time_limit" } });
    expect(parseRaceInput({ mode: "async", timeLimitMs: 60_000 })).toEqual({ ok: false, error: { kind: "invalid_time_limit" } });
  });

  test("an unknown mode is refused", () => {
    for (const mode of ["sprint", "", 42, null]) {
      expect(parseRaceInput({ mode, timeLimitMs: undefined })).toEqual({ ok: false, error: { kind: "invalid_mode" } });
    }
  });
});

describe("racePhase", () => {
  test("an open race sits in the lobby", () => {
    expect(racePhase({ ...live(), status: "open", startsAt: null }, at(`${START}`))).toBe("lobby");
  });

  test("between the start moment and the limit the race is live; before it, countdown", () => {
    expect(racePhase(live(), at("2026-03-10T11:59:59.999Z"))).toBe("countdown");
    expect(racePhase(live(), at(START))).toBe("live");
    expect(racePhase(live(), at("2026-03-10T12:00:59.999Z"))).toBe("live");
  });

  test("past the limit the race is over until the sweep settles it", () => {
    expect(racePhase(live(), at("2026-03-10T12:01:00Z"))).toBe("over");
    expect(racePhase(live({ timeLimitMs: 1 }), at("2026-03-10T12:00:00.001Z"))).toBe("over");
  });

  test("an async challenge and a settled race have no race phase", () => {
    expect(racePhase({ ...live(), mode: "async" }, at(START))).toBeNull();
    expect(racePhase({ ...live(), status: "settled" }, at(START))).toBeNull();
    expect(racePhase({ ...live(), status: "cancelled" }, at(START))).toBeNull();
  });
});

describe("decideRaceStart", () => {
  test("an open race with at least one entrant can start", () => {
    const lobby: RaceState = { ...live(), status: "open", startsAt: null };
    expect(decideRaceStart(lobby, 2)).toEqual({ ok: true, value: undefined });
    expect(decideRaceStart(lobby, 1)).toEqual({ ok: true, value: undefined });
  });

  test("a race with no entrants cannot start", () => {
    const lobby: RaceState = { ...live(), status: "open", startsAt: null };
    expect(decideRaceStart(lobby, 0)).toEqual({ ok: false, error: { kind: "no_entrants" } });
  });

  test("an async challenge is not a race", () => {
    expect(decideRaceStart({ ...live(), mode: "async", status: "open", startsAt: null }, 3)).toEqual({
      ok: false,
      error: { kind: "not_a_race" },
    });
  });

  test("starting twice, or after the race settled or was cancelled, is refused", () => {
    expect(decideRaceStart(live(), 2)).toEqual({ ok: false, error: { kind: "race_already_started" } });
    expect(decideRaceStart({ ...live(), status: "settled" }, 2)).toEqual({ ok: false, error: { kind: "challenge_closed" } });
    expect(decideRaceStart({ ...live(), status: "cancelled" }, 2)).toEqual({ ok: false, error: { kind: "challenge_cancelled" } });
  });
});

describe("decideRaceAttempt", () => {
  const mid = at("2026-03-10T12:00:30Z");

  test("a live race accepts the attempt", () => {
    expect(decideRaceAttempt(live(), mid)).toEqual({ ok: true, value: undefined });
    expect(decideRaceAttempt(live(), at(START))).toEqual({ ok: true, value: undefined });
  });

  test("before the admin starts the race, nothing is accepted", () => {
    const lobby: RaceState = { ...live(), status: "open", startsAt: null };
    expect(decideRaceAttempt(lobby, mid)).toEqual({ ok: false, error: { kind: "race_not_started" } });
  });

  test("during the countdown the attempt is refused: nobody types early", () => {
    expect(decideRaceAttempt(live(), at("2026-03-10T11:59:59.999Z"))).toEqual({ ok: false, error: { kind: "race_not_started" } });
  });

  test("after the limit the race is over", () => {
    expect(decideRaceAttempt(live(), at("2026-03-10T12:01:00Z"))).toEqual({ ok: false, error: { kind: "race_over" } });
  });

  test("a settled race is closed and a cancelled one is gone", () => {
    expect(decideRaceAttempt({ ...live(), status: "settled" }, mid)).toEqual({ ok: false, error: { kind: "challenge_closed" } });
    expect(decideRaceAttempt({ ...live(), status: "cancelled" }, mid)).toEqual({ ok: false, error: { kind: "challenge_cancelled" } });
  });

  test("an async challenge is not raced through this gate", () => {
    expect(decideRaceAttempt({ ...live(), mode: "async" }, mid)).toEqual({ ok: false, error: { kind: "not_a_race" } });
  });
});

describe("isRaceFinish", () => {
  const target = "สวัสดีครับ"; // 10 code points

  test("the whole text, perfectly typed, finishes", () => {
    const s = scoreAttempt({ target, attemptText: target, durationMs: 30_000 });
    expect(isRaceFinish(s, 10)).toBe(true);
  });

  test("stopping early keeps accuracy 1 but is not a finish: the text must be complete", () => {
    const s = scoreAttempt({ target, attemptText: "สวัสดี", durationMs: 30_000 });
    expect(s.accuracy).toBe(1);
    expect(s.typed).toBe(6);
    expect(isRaceFinish(s, 10)).toBe(false);
  });

  test("a sloppy or overlong attempt never finishes", () => {
    const sloppy = scoreAttempt({ target, attemptText: target.replace("ี", "ิ"), durationMs: 30_000 });
    expect(sloppy.accuracy).toBeLessThan(1);
    expect(isRaceFinish(sloppy, 10)).toBe(false);
    const overlong = scoreAttempt({ target, attemptText: target + "ครับ", durationMs: 30_000 });
    expect(overlong.typed).toBe(14);
    expect(isRaceFinish(overlong, 10)).toBe(false);
  });

  test("typing past the target costs accuracy, so extra junk disqualifies", () => {
    const s = scoreAttempt({ target: "ก", attemptText: "กก", durationMs: 30_000 });
    expect(isRaceFinish(s, 1)).toBe(false);
  });
});

describe("pickRaceWinner", () => {
  const attempt = (id: string, accuracy: number, submittedAt: string, typed = 10) => ({ attemptId: id, accuracy, submittedAt: at(submittedAt), typed });
  const total = 10;

  test("no accurate finish, no winner", () => {
    expect(pickRaceWinner([], total)).toBeNull();
    expect(pickRaceWinner([attempt("a", 0.9, "2026-03-10T12:00:10Z")], total)).toBeNull();
    // Accurate but short: not a finish.
    expect(pickRaceWinner([attempt("b", 1, "2026-03-10T12:00:10Z", 5)], total)).toBeNull();
  });

  test("the earliest accurate finish wins, even against a later one", () => {
    const winner = pickRaceWinner(
      [attempt("late", 1, "2026-03-10T12:00:20Z"), attempt("early", 1, "2026-03-10T12:00:05Z")],
      total,
    );
    expect(winner?.attemptId).toBe("early");
  });

  test("a faster sloppy attempt loses to a slower perfect one", () => {
    const winner = pickRaceWinner(
      [attempt("sloppy", 0.5, "2026-03-10T12:00:01Z"), attempt("perfect", 1, "2026-03-10T12:00:30Z")],
      total,
    );
    expect(winner?.attemptId).toBe("perfect");
  });

  test("a tie on finish time is still deterministic (by attempt id)", () => {
    const same = "2026-03-10T12:00:10Z";
    expect(pickRaceWinner([attempt("bbb", 1, same), attempt("aaa", 1, same)], total)?.attemptId).toBe("aaa");
  });

  test("the countdown is part of every start: it is a positive constant", () => {
    expect(RACE_COUNTDOWN_MS).toBeGreaterThan(0);
  });
});
