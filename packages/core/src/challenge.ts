import { MAX_AMOUNT, parseAmount, type InvalidAmount } from "./ledger.ts";
import { err, ok, type Result } from "./result.ts";

/**
 * Challenges. Pure: the clock is a parameter, never read here.
 *
 * An Admin creates a Challenge with the text to type, an admin-funded Prize, an optional
 * Entry fee and an open window. A Player joins (the fee goes to Escrow) and makes exactly
 * one Attempt inside the window. Scoring is WPM × accuracy, judged by Unicode code point
 * (Thai combining marks are their own code points), and an earlier finish wins a tie.
 * Settlement happens when the window closes; the Live race (#14) reuses these rules.
 *
 * "Expired"-style facts are derived from the window: a Challenge whose window has closed
 * still reads `open` in storage until the settlement sweep runs, exactly like a Payment
 * request pending past its TTL.
 */

export const CHALLENGE_AUDIT_KINDS = [
  "challenge.created",
  "challenge.joined",
  "challenge.attempted",
  "challenge.settled",
  "challenge.cancelled",
  "race.started",
] as const;

/** A Challenge's stored lifecycle. `running` is a Live race state (#14); async challenges never use it. */
export type ChallengeStatus = "open" | "running" | "settled" | "cancelled";

/** A Challenge's format: an open window with one Attempt each, or a Live race typed all at once. */
export type ChallengeMode = "async" | "race";

/** What the guards need about a Challenge: its stored status plus its window. */
export type ChallengeState = {
  readonly status: ChallengeStatus;
  readonly opensAt: Date;
  readonly closesAt: Date;
};

/** The phase a person sees now, derived from the window and the clock. */
export type ChallengePhase = "before" | "open" | "closed";

export const challengePhase = (challenge: ChallengeState, now: Date): ChallengePhase => {
  if (now.getTime() < challenge.opensAt.getTime()) return "before";
  if (now.getTime() >= challenge.closesAt.getTime()) return "closed";
  return "open";
};

export type ChallengeGateError =
  | { readonly kind: "outside_window" }
  | { readonly kind: "challenge_closed" }
  | { readonly kind: "challenge_cancelled" };

/** A stored status other than `open` already decided the Challenge. */
const statusGate = (status: ChallengeStatus): ChallengeGateError | null =>
  status === "cancelled" ? { kind: "challenge_cancelled" } : status === "open" ? null : { kind: "challenge_closed" };

/** Joining and attempts both need a stored status of `open` and the clock inside the window. */
const gate = (challenge: ChallengeState, now: Date): Result<void, ChallengeGateError> => {
  const byStatus = statusGate(challenge.status);
  if (byStatus) return err(byStatus);
  if (challengePhase(challenge, now) !== "open") {
    return now.getTime() < challenge.opensAt.getTime() ? err({ kind: "outside_window" }) : err({ kind: "challenge_closed" });
  }
  return ok(undefined);
};

export const decideJoin = (challenge: ChallengeState, now: Date): Result<void, ChallengeGateError> => gate(challenge, now);

export const decideAttempt = (challenge: ChallengeState, now: Date): Result<void, ChallengeGateError> => gate(challenge, now);

/*
 * Scoring. Everything is counted in Unicode code points (`Array.from` splits them), so Thai
 * combining marks, surrogate pairs and ZWJ sequences each count as one code point.
 */

/** Typed code points per minute: the classic "characters / 5" WPM over `durationMs`. */
export const wpmFromDuration = (typed: number, durationMs: number): number => (typed * 12_000) / durationMs;

export type Scored = {
  /** Code points in the attempt. */
  readonly typed: number;
  /** Code points that match the target at the same index. */
  readonly matched: number;
  /** matched / typed (0 when nothing was typed). */
  readonly accuracy: number;
  /** WPM = (typed / 5) per minute. */
  readonly wpm: number;
  /** WPM × accuracy — the Challenge score. */
  readonly score: number;
};

/**
 * Score one attempt against the challenge text. `durationMs` must be ≥ 1 (the input parser
 * guarantees it). Accuracy is judged position by position: code points past the target's
 * length are typed but never match.
 */
