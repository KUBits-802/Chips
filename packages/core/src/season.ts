import { MAX_AMOUNT, type InvalidAmount } from "./ledger.ts";
import { err, ok, type Result } from "./result.ts";
import { parseReason, type ReasonError } from "./signup.ts";

export const DEFAULT_STARTING_BALANCE = 1000;

export const SEASON_AUDIT_KINDS = ["season.started"] as const;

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
