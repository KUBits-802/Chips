import type { ChallengeDetailView, ChallengeView } from "@chips/api";
import { whenBangkok } from "#lib/ledger.ts";

export type { ChallengeDetailView, ChallengeView } from "@chips/api";

/** The badge word for where a Challenge stands. `closed` is the window having ended, however it ended. */
const labels: Record<ChallengeView["status"], string> = {
  open: "Open",
  running: "Running",
  settled: "Settled",
  cancelled: "Cancelled",
};

export const statusLabel = (c: ChallengeView): string => {
  if (c.status === "open" && c.phase === "before") return "Upcoming";
  if (c.status === "open" && c.phase === "closed") return "Closing";
  return labels[c.status];
};

/** Gold when it deserves celebration or attention: a winner, or a challenge still joinable. */
export const isGold = (c: ChallengeView): boolean => c.status === "settled" && c.winner !== null;

/** "Opens 12 Mar, 14:00 · closes 13 Mar, 20:00" in Bangkok time, the group's clock. */
export const windowText = (c: Pick<ChallengeView, "opensAt" | "closesAt">): string =>
  `Opens ${whenBangkok(c.opensAt)} · closes ${whenBangkok(c.closesAt)}`;

/** The one sentence a player needs on a list row. */
export const headline = (c: ChallengeView): string => {
  if (c.status === "cancelled") return "Cancelled by an admin";
  if (c.status === "settled") return c.winner ? `Won by ${c.winner}` : "Closed with no attempts";
  if (c.phase === "before") return "Not open yet";
  if (c.phase === "closed") return "Waiting for results";
  if (c.myAttempt) return "Attempt submitted";
  if (c.joined) return "You joined — type your attempt";
  return "Open to join";
};

/** The number input gives a local wall-clock string; the server stores UTC. */
export const toIso = (localValue: string): string => (localValue ? new Date(localValue).toISOString() : "");
