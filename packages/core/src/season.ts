import { MAX_AMOUNT, type InvalidAmount } from "./ledger.ts";
import { err, ok, type Result } from "./result.ts";
import { parseReason, type ReasonError } from "./signup.ts";

export const DEFAULT_STARTING_BALANCE = 1000;

export const SEASON_AUDIT_KINDS = ["season.started", "season.ended"] as const;

export type StandingInput = { readonly playerId: string; readonly username: string; readonly balance: number };
export type Standing = StandingInput & { readonly rank: number };

/** Final standings: highest Balance first, ties share a rank (1, 2, 2, 4) and are listed by username. */
export const rankStandings = (players: readonly StandingInput[]): Standing[] => {
  const sorted = [...players].sort((a, b) => b.balance - a.balance || a.username.localeCompare(b.username));
  let rank = 0;
  return sorted.map((p, i) => {
    if (i === 0 || p.balance !== sorted[i - 1]!.balance) rank = i + 1;
    return { ...p, rank };
  });
};

export type SeasonEndError = { readonly kind: "no_active_season" } | ReasonError;

/** Ending needs an active Season and a Reason. */
export const planSeasonEnd = (input: { hasActiveSeason: boolean; reason: string }): Result<{ reason: string }, SeasonEndError> => {
  if (!input.hasActiveSeason) return err({ kind: "no_active_season" });
  const reason = parseReason(input.reason);
  if (!reason.ok) return reason;
  return ok({ reason: reason.value });
};

export type SeasonStartInput = {
  readonly hasActiveSeason: boolean;
  readonly reason: string;
  /** Omitted: `DEFAULT_STARTING_BALANCE`. */
  readonly startingBalance?: number;
  /** Every active Player (not pending, rejected or frozen). */
  readonly playerIds: readonly string[];
};

export type SeasonStartPlan = {
  readonly startingBalance: number;
  readonly reason: string;
  /** One `season_start` Transaction is minted to each. */
  readonly playerIds: readonly string[];
};

export type SeasonStartError = { readonly kind: "season_already_active" } | ReasonError | InvalidAmount;

/** Only one Season may be active. Starting one needs a Reason and a positive Starting balance. */
export const planSeasonStart = (input: SeasonStartInput): Result<SeasonStartPlan, SeasonStartError> => {
  if (input.hasActiveSeason) return err({ kind: "season_already_active" });
  const reason = parseReason(input.reason);
  if (!reason.ok) return reason;
  const startingBalance = input.startingBalance ?? DEFAULT_STARTING_BALANCE;
  if (!Number.isSafeInteger(startingBalance) || startingBalance < 1 || startingBalance > MAX_AMOUNT) {
    return err({ kind: "invalid_amount" });
  }
  return ok({ startingBalance, reason: reason.value, playerIds: input.playerIds });
};
