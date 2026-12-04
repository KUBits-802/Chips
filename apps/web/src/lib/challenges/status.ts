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

/** Live race badges: the shared clock decides the word, not the device. */
const raceLabels: Record<NonNullable<ChallengeView["racePhase"]>, string> = {
  lobby: "Lobby",
  countdown: "Starting",
  live: "Live",
  over: "Finishing",
};

export const statusLabel = (c: ChallengeView): string => {
  if (c.racePhase !== null) return raceLabels[c.racePhase];
  if (c.status === "open" && c.phase === "before") return "Upcoming";
  if (c.status === "open" && c.phase === "closed") return "Closing";
  return labels[c.status];
};

/** Gold when it deserves celebration or attention: a winner, or a race that is live right now. */
export const isGold = (c: ChallengeView): boolean =>
  (c.status === "settled" && c.winner !== null) || c.racePhase === "live";

/** "Opens 12 Mar, 14:00 · closes 13 Mar, 20:00" in Bangkok time, the group's clock. */
export const windowText = (c: Pick<ChallengeView, "opensAt" | "closesAt" | "mode" | "timeLimitMs">): string => {
  if (c.mode === "race") {
    const seconds = c.timeLimitMs === null ? null : Math.round(c.timeLimitMs / 1000);
    return `Lobby opens ${whenBangkok(c.opensAt)} · ${seconds === null ? "?" : formatLimit(seconds)} to type once it starts`;
  }
  return `Opens ${whenBangkok(c.opensAt)} · closes ${whenBangkok(c.closesAt)}`;
};

const formatLimit = (seconds: number): string => (seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60 === 0 ? "" : `${seconds % 60} s`}`.trim() : `${seconds} s`);

/** The one sentence a player needs on a list row. */
export const headline = (c: ChallengeView): string => {
  if (c.status === "cancelled") return "Cancelled by an admin";
  if (c.status === "settled") {
    if (c.winner) return c.mode === "race" ? `${c.winner} finished first, perfectly` : `Won by ${c.winner}`;
    return c.mode === "race" ? "Nobody finished accurately — fees refunded" : "Closed with no attempts";
  }
  if (c.racePhase === "lobby") return c.joined ? "You joined — waiting for the start" : "Race lobby — join to race";
  if (c.racePhase === "countdown") return "Get ready — the text reveals at the start";
  if (c.racePhase === "live") return c.joined && !c.myAttempt ? "Race live — type!" : "Race live";
  if (c.racePhase === "over") return "The limit passed — settling up";
  if (c.phase === "before") return "Not open yet";
  if (c.phase === "closed") return "Waiting for results";
  if (c.myAttempt) return "Attempt submitted";
  if (c.joined) return "You joined — type your attempt";
  return "Open to join";
};

/** The number input gives a local wall-clock string; the server stores UTC. */
export const toIso = (localValue: string): string => (localValue ? new Date(localValue).toISOString() : "");

/** Milliseconds until a race's start moment, corrected by the server's clock. */
export const msUntilStart = (c: Pick<ChallengeDetailView, "startsAt" | "serverNow">, now: number): number => {
  if (!c.startsAt) return 0;
  const skew = now - new Date(c.serverNow).getTime();
  return new Date(c.startsAt).getTime() - (now - skew);
};
