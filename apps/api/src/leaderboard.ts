import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { groupTagBoards, overallNets, rankBoard, type TagNetRow } from "@chips/core";
import type { Deps } from "./app.ts";
import type { Db } from "./db/client.ts";
import { accounts, challenges, dailyStreaks, ledgerBalances, type AccountRow } from "./db/schema.ts";
import { currentSeason, toSeasonView, type SeasonView } from "./seasons.ts";
import type { Keys, Valkey } from "./valkey.ts";

/*
 * The Leaderboard. Four boards, every one filtered to Player accounts (role `player`,
 * status active or frozen — the same population as the Final standings), so Admins and
 * the System accounts (`mint` / `burn` / `escrow`) never appear:
 *
 *   - Balance: a Valkey sorted set derived from Postgres, read through
 *     `readBalanceBoard` / rebuilt by `rebuildBalanceBoard`.
 *   - Game winnings: net `game` Entries received − sent this Season, overall and per
 *     Game tag grouped by the case-insensitive key.
 *   - Challenge wins: Challenges of this Season whose winner is the Player.
 *   - Streak: `daily_streaks.longest` (the Streak carries over between Seasons).
 *
 * The last three are plain Postgres queries; only the Balance board is cached.
 */

type Session = { account: AccountRow; sessionId: string } | null;
type CurrentSession = (cookie: Record<string, { value?: unknown }>) => Promise<Session>;

/** One ranked row of any board. `score` is the board's sort key (Balance, net, wins or longest Streak). */
export type BoardRowView = {
  readonly rank: number;
  readonly playerId: string;
  readonly username: string;
  readonly score: number;
};

export type TagBoardView = {
  /** The normalized (lower-cased) Game tag key. */
  readonly key: string;
  /** The label typed most recently for the key. */
  readonly label: string;
  readonly players: readonly BoardRowView[];
};

export type GameBoardView = {
  /** The Season the winnings are summed over (null between Seasons: nothing can count yet). */
  readonly season: SeasonView | null;
  readonly overall: readonly BoardRowView[];
  readonly tags: readonly TagBoardView[];
};

const DEFAULT_BOARD_LIMIT = 100;
const boardLimit = (raw: number | undefined): number => Math.min(raw ?? DEFAULT_BOARD_LIMIT, DEFAULT_BOARD_LIMIT);

const toRowViews = (entries: readonly { id: string; name: string; score: number; rank: number }[], limit: number): BoardRowView[] =>
  entries.slice(0, limit).map((e) => ({ rank: e.rank, playerId: e.id, username: e.name, score: e.score }));

/*
 * The Balance board.
 *
 * Valkey holds a sorted set (member = player id, score = Balance) plus a names hash. It is
 * a read cache, never a source: `rebuildBalanceBoard` is the only writer, and a cached board
 * is served only when a version stamp proves it was built from the current Postgres state.
 *
 * The stamp is `<version>:<row count>` where version is the greatest id across
 * `ledger_entries` and `audit_events`. Every Balance change adds Entries, and every action
 * that changes who is on the board (approval, rejection, freeze, unfreeze) records an Audit
 * event, so any change bumps the version and the next read rebuilds. A Valkey flush clears
 * the stamp, which is itself a miss — the board always comes back, rebuilt from Postgres.
 */

type BalanceRow = { readonly playerId: string; readonly username: string; readonly balance: number };

/** Every Player that holds (or could hold) a Balance, with their cached Balance — the same population the Final standings snapshot. */
const playerBalances = async (db: Db): Promise<BalanceRow[]> => {
  const rows = await db
    .select({
      playerId: accounts.id,
      username: accounts.username,
      balance: sql<number>`coalesce(${ledgerBalances.balance}, 0)::float8`,
    })
    .from(accounts)
    .leftJoin(ledgerBalances, eq(ledgerBalances.account, sql`${accounts.id}::text`))
    .where(and(eq(accounts.role, "player"), inArray(accounts.status, ["active", "frozen"])))
    .orderBy(asc(accounts.id));
  return rows.map((r) => ({ playerId: r.playerId, username: r.username, balance: Number(r.balance) }));
};