export const scoreAttempt = (input: { target: string; attemptText: string; durationMs: number }): Scored => {
  const target = Array.from(input.target);
  const attempt = Array.from(input.attemptText);
  let matched = 0;
  for (let i = 0; i < attempt.length; i += 1) {
    if (attempt[i] === target[i]) matched += 1;
  }
  const typed = attempt.length;
  const accuracy = typed === 0 ? 0 : matched / typed;
  const wpm = wpmFromDuration(typed, input.durationMs);
  return { typed, matched, accuracy, wpm, score: wpm * accuracy };
};

/** One Attempt as the winner selection sees it: its id, score and server-judged finish time. */
export type AttemptResult = { readonly attemptId: string; readonly score: number; readonly submittedAt: Date };

/**
 * The Challenge winner: the highest score; a tie goes to the earlier finish (the server's
 * `submittedAt`, the only clock both players trust); a remaining tie to the smaller attempt
 * id so the pick is deterministic. No attempts, no winner.
 */
export const pickWinner = (attempts: readonly AttemptResult[]): AttemptResult | null => {
  let best: AttemptResult | null = null;
  for (const a of attempts) {
    if (
      best === null ||
      a.score > best.score ||
      (a.score === best.score && a.submittedAt.getTime() < best.submittedAt.getTime()) ||
      (a.score === best.score && a.submittedAt.getTime() === best.submittedAt.getTime() && a.attemptId < best.attemptId)
    ) {
      best = a;
    }
  }
  return best;
};

/** The challenge text is bounded by code points; a pasted 5000-code-point paragraph is plenty. */
export const MAX_CHALLENGE_TEXT = 5_000;
/** One entry per keystroke event; 20 000 covers twenty minutes of continuous typing. */
export const MAX_KEYSTROKES = 20_000;
/** One day of typing is the longest duration accepted. */
export const MAX_DURATION_MS = 24 * 60 * 60 * 1000;
/**
 * A physical floor: no human types a code point in under 50 ms sustained (≈240 WPM ceiling).
 * An async attempt claiming less per code point is forged — the duration is client-claimed,
 * so this is the one check that keeps a falsified clock from beating everyone.
 */
export const MIN_MS_PER_CODE_POINT = 50;

export type ChallengeInput = {
  readonly text: string;
  readonly prize: number;
  readonly entryFee: number;
  readonly opensAt: Date;
  readonly closesAt: Date;
};

export type ChallengeInputError =
  | { readonly kind: "text_required" }
  | { readonly kind: "text_too_long" }
  | { readonly kind: "invalid_fee" }
  | { readonly kind: "invalid_window" }
  | InvalidAmount;

const toDate = (raw: unknown): Date | null => {
  const d = raw instanceof Date ? raw : typeof raw === "string" ? new Date(raw) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/**
 * Parse an Admin's new-challenge body. The text is trimmed and bounded by code points, the
 * Prize must be a positive amount, the Entry fee may be 0, and the window must close strictly
 * after it opens.
 */
export const parseChallengeInput = (raw: {
  text: unknown;
  prize: unknown;
  entryFee: unknown;
  opensAt: unknown;
  closesAt: unknown;
}): Result<ChallengeInput, ChallengeInputError> => {
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (text.length === 0) return err({ kind: "text_required" });
  if (Array.from(text).length > MAX_CHALLENGE_TEXT) return err({ kind: "text_too_long" });

  const prize = parseAmount(raw.prize);
  if (!prize.ok) return prize;

  if (typeof raw.entryFee !== "number" || !Number.isSafeInteger(raw.entryFee) || raw.entryFee < 0 || raw.entryFee > MAX_AMOUNT) {
    return err({ kind: "invalid_fee" });
  }

  const opensAt = toDate(raw.opensAt);
  const closesAt = toDate(raw.closesAt);
  if (!opensAt || !closesAt || closesAt.getTime() <= opensAt.getTime()) return err({ kind: "invalid_window" });

  return ok({ text, prize: prize.value, entryFee: raw.entryFee, opensAt, closesAt });
};

/** One recorded keystroke: `at` is the millisecond offset from the attempt's first keystroke. */
export type Keystroke = { readonly at: number; readonly inputType?: string; readonly data?: string };

export type AttemptInput = {
  readonly text: string;
  readonly keystrokes: readonly Keystroke[];
  readonly durationMs: number;
};

/** Everything that can be wrong with an attempt payload. One kind: the client meant to cheat or to crash. */
export type AttemptInputError = { readonly kind: "invalid_attempt" };

const parseKeystrokes = (raw: unknown, durationMs: number): Result<Keystroke[], AttemptInputError> => {
  if (raw === undefined) return ok([]);
  if (!Array.isArray(raw) || raw.length > MAX_KEYSTROKES) return err({ kind: "invalid_attempt" });
  const keystrokes: Keystroke[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return err({ kind: "invalid_attempt" });
    const { at, inputType, data } = entry as Record<string, unknown>;
    if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || at > durationMs) return err({ kind: "invalid_attempt" });
    keystrokes.push({
      at,
      ...(typeof inputType === "string" && inputType.length <= 40 && inputType.length > 0 ? { inputType } : {}),
      ...(typeof data === "string" && data.length <= 40 ? { data } : {}),
    });
  }
  return ok(keystrokes);
};

