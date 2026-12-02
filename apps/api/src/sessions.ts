import type { Keys, Valkey } from "./valkey.ts";

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

const newSessionId = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export const createSession = async (valkey: Valkey, keys: Keys, accountId: string): Promise<string> => {
  const id = newSessionId();
  await valkey.set(keys.session(id), accountId, "EX", SESSION_TTL_SECONDS);
  return id;
};

export const lookupSession = async (valkey: Valkey, keys: Keys, id: string): Promise<string | null> =>
  valkey.get(keys.session(id));

export const destroySession = async (valkey: Valkey, keys: Keys, id: string): Promise<void> => {
  await valkey.del(keys.session(id));
};
