import { describe, expect, test } from "bun:test";
import {
  MAX_CHALLENGE_TEXT,
  challengePhase,
  decideAttempt,
  decideJoin,
  parseAttemptInput,
  parseChallengeInput,
  pickWinner,
  scoreAttempt,
  type ChallengeState,
} from "../src/index.ts";

const at = (iso: string) => new Date(iso);
const window = { opensAt: at("2026-03-10T09:00:00Z"), closesAt: at("2026-03-10T17:00:00Z") };
const state = (status: ChallengeState["status"] = "open"): ChallengeState => ({ status, ...window });

describe("scoreAttempt", () => {
  // "สวัสดีครับ" is 10 code points: two of them (ี, ั) are Thai combining marks, one code point each.
  const thai = "สวัสดีครับ";

  test("a perfect Thai attempt within one minute scores its WPM times full accuracy", () => {
    const s = scoreAttempt({ target: thai, attemptText: thai, durationMs: 60_000 });
    expect(s.typed).toBe(10);
    expect(s.matched).toBe(10);
    expect(s.accuracy).toBe(1);
    expect(s.wpm).toBe(2);
    expect(s.score).toBe(2);
  });

  test("a wrong tone mark (combining mark) costs one matched code point, not one character visually", () => {
    // ก + ้ vs ก + ๊: the base consonant matches, the combining mark does not.
    const s = scoreAttempt({ target: "ก้", attemptText: "ก๊", durationMs: 60_000 });
    expect(s.typed).toBe(2);
    expect(s.matched).toBe(1);
    expect(s.accuracy).toBe(0.5);
    expect(s.wpm).toBe(0.4);
    expect(s.score).toBeCloseTo(0.2);
  });

  test("typing is judged by Unicode code point, not UTF-16 unit", () => {
    // 👍 is one code point (two UTF-16 units); matching it scores one typed code point.
    const s = scoreAttempt({ target: "👍", attemptText: "👍", durationMs: 60_000 });
    expect(s.typed).toBe(1);
    expect(s.matched).toBe(1);
    expect(s.accuracy).toBe(1);
    expect(s.wpm).toBe(0.2);
  });

  test("extra code points past the target are typed but never match", () => {
    const s = scoreAttempt({ target: "ก", attemptText: "กก", durationMs: 60_000 });
    expect(s.typed).toBe(2);
    expect(s.matched).toBe(1);
    expect(s.accuracy).toBe(0.5);
  });

  test("stopping early keeps full accuracy but a low WPM", () => {
    const s = scoreAttempt({ target: thai, attemptText: "สวั", durationMs: 60_000 });
    expect(s.typed).toBe(3);
    expect(s.matched).toBe(3);
    expect(s.accuracy).toBe(1);
    expect(s.wpm).toBeCloseTo(0.6);
  });

  test("WPM scales with duration: the same text twice as fast doubles the score", () => {
    const slow = scoreAttempt({ target: thai, attemptText: thai, durationMs: 120_000 });
    const fast = scoreAttempt({ target: thai, attemptText: thai, durationMs: 60_000 });
    expect(fast.score).toBe(slow.score * 2);
  });

  test("a slower but cleaner attempt can beat a faster sloppy one", () => {
    // Clean: 5 of 5 code points in 30s -> WPM 2, accuracy 1, score 2.
    const clean = scoreAttempt({ target: "กขคงจ", attemptText: "กขคงจ", durationMs: 30_000 });
    expect(clean.score).toBeCloseTo(2);
    // Sloppy: a scramble typing only one code point in place, in 20s -> WPM 3, accuracy 0.2, score 0.6.
    const sloppy = scoreAttempt({ target: "กขคงจ", attemptText: "จงคขก", durationMs: 20_000 });
    expect(sloppy.accuracy).toBeCloseTo(0.2);
    expect(sloppy.score).toBeCloseTo(0.6);
    expect(clean.score).toBeGreaterThan(sloppy.score);
  });
});

describe("pickWinner", () => {
  const attempt = (id: string, score: number, submittedAt: string) => ({ attemptId: id, score, submittedAt: at(submittedAt) });

  test("no attempts, no winner", () => {
    expect(pickWinner([])).toBeNull();
  });

  test("the highest score wins", () => {
    expect(pickWinner([attempt("a", 10, "2026-03-10T10:00:00Z"), attempt("b", 20, "2026-03-10T11:00:00Z")])?.attemptId).toBe("b");
  });

  test("a tie goes to the earlier finish", () => {
    expect(pickWinner([attempt("late", 20, "2026-03-10T11:00:00Z"), attempt("early", 20, "2026-03-10T10:00:00Z")])?.attemptId).toBe(
      "early",
    );
  });

  test("a tie on score and time is still deterministic (by attempt id)", () => {
    const same = "2026-03-10T10:00:00Z";
    expect(pickWinner([attempt("bbb", 20, same), attempt("aaa", 20, same)])?.attemptId).toBe("aaa");
  });

  test("a better score beats an earlier finish (async ranks by score first)", () => {
    expect(pickWinner([attempt("early-low", 5, "2026-03-10T10:00:00Z"), attempt("late-high", 9, "2026-03-10T12:00:00Z")])?.attemptId).toBe(
      "late-high",
    );
  });
});