/**
 * Parse a Player's attempt body. The text is taken exactly as typed (no trimming: a trailing
 * space is a miss). Keystroke timings are validated but never re-ordered or cleaned. The
 * duration is client-claimed, so it must clear a physical floor of 50 ms per typed code
 * point — fast enough never to touch an honest attempt, slow enough to refuse a forgery.
 */
export const parseAttemptInput = (raw: { text: unknown; keystrokes?: unknown; durationMs: unknown }): Result<AttemptInput, AttemptInputError> => {
  if (typeof raw.text !== "string" || raw.text.length === 0) return err({ kind: "invalid_attempt" });
  if (Array.from(raw.text).length > MAX_CHALLENGE_TEXT) return err({ kind: "invalid_attempt" });
  if (typeof raw.durationMs !== "number" || !Number.isSafeInteger(raw.durationMs) || raw.durationMs < 1 || raw.durationMs > MAX_DURATION_MS) {
    return err({ kind: "invalid_attempt" });
  }
  const floorMs = Array.from(raw.text).length * MIN_MS_PER_CODE_POINT;
  if (raw.durationMs < floorMs) return err({ kind: "invalid_attempt" });
  const keystrokes = parseKeystrokes(raw.keystrokes, raw.durationMs);
  if (!keystrokes.ok) return keystrokes;
  return ok({ text: raw.text, keystrokes: keystrokes.value, durationMs: raw.durationMs });
};

/*
 * Live race (#14). A race is a Challenge with the same money rules: the Entry fees sit in Escrow
 * and the winner takes the Prize from Mint plus the whole Pot. What changes is the clock: the
 * Admin starts the race, every entrant gets the same server-set countdown, the text reveals at
 * the start moment, and the first fully accurate finish wins immediately. If nobody finishes
 * accurately before the time limit, every fee is refunded and no prize is paid.
 */

/** After the Admin starts a race, everyone sees this same server-set countdown before the reveal. */
export const RACE_COUNTDOWN_MS = 5_000;
/** A race's typing window bounds: long enough to read the text, short enough to stay live. */
export const MIN_RACE_TIME_LIMIT_MS = 5_000;
export const MAX_RACE_TIME_LIMIT_MS = 10 * 60_000;

/** What the race guards need: the Challenge's mode and stored status plus the race clock. */
export type RaceState = {
  readonly mode: ChallengeMode;
  readonly status: ChallengeStatus;
  readonly startsAt: Date | null;
  readonly timeLimitMs: number | null;
};

/** The phase a Live race is in now, derived from the server clock. Null outside a race lifecycle. */
export type RacePhase = "lobby" | "countdown" | "live" | "over";

/**
 * The moment a live race's typing window ends, or null when it has not started (or is not a race).
 * The time limit runs from the start moment, not from anyone's first keystroke: everyone races
 * the same window.
 */
export const raceEndsAt = (race: RaceState): Date | null =>
  race.mode === "race" && race.startsAt && race.timeLimitMs !== null
    ? new Date(race.startsAt.getTime() + race.timeLimitMs)
    : null;

export const racePhase = (race: RaceState, now: Date): RacePhase | null => {
  if (race.mode !== "race") return null;
  if (race.status === "open") return "lobby";
  if (race.status !== "running") return null; // settled / cancelled: the stored status decides
  const startsAt = race.startsAt;
  const endsAt = raceEndsAt(race);
  if (!startsAt || !endsAt) return null;
  if (now.getTime() < startsAt.getTime()) return "countdown";
  if (now.getTime() >= endsAt.getTime()) return "over";
  return "live";
};

export type RaceStartError =
  | { readonly kind: "not_a_race" }
  | { readonly kind: "race_already_started" }
  | { readonly kind: "challenge_closed" }
  | { readonly kind: "challenge_cancelled" }
  | { readonly kind: "no_entrants" };

