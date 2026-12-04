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
  /** The write-rate counter per (client address, account). See `allowWrite`. */
  readonly writeAttempts: (ip: string, accountId: string) => string;
  /** Pub-sub channel that carries live events between app instances. */
  readonly liveChannel: string;
  /** Balance Leaderboard sorted set: member = player id, score = Balance. A read cache of Postgres. */
  readonly balanceBoard: string;
  /** Balance Leaderboard names: hash of player id -> username, rebuilt with the board. */
  readonly balanceBoardNames: string;
  /** The version stamp `<postgres version>:<row count>` the board was built from. */
  readonly balanceBoardVersion: string;
};

export const keysWithPrefix = (prefix: string): Keys => ({
  session: (id) => `${prefix}session:${id}`,
  accountSessions: (accountId) => `${prefix}account-sessions:${accountId}`,
  loginFailures: (subject) => `${prefix}ratelimit:login:${subject}`,
  signupAttempts: (ip) => `${prefix}ratelimit:signup:${ip}`,
  writeAttempts: (ip, accountId) => `${prefix}ratelimit:write:${ip}:${accountId}`,
  liveChannel: `${prefix}live`,
  balanceBoard: `${prefix}leaderboard:balance`,
  balanceBoardNames: `${prefix}leaderboard:balance:names`,
  balanceBoardVersion: `${prefix}leaderboard:balance:version`,
});
