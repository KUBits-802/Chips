import { desc, eq } from "drizzle-orm";
import type { Db, Tx } from "./db/client.ts";
import { seasons, type SeasonRow } from "./db/schema.ts";

export type SeasonView = {
  readonly id: string;
  readonly status: "active" | "ended";
  readonly startingBalance: number;
  readonly startedAt: string;
  readonly endedAt: string | null;
};

export const toSeasonView = (s: SeasonRow): SeasonView => ({
  id: s.id,
  status: s.status,
  startingBalance: s.startingBalance,
  startedAt: s.startedAt.toISOString(),
  endedAt: s.endedAt?.toISOString() ?? null,
});

/**
 * The active Season, or null between Seasons. At most one exists (a partial unique index).
 * `lock: true` takes a share lock on the row, so ending the Season waits for anything posting chips in it.
 * `lock: "exclusive"` is ending the Season: it waits for every share holder and blocks new ones; a waiter
 * that wakes after the end sees no active Season.
 */
export const currentSeason = async (db: Db | Tx, options: { lock?: boolean | "exclusive" } = {}): Promise<SeasonRow | null> => {
  const query = db.select().from(seasons).where(eq(seasons.status, "active"));
  const [row] = await (options.lock === "exclusive" ? query.for("update") : options.lock ? query.for("share") : query);
  return row ?? null;
};

/** Newest first. */
export const listSeasons = async (db: Db): Promise<SeasonView[]> =>
  (await db.select().from(seasons).orderBy(desc(seasons.startedAt), desc(seasons.id))).map(toSeasonView);
