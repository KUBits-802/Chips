import type { AccountStatus } from "./signup.ts";
import { err, ok, type Result } from "./result.ts";

export type FreezeDecision = "freeze" | "unfreeze";
export type FreezeError = { readonly kind: "not_active" } | { readonly kind: "not_frozen" };

/** Freezing needs an active Player; unfreezing needs a frozen one. */
export const decideFreeze = (status: AccountStatus, decision: FreezeDecision): Result<"active" | "frozen", FreezeError> => {
  if (decision === "freeze") return status === "active" ? ok("frozen") : err({ kind: "not_active" });
  return status === "frozen" ? ok("active") : err({ kind: "not_frozen" });
};

export type ChipActionBlock = { readonly kind: "account_frozen" } | { readonly kind: "not_approved" } | { readonly kind: "forbidden" };

/**
 * May this account move Chips? Only active Players. Admins hold no Balance (`forbidden`),
 * frozen Players are blocked (`account_frozen`), everyone else is not approved.
 */
export const checkChipAction = (account: { role: "player" | "admin"; status: AccountStatus }): Result<void, ChipActionBlock> => {
  if (account.role === "admin") return err({ kind: "forbidden" });
  if (account.status === "active") return ok(undefined);
  return err({ kind: account.status === "frozen" ? "account_frozen" : "not_approved" });
};