/** Greatest id across ledger entries and audit events: bump on every Balance or board-population change. */
const boardVersion = async (db: Db): Promise<number> => {
  const rows = (await db.execute(sql`
    select greatest(
      (select coalesce(max(id), 0) from ledger_entries),
      (select coalesce(max(id), 0) from audit_events)
    ) as v
  `)) as unknown as { v: string | number }[];
  return Number(rows[0]?.v ?? 0);
};

const stampFor = (version: number, count: number): string => `${version}:${count}`;

/**
 * Rebuild the Balance board from Postgres: write the sorted set and the names hash, then
 * stamp them with the version they were built from. Deleting the old keys first keeps a
 * departed member from haunting the board; stamping last means a reader that trusts the
 * stamp never sees a half-written board.
 */
export const rebuildBalanceBoard = async (
  db: Db,
  valkey: Valkey,
  keys: Keys,
): Promise<{ version: number; rows: BalanceRow[] }> => {
  const [version, rows] = await Promise.all([boardVersion(db), playerBalances(db)]);
  await valkey.del(keys.balanceBoard);
  await valkey.del(keys.balanceBoardNames);
  if (rows.length > 0) {
    await valkey.send("ZADD", [keys.balanceBoard, ...rows.flatMap((r) => [String(r.balance), r.playerId])]);
    await valkey.send("HSET", [keys.balanceBoardNames, ...rows.flatMap((r) => [r.playerId, r.username])]);
  }
  await valkey.set(keys.balanceBoardVersion, stampFor(version, rows.length));
  return { version, rows: [...rows] };
};

const rowsFromCache = async (valkey: Valkey, keys: Keys): Promise<BalanceRow[] | null> => {
  const present = (await valkey.send("EXISTS", [keys.balanceBoard, keys.balanceBoardNames])) as number;
  if (present !== 2) return null;
  const flat = (await valkey.send("ZREVRANGE", [keys.balanceBoard, "0", "-1", "WITHSCORES"])) as unknown[];
  const names = (await valkey.send("HGETALL", [keys.balanceBoardNames])) as Record<string, string>;
  const rows: BalanceRow[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const playerId = String(flat[i]);
    rows.push({ playerId, username: names?.[playerId] ?? playerId, balance: Number(flat[i + 1]) });
  }
  return rows;
};

/**
 * Read the Balance board: the cached sorted set when the version stamp matches Postgres,
 * otherwise a rebuild first (also the path a Valkey flush takes). The stamp carries the row
 * count, so a board missing keys — or a legitimately empty one — is told apart. Rows are
 * ranked by core `rankBoard`, so equal Balances share a rank, and cut to `limit` afterwards.
 */
export const readBalanceBoard = async (db: Db, valkey: Valkey, keys: Keys, limit: number): Promise<BoardRowView[]> => {
  const version = await boardVersion(db);
  const stamp = await valkey.get(keys.balanceBoardVersion);
  let rows: BalanceRow[] | null = null;
  if (stamp?.startsWith(`${version}:`)) rows = await rowsFromCache(valkey, keys);
  if (rows === null) {
    // No cached board: rebuild, unless the stamp says the empty board is the current truth.
    rows = stamp === stampFor(version, 0) ? [] : (await rebuildBalanceBoard(db, valkey, keys)).rows;
  } else if (stamp !== stampFor(version, rows.length)) {
    rows = (await rebuildBalanceBoard(db, valkey, keys)).rows;
  }
  return toRowViews(rankBoard(rows.map((r) => ({ id: r.playerId, name: r.username, score: r.balance }))), limit);
};

/*
 * The other three boards: Postgres queries ranked by the same core rule.
 */

type GameTagSqlRow = {
  readonly player_id: string;
  readonly username: string;
  readonly key: string;
  readonly label: string;
  readonly last_entry: string | number;
  readonly net: string | number;
};

/** One row per (Player, Game tag key): net winnings and the recency the group label follows. */
const gameTagRows = async (db: Db, seasonId: string): Promise<TagNetRow[]> => {
  const rows = (await db.execute(sql`
    select e.account as player_id, a.username,
      t.game_tag_key as key,
      (array_agg(t.game_tag order by e.id desc))[1] as label,
      max(e.id) as last_entry,
      sum(e.amount) as net
    from ledger_entries e
    join ledger_transactions t on t.id = e.transaction_id
    join accounts a on a.id::text = e.account
    where t.kind = 'game' and t.season_id = ${seasonId}
      and a.role = 'player' and a.status in ('active', 'frozen')
    group by e.account, a.username, t.game_tag_key
  `)) as unknown as GameTagSqlRow[];
  return rows.map((r) => ({
    playerId: r.player_id,
    username: r.username,
    key: r.key,
    label: r.label,
    lastEntryId: Number(r.last_entry),
    net: Number(r.net),
  }));
};

