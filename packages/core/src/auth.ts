import { err, ok, type Result } from "./result.ts";

export const normalizeUsername = (raw: string): string => raw.trim().toLowerCase();

export type LoginInput = { readonly username: string; readonly password: string };
export type LoginInputError = { readonly kind: "empty_username" } | { readonly kind: "empty_password" };

export const parseLoginInput = (raw: { username: string; password: string }): Result<LoginInput, LoginInputError> => {
  const username = normalizeUsername(raw.username);
  if (username === "") return err({ kind: "empty_username" });
  if (raw.password === "") return err({ kind: "empty_password" });
  return ok({ username, password: raw.password });
};

export type ThrottlePolicy = { readonly maxFailures: number };
export type ThrottleError = { readonly kind: "too_many_attempts" };

/** Decide whether another login attempt may proceed, given failures so far in the window. */
export const checkLoginThrottle = (failures: number, policy: ThrottlePolicy): Result<void, ThrottleError> =>
  failures >= policy.maxFailures ? err({ kind: "too_many_attempts" }) : ok(undefined);
