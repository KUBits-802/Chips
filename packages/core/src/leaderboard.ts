/**
 * The Leaderboard rules. Pure: board rows in, ranked boards out. Nothing here touches a
 * database or Valkey — the API module reads Postgres (and the cached balance board) and
 * feeds the rows through these functions, so the ranking and the Game tag grouping are
 * one rule shared by every board.
 */

export type BoardInput = { readonly id: string; readonly name: string; readonly score: number };
export type BoardEntry = BoardInput & { readonly rank: number };

/** Highest score first; ties share a rank (1, 2, 2, 4) and are listed by name. */
export const rankBoard = (entries: readonly BoardInput[]): BoardEntry[] => {
  const sorted = [...entries].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  let rank = 0;
  return sorted.map((e, i) => {
    if (i === 0 || e.score !== sorted[i - 1]!.score) rank = i + 1;
    return { ...e, rank };
  });
};

/**
 * One Player's net for one Game tag: `game` Entries received − sent. The API produces one
 * row per (player, key) from the Ledger; these functions build the overall and per-tag boards.
 */
export type TagNetRow = {
  readonly playerId: string;
  readonly username: string;
  /** The normalized key: tags differing only in letter case are the same game. */
  readonly key: string;
  /** The label this Player typed most recently for the key. */
  readonly label: string;
  /** The id of the Player's most recent Entry carrying the key: the newest typing owns the label. */
  readonly lastEntryId: number;
  /** received − sent for this Player and key. */
  readonly net: number;
};

export type TagBoard = {
  /** The normalized key of the Game tag. */
  readonly key: string;
  /** The label typed most recently for this key, by anyone. */
  readonly label: string;
  /** The Players ranked by net for this key (ties share a rank). */
  readonly players: readonly BoardEntry[];
};

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Group per-Player, per-tag nets into one board per Game tag. The key groups
 * case-insensitively: every stored key is already lower-cased by core `normalizeGameTag`,
 * and this lower-cases again, so a stray mixed-case row still lands in the right group.
 * The board's label is the most recently typed one (greatest `lastEntryId`; the first row
 * wins an exact tie). Boards come back ordered by key.
 */
export const groupTagBoards = (rows: readonly TagNetRow[]): TagBoard[] => {
  const groups = new Map<string, { label: string; lastEntryId: number; rows: TagNetRow[] }>();
  for (const row of rows) {
    const key = row.key.toLowerCase();
    const group = groups.get(key);
    if (group) {
      if (row.lastEntryId > group.lastEntryId) {
        group.label = row.label;
        group.lastEntryId = row.lastEntryId;
      }
      group.rows.push(row);
    } else {
      groups.set(key, { label: row.label, lastEntryId: row.lastEntryId, rows: [row] });
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => byKey(a, b))
    .map(([key, group]) => ({
      key,
      label: group.label,
      players: rankBoard(group.rows.map((r) => ({ id: r.playerId, name: r.username, score: r.net }))),
    }));
};

/** The overall net per Player across every Game tag: their per-tag nets summed, ranked. */
export const overallNets = (rows: readonly TagNetRow[]): BoardEntry[] => {
  const nets = new Map<string, { name: string; net: number }>();
  for (const r of rows) {
    const found = nets.get(r.playerId);
    if (found) found.net += r.net;
    else nets.set(r.playerId, { name: r.username, net: r.net });
  }
  return rankBoard([...nets.entries()].map(([id, n]) => ({ id, name: n.name, score: n.net })));
};