describe("challengePhase", () => {
  test("before, open, closed around the window", () => {
    expect(challengePhase(state(), at("2026-03-10T08:59:59Z"))).toBe("before");
    expect(challengePhase(state(), window.opensAt)).toBe("open");
    expect(challengePhase(state(), at("2026-03-10T12:00:00Z"))).toBe("open");
    expect(challengePhase(state(), window.closesAt)).toBe("closed");
    expect(challengePhase(state(), at("2026-03-11T00:00:00Z"))).toBe("closed");
  });
});

describe("decideJoin and decideAttempt", () => {
  const mid = at("2026-03-10T12:00:00Z");

  test("an open challenge inside the window accepts both", () => {
    expect(decideJoin(state(), mid)).toEqual({ ok: true, value: undefined });
    expect(decideAttempt(state(), mid)).toEqual({ ok: true, value: undefined });
  });

  test("before the window opens both are refused", () => {
    const early = at("2026-03-10T08:00:00Z");
    expect(decideJoin(state(), early)).toEqual({ ok: false, error: { kind: "outside_window" } });
    expect(decideAttempt(state(), early)).toEqual({ ok: false, error: { kind: "outside_window" } });
  });

  test("after the window closes both are refused", () => {
    const late = at("2026-03-10T18:00:00Z");
    expect(decideJoin(state(), late)).toEqual({ ok: false, error: { kind: "challenge_closed" } });
    expect(decideAttempt(state(), late)).toEqual({ ok: false, error: { kind: "challenge_closed" } });
  });

  test("a settled challenge is closed, a cancelled one is gone", () => {
    expect(decideJoin(state("settled"), mid)).toEqual({ ok: false, error: { kind: "challenge_closed" } });
    expect(decideJoin(state("cancelled"), mid)).toEqual({ ok: false, error: { kind: "challenge_cancelled" } });
    expect(decideAttempt(state("cancelled"), mid)).toEqual({ ok: false, error: { kind: "challenge_cancelled" } });
  });

  test("a race marked running is closed to async joins and attempts (#14 owns that flow)", () => {
    expect(decideJoin(state("running"), mid)).toEqual({ ok: false, error: { kind: "challenge_closed" } });
    expect(decideAttempt(state("running"), mid)).toEqual({ ok: false, error: { kind: "challenge_closed" } });
  });
});

