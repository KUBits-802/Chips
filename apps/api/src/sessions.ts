import type { Keys, Valkey } from "./valkey.ts";

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

const newSessionId = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export const createSession = async (valkey: Valkey, keys: Keys, accountId: string): Promise<string> => {
  const id = newSessionId();
  await valkey.set(keys.session(id), accountId, "EX", SESSION_TTL_SECONDS);
  await valkey.sadd(keys.accountSessions(accountId), id);
  await valkey.expire(keys.accountSessions(accountId), SESSION_TTL_SECONDS);
  return id;
};

export const lookupSession = async (valkey: Valkey, keys: Keys, id: string): Promise<string | null> =>
  valkey.get(keys.session(id));

export const destroySession = async (valkey: Valkey, keys: Keys, id: string): Promise<void> => {
  const accountId = await valkey.get(keys.session(id));
  await valkey.del(keys.session(id));
  if (accountId) await valkey.srem(keys.accountSessions(accountId), id);
};

/** Kill every live session of an account (password reset). Idempotent. */
export const destroyAccountSessions = async (valkey: Valkey, keys: Keys, accountId: string): Promise<void> => {
  const setKey = keys.accountSessions(accountId);
  const ids = await valkey.smembers(setKey);
  for (const id of ids) await valkey.del(keys.session(id));
  await valkey.del(setKey);
};