/**
 * The Admin may start a race only from the lobby: it must be a race, still `open`, with at least
 * one entrant (nobody to race otherwise). Once running, only settlement moves the status.
 */
export const decideRaceStart = (race: RaceState, entrantCount: number): Result<void, RaceStartError> => {
  if (race.mode !== "race") return err({ kind: "not_a_race" });
  if (race.status === "cancelled") return err({ kind: "challenge_cancelled" });
  if (race.status === "settled") return err({ kind: "challenge_closed" });
  if (race.status !== "open") return err({ kind: "race_already_started" });
  if (entrantCount < 1) return err({ kind: "no_entrants" });
  return ok(undefined);
};

export type RaceGateError =
  | { readonly kind: "not_a_race" }
  | { readonly kind: "race_not_started" }
  | { readonly kind: "race_over" }
  | { readonly kind: "challenge_closed" }
  | { readonly kind: "challenge_cancelled" };

/**
 * Attempts and progress pings in a live race both need: the race started (past the countdown —
 * nobody sees the text, let alone types it, before the start moment), the clock inside the
 * typing window, and the race not yet settled or cancelled.
 */
export const decideRaceAttempt = (race: RaceState, now: Date): Result<void, RaceGateError> => {
  if (race.mode !== "race") return err({ kind: "not_a_race" });
  if (race.status === "cancelled") return err({ kind: "challenge_cancelled" });
  if (race.status === "settled") return err({ kind: "challenge_closed" });
  if (race.status !== "running" || !race.startsAt) return err({ kind: "race_not_started" });
  const phase = racePhase(race, now);
  if (phase === "countdown") return err({ kind: "race_not_started" });
  if (phase === "over") return err({ kind: "race_over" });
  return ok(undefined);
};

export type RaceInputError =
  | { readonly kind: "invalid_mode" }
  | { readonly kind: "invalid_time_limit" };

/**
 * Parse the race fields of an Admin's create body. No mode given is an async challenge; a race
 * must carry a whole time limit within the bounds, and an async challenge must not.
 */
export const parseRaceInput = (raw: { mode: unknown; timeLimitMs: unknown }): Result<{ mode: ChallengeMode; timeLimitMs: number | null }, RaceInputError> => {
  if (raw.mode !== undefined && raw.mode !== "race" && raw.mode !== "async") return err({ kind: "invalid_mode" });
  const race = raw.mode === "race";
  if (!race) {
    // An async challenge carries no time limit.
    if (raw.timeLimitMs !== undefined && raw.timeLimitMs !== null) return err({ kind: "invalid_time_limit" });
    return ok({ mode: "async", timeLimitMs: null });
  }
  if (typeof raw.timeLimitMs !== "number" || !Number.isSafeInteger(raw.timeLimitMs) || raw.timeLimitMs < MIN_RACE_TIME_LIMIT_MS || raw.timeLimitMs > MAX_RACE_TIME_LIMIT_MS) {
    return err({ kind: "invalid_time_limit" });
  }
  return ok({ mode: "race", timeLimitMs: raw.timeLimitMs });
};

/** A fully accurate finish covers the whole text: accuracy 1 alone would let a one-letter early stop win. */
export const isRaceFinish = (scored: Scored, targetLength: number): boolean => scored.accuracy === 1 && scored.typed >= targetLength;

/** One Attempt as race winner selection sees it: id, server-judged accuracy and finish time. */
export type RaceAttemptResult = { readonly attemptId: string; readonly accuracy: number; readonly typed: number; readonly submittedAt: Date };

/**
 * The Live race winner: the earliest server-judged finish among fully accurate attempts that
 * cover the whole text; a tie on time goes to the smaller attempt id so the pick is
 * deterministic. No accurate finish, no winner.
 */
export const pickRaceWinner = (attempts: readonly RaceAttemptResult[], targetLength: number): RaceAttemptResult | null => {
  let best: RaceAttemptResult | null = null;
  for (const a of attempts) {
    if (!isRaceFinish({ typed: a.typed, matched: 0, accuracy: a.accuracy, wpm: 0, score: 0 }, targetLength)) continue;
    if (best === null || a.submittedAt.getTime() < best.submittedAt.getTime() || (a.submittedAt.getTime() === best.submittedAt.getTime() && a.attemptId < best.attemptId)) {
      best = a;
    }
  }
  return best;
};