describe("parseChallengeInput", () => {
  const input = {
    text: "  The quick brown fox  ",
    prize: 100,
    entryFee: 5,
    opensAt: "2026-03-10T09:00:00Z",
    closesAt: "2026-03-10T17:00:00Z",
  };

  test("trims the text and keeps the window", () => {
    const parsed = parseChallengeInput(input);
    expect(parsed.ok && parsed.value.text).toBe("The quick brown fox");
    expect(parsed.ok && parsed.value.entryFee).toBe(5);
    expect(parsed.ok && parsed.value.opensAt).toEqual(at("2026-03-10T09:00:00Z"));
  });

  test("an empty text is refused", () => {
    expect(parseChallengeInput({ ...input, text: "   " })).toEqual({ ok: false, error: { kind: "text_required" } });
    expect(parseChallengeInput({ ...input, text: "" })).toEqual({ ok: false, error: { kind: "text_required" } });
  });

  test("the text is bounded by code points, not characters", () => {
    expect(parseChallengeInput({ ...input, text: "ก".repeat(MAX_CHALLENGE_TEXT + 1) }).ok).toBe(false);
    const half = "ก้".repeat(MAX_CHALLENGE_TEXT / 2); // exactly the cap: two code points per repeat
    expect(parseChallengeInput({ ...input, text: half }).ok).toBe(true);
  });

  test("the prize must be a positive amount of chips", () => {
    for (const prize of [0, -5, 1.5, "10", null, Number.NaN]) {
      expect(parseChallengeInput({ ...input, prize })).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });

  test("the entry fee may be 0 but never negative or fractional", () => {
    expect(parseChallengeInput({ ...input, entryFee: 0 }).ok).toBe(true);
    for (const entryFee of [-1, 2.5, "5", null, Number.NaN]) {
      expect(parseChallengeInput({ ...input, entryFee })).toEqual({ ok: false, error: { kind: "invalid_fee" } });
    }
  });

  test("the window must close strictly after it opens, and both ends must be real dates", () => {
    expect(parseChallengeInput({ ...input, closesAt: "2026-03-10T09:00:00Z" })).toEqual({
      ok: false,
      error: { kind: "invalid_window" },
    });
    expect(parseChallengeInput({ ...input, opensAt: "not-a-date" })).toEqual({ ok: false, error: { kind: "invalid_window" } });
    expect(parseChallengeInput({ ...input, closesAt: undefined })).toEqual({ ok: false, error: { kind: "invalid_window" } });
  });
});

describe("parseAttemptInput", () => {
  const keystrokes = [
    { at: 0, inputType: "insertText", data: "ก" },
    { at: 120, inputType: "insertText", data: "้" },
  ];

  test("accepts a typed text with timings and a duration", () => {
    const parsed = parseAttemptInput({ text: "ก้", keystrokes, durationMs: 1_200 });
    expect(parsed).toEqual({ ok: true, value: { text: "ก้", keystrokes, durationMs: 1_200 } });
  });

  test("keystrokes are optional at the boundary (stored as [])", () => {
    const parsed = parseAttemptInput({ text: "ok", durationMs: 500 });
    expect(parsed.ok && parsed.value.keystrokes).toEqual([]);
  });

  test("an empty or non-string text is refused; whitespace alone is allowed and simply scores zero accuracy", () => {
    for (const text of ["", 42, null, undefined]) {
      expect(parseAttemptInput({ text, durationMs: 500 })).toEqual({ ok: false, error: { kind: "invalid_attempt" } });
    }
    const spaces = parseAttemptInput({ text: "   ", durationMs: 500 });
    expect(spaces.ok).toBe(true);
  });

  test("an over-long text is refused", () => {
    expect(parseAttemptInput({ text: "ก".repeat(MAX_CHALLENGE_TEXT + 1), durationMs: 500 }).ok).toBe(false);
  });

  test("the duration must be at least 1 ms and within one day", () => {
    for (const durationMs of [0, -1, 1.5, "500", Number.NaN, 86_400_000 + 1]) {
      expect(parseAttemptInput({ text: "ก้", keystrokes, durationMs })).toEqual({ ok: false, error: { kind: "invalid_attempt" } });
    }
    expect(parseAttemptInput({ text: "ก้", keystrokes, durationMs: 86_400_000 }).ok).toBe(true);
  });

  test("keystroke entries must carry a non-negative millisecond offset", () => {
    expect(parseAttemptInput({ text: "ก้", keystrokes: [{ at: -1 }], durationMs: 500 })).toEqual({
      ok: false,
      error: { kind: "invalid_attempt" },
    });
    expect(parseAttemptInput({ text: "ก้", keystrokes: ["x"], durationMs: 500 }).ok).toBe(false);
    expect(parseAttemptInput({ text: "ก้", keystrokes: [{ at: 1.5 }], durationMs: 500 }).ok).toBe(false);
    // Valid bare entry: only `at` is required, extra fields are dropped.
    const parsed = parseAttemptInput({ text: "ก้", keystrokes: [{ at: 10, inputType: "insertText", data: "ก", junk: 1 }], durationMs: 500 });
    expect(parsed.ok && parsed.value.keystrokes).toEqual([{ at: 10, inputType: "insertText", data: "ก" }]);
  });

  test("keystroke offsets may not run past the duration, and the list is capped", () => {
    expect(parseAttemptInput({ text: "ก้", keystrokes: [{ at: 501 }], durationMs: 500 }).ok).toBe(false);
    const many = Array.from({ length: 20_001 }, (_, i) => ({ at: i }));
    expect(parseAttemptInput({ text: "ก้", keystrokes: many, durationMs: 1_000_000 }).ok).toBe(false);
  });

  test("the duration must be at least 50 ms per typed code point (a physical floor)", () => {
    // 19 code points claim 100 ms ≈ 11 400 WPM: physically impossible, so a forged claim is refused.
    expect(parseAttemptInput({ text: "The quick brown fox", durationMs: 100 })).toEqual({ ok: false, error: { kind: "invalid_attempt" } });
    // Exactly the floor (19 × 50 ms) is accepted.
    expect(parseAttemptInput({ text: "The quick brown fox", durationMs: 950 }).ok).toBe(true);
    // An honest half-minute attempt is far above any floor: fine.
    const honest = parseAttemptInput({ text: "The quick brown fox", durationMs: 30_000 });
    expect(honest.ok).toBe(true);
    // The floor is judged by code points, not UTF-16 units: 👍 is one code point, one floor step.
    expect(parseAttemptInput({ text: "👍", durationMs: 49 }).ok).toBe(false);
    expect(parseAttemptInput({ text: "👍", durationMs: 50 }).ok).toBe(true);
  });
});