/** Net `game` winnings this Season: overall per Player and one board per Game tag. */
export const gameBoards = async (db: Db, seasonId: string, limit: number): Promise<Omit<GameBoardView, "season">> => {
  const rows = await gameTagRows(db, seasonId);
  return {
    overall: toRowViews(overallNets(rows), limit),
    tags: groupTagBoards(rows).map((board) => ({
      key: board.key,
      label: board.label,
      players: toRowViews(board.players, limit),
    })),
  };
};

/** Challenge wins this Season: Challenges whose winner is the Player. */
export const challengeWinBoard = async (db: Db, seasonId: string, limit: number): Promise<BoardRowView[]> => {
  const rows = await db
    .select({ playerId: challenges.winnerId, username: accounts.username, wins: sql<number>`count(*)::int` })
    .from(challenges)
    .innerJoin(accounts, eq(accounts.id, challenges.winnerId))
    .where(
      and(
        eq(challenges.seasonId, seasonId),
        isNotNull(challenges.winnerId),
        eq(accounts.role, "player"),
        inArray(accounts.status, ["active", "frozen"]),
      ),
    )
    .groupBy(challenges.winnerId, accounts.username);
  return toRowViews(rankBoard(rows.map((r) => ({ id: r.playerId!, name: r.username, score: r.wins }))), limit);
};

/** The longest Streak per Player. Only Players who claimed at least once have a row. */
export const streakBoard = async (db: Db, limit: number): Promise<BoardRowView[]> => {
  const rows = await db
    .select({ playerId: dailyStreaks.playerId, username: accounts.username, longest: dailyStreaks.longest })
    .from(dailyStreaks)
    .innerJoin(accounts, eq(accounts.id, dailyStreaks.playerId))
    .where(and(eq(accounts.role, "player"), inArray(accounts.status, ["active", "frozen"])));
  return toRowViews(rankBoard(rows.map((r) => ({ id: r.playerId, name: r.username, score: r.longest }))), limit);
};

/**
 * Leaderboard routes. Own guard (macros do not cross plugin boundaries): `member` for reads —
 * every signed-in approved account may look at every board.
 */
export const leaderboardRoutes = (deps: Deps, currentSession: CurrentSession) => {
  const { db, valkey, keys } = deps;

  const query = t.Object({ limit: t.Optional(t.Numeric({ minimum: 1, maximum: DEFAULT_BOARD_LIMIT })) });

  return new Elysia({ name: "leaderboards" })
    .macro({
      member: {
        async resolve({ cookie, status }) {
          const session = await currentSession(cookie);
          if (!session) return status(401, { error: "unauthenticated" as const });
          if (session.account.status === "pending") return status(403, { error: "not_approved" as const });
          return session;
        },
      },
    })
    /** The current Balance ranking (a Valkey read cache of Postgres; rebuilt on any version miss). */
    .get(
      "/leaderboard/balance",
      async ({ query }) => ({ entries: await readBalanceBoard(db, valkey, keys, boardLimit(query.limit)) }),
      { member: true, query },
    )
    /** Net game winnings this Season, overall and per Game tag. */
    .get(
      "/leaderboard/game",
      async ({ query }) => {
        const season = await currentSeason(db);
        const limit = boardLimit(query.limit);
        return season
          ? { season: toSeasonView(season), ...(await gameBoards(db, season.id, limit)) }
          : { season: null, overall: [], tags: [] };
      },
      { member: true, query },
    )
    /** Challenge wins this Season. */
    .get(
      "/leaderboard/challenges",
      async ({ query }) => {
        const season = await currentSeason(db);
        return { entries: season ? await challengeWinBoard(db, season.id, boardLimit(query.limit)) : [] };
      },
      { member: true, query },
    )
    /** The longest Streak per Player (carries over between Seasons). */
    .get("/leaderboard/streaks", async ({ query }) => ({ entries: await streakBoard(db, boardLimit(query.limit)) }), {
      member: true,
      query,
    });
};
