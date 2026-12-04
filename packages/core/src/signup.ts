import { normalizeUsername } from "./auth.ts";
import { err, ok, type Result } from "./result.ts";

export type AccountStatus = "pending" | "active" | "rejected" | "frozen";

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 24;
export const PASSWORD_MIN = 8;

export type SignupInput = { readonly username: string; readonly password: string };
export type SignupInputError =
  | { readonly kind: "username_too_short" }
  | { readonly kind: "username_too_long" }
  | { readonly kind: "username_invalid" }
  | { readonly kind: "password_too_short" };

/** Usernames double as the loan-signing word, so keep them short, typeable and unambiguous. */
export const parseSignupInput = (raw: {
  username: string;
  password: string;
}): Result<SignupInput, SignupInputError> => {
  const username = normalizeUsername(raw.username);
  if (username.length < USERNAME_MIN) return err({ kind: "username_too_short" });
  if (username.length > USERNAME_MAX) return err({ kind: "username_too_long" });
  if (!/^[a-z0-9_.-]+$/.test(username)) return err({ kind: "username_invalid" });
  if (raw.password.length < PASSWORD_MIN) return err({ kind: "password_too_short" });
  return ok({ username, password: raw.password });
};

export type PasswordError = { readonly kind: "password_too_short" };

export const parsePassword = (raw: string): Result<string, PasswordError> =>
  raw.length < PASSWORD_MIN ? err({ kind: "password_too_short" }) : ok(raw);

export type ReasonError = { readonly kind: "reason_required" };

/** Every Admin action needs a non-empty Reason. */
export const parseReason = (raw: string): Result<string, ReasonError> => {
  const reason = raw.trim();
  return reason === "" ? err({ kind: "reason_required" }) : ok(reason);
};

export type SignupDecision = "approve" | "reject";
export type SignupDecisionError = { readonly kind: "not_pending" };

/** Approval turns a pending signup into an active Player; rejection is final. */
export const decideSignup = (
  status: AccountStatus,
  decision: SignupDecision,
): Result<"active" | "rejected", SignupDecisionError> =>
  status !== "pending" ? err({ kind: "not_pending" }) : ok(decision === "approve" ? "active" : "rejected");
