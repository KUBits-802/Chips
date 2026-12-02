import { checkLoginThrottle, type ThrottleError, type Result, type ThrottlePolicy } from "@chips/core";
import type { Keys, Valkey } from "./valkey.ts";

export const LOGIN_POLICY: ThrottlePolicy = { maxFailures: 5 };
export const LOGIN_WINDOW_SECONDS = 15 * 60;

/** Failures are counted per username and per client address; either hitting the limit throttles. */
const subjects = (ip: string, username: string) => [`ip:${ip}`, `user:${username}`];

export const checkLogin = async (
  valkey: Valkey,
  keys: Keys,
  ip: string,
  username: string,
): Promise<Result<void, ThrottleError>> => {
  for (const subject of subjects(ip, username)) {
    const count = Number((await valkey.get(keys.loginFailures(subject))) ?? 0);
    const verdict = checkLoginThrottle(count, LOGIN_POLICY);
    if (!verdict.ok) return verdict;
  }
  return { ok: true, value: undefined };
};

export const recordLoginFailure = async (valkey: Valkey, keys: Keys, ip: string, username: string): Promise<void> => {
  for (const subject of subjects(ip, username)) {
    const key = keys.loginFailures(subject);
    if ((await valkey.incr(key)) === 1) await valkey.expire(key, LOGIN_WINDOW_SECONDS);
  }
};

export const SIGNUP_MAX_PER_WINDOW = 5;
export const SIGNUP_WINDOW_SECONDS = 60 * 60;

/** Every signup attempt from an address counts, successful or not. Returns false once over the limit. */
export const allowSignup = async (valkey: Valkey, keys: Keys, ip: string): Promise<boolean> => {
  const key = keys.signupAttempts(ip);
  const count = await valkey.incr(key);
  if (count === 1) await valkey.expire(key, SIGNUP_WINDOW_SECONDS);
  return count <= SIGNUP_MAX_PER_WINDOW;
};

export const clearLoginFailures = async (valkey: Valkey, keys: Keys, username: string): Promise<void> => {
  await valkey.del(keys.loginFailures(`user:${username}`));
};

export const WRITE_LIMIT_PER_WINDOW = 120;
export const WRITE_WINDOW_SECONDS = 60;

/**
 * One slot in the write budget per (client address, account): a fixed generous window sized
 * well above any honest session — the race progress pings alone can fire several a second —
 * so only a flood meets it. Returns false once over the limit (the route answers 429
 * `too_many_attempts`).
 */
export const allowWrite = async (valkey: Valkey, keys: Keys, ip: string, accountId: string): Promise<boolean> => {
  const key = keys.writeAttempts(ip, accountId);
  const count = await valkey.incr(key);
  if (count === 1) await valkey.expire(key, WRITE_WINDOW_SECONDS);
  return count <= WRITE_LIMIT_PER_WINDOW;
};

/** The client address behind the (reverse) proxy, or "unknown". */
export const clientIp = (request: Request): string =>
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
