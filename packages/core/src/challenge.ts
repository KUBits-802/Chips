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
] as const;

/** A Challenge's stored lifecycle. `running` is a Live race state (#14); async challenges never use it. */
export type ChallengeStatus = "open" | "running" | "settled" | "cancelled";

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
 * space is a miss). Keystroke timings are validated but never re-ordered or cleaned.
 */
export const parseAttemptInput = (raw: { text: unknown; keystrokes?: unknown; durationMs: unknown }): Result<AttemptInput, AttemptInputError> => {
  if (typeof raw.text !== "string" || raw.text.length === 0) return err({ kind: "invalid_attempt" });
  if (Array.from(raw.text).length > MAX_CHALLENGE_TEXT) return err({ kind: "invalid_attempt" });
  if (typeof raw.durationMs !== "number" || !Number.isSafeInteger(raw.durationMs) || raw.durationMs < 1 || raw.durationMs > MAX_DURATION_MS) {
    return err({ kind: "invalid_attempt" });
  }
  const keystrokes = parseKeystrokes(raw.keystrokes, raw.durationMs);
  if (!keystrokes.ok) return keystrokes;
  return ok({ text: raw.text, keystrokes: keystrokes.value, durationMs: raw.durationMs });
};
