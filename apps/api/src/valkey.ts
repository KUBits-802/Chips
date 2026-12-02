import { RedisClient } from "bun";

export type Valkey = RedisClient;

export const connectValkey = (url: string): Valkey => new RedisClient(url);

/**
 * Key namespace. Production uses "" ; tests use a unique prefix per run so
 * parallel runs on the shared Valkey never collide. Build every key through it.
 */
export type Keys = {
  readonly session: (id: string) => string;
  /** Set of an account's live session ids, so they can all be revoked. */
  readonly accountSessions: (accountId: string) => string;
  readonly loginFailures: (subject: string) => string;
  readonly signupAttempts: (ip: string) => string;
  /** Pub-sub channel that carries live events between app instances. */
  readonly liveChannel: string;
};

export const keysWithPrefix = (prefix: string): Keys => ({
  session: (id) => `${prefix}session:${id}`,
  accountSessions: (accountId) => `${prefix}account-sessions:${accountId}`,
  loginFailures: (subject) => `${prefix}ratelimit:login:${subject}`,
  signupAttempts: (ip) => `${prefix}ratelimit:signup:${ip}`,
  liveChannel: `${prefix}live`,
});
