import type { NotificationView } from "@chips/api";
import { formatChips } from "#lib/ui/index.ts";

export type Described = {
  title: string;
  detail?: string;
  /** `gold` is a celebration (DESIGN.md): a tip received or a loan fully repaid. Everything else is a plain toast. */
  tone: "default" | "gold";
};

/**
 * The words for a notification, used by the bell list and the toast. Add a case per kind:
 * the exhaustive switch makes the compiler flag a new kind that has no wording.
 */
export const describeNotification = (n: NotificationView): Described => {
  switch (n.kind) {
    case "transfer.received": {
      const { from, amount, note, gameTag } = n.data;
      const detail = [gameTag, note].filter(Boolean).join(" · ");
      return { title: `${from} sent you ${formatChips(amount)} chips`, tone: "default", ...(detail ? { detail } : {}) };
    }
    case "tip.received": {
      const { from, amount, message } = n.data;
      return { title: `${from} tipped you ${formatChips(amount)} chips`, tone: "gold", ...(message ? { detail: message } : {}) };
    }
    case "loan.offered":
      return { title: `${n.data.from} offered you a loan of ${formatChips(n.data.principal)} chips`, detail: `You would owe ${formatChips(n.data.totalOwed)}. Review and sign in Loans.`, tone: "default" };
    case "loan.signed":
      return { title: `${n.data.from} signed your loan`, detail: `${formatChips(n.data.principal)} chips moved to them.`, tone: "default" };
    case "loan.declined":
      return { title: `${n.data.from} declined your loan offer`, tone: "default" };
    case "loan.cancelled":
      return { title: `Your loan offer with ${n.data.from} was cancelled`, tone: "default" };
    case "loan.repayment":
      return { title: `${n.data.from} repaid ${formatChips(n.data.amount)} chips`, detail: `${formatChips(n.data.remaining)} still owed.`, tone: "default" };
    case "loan.repaid":
      return { title: `${n.data.from} fully repaid your loan`, detail: `${formatChips(n.data.amount)} chips. Nothing left to repay.`, tone: "gold" };
    case "loan.written_off":
      return { title: `Your loan with ${n.data.from} was written off`, detail: `${formatChips(n.data.remaining)} chips went unpaid.`, tone: "default" };
    case "request.received": {
      const { from, amount, gameTag } = n.data;
      return { title: `${from} asks you for ${formatChips(amount)} chips`, detail: gameTag, tone: "default" };
    }
    case "request.paid": {
      const { from, amount, gameTag } = n.data;
      return { title: `${from} paid you ${formatChips(amount)} chips`, detail: gameTag, tone: "default" };
    }
    case "request.declined": {
      const { from, amount, gameTag } = n.data;
      return { title: `${from} declined your request for ${formatChips(amount)} chips`, detail: gameTag, tone: "default" };
    }
    case "request.cancelled": {
      const { from, amount, gameTag, reason } = n.data;
      return {
        title: `${from} cancelled the request for ${formatChips(amount)} chips`,
        detail: reason === "season_ended" ? `${gameTag} · the season ended` : gameTag,
        tone: "default",
      };
    }
    case "challenge.won": {
      const { prize, pot, total } = n.data;
      return {
        title: `You won the challenge`,
        detail: `${formatChips(total)} chips: the ${formatChips(prize)} prize plus the ${formatChips(pot)} pot.`,
        tone: "gold",
      };
    }
    case "challenge.result": {
      const { winner, refund, race } = n.data;
      return winner
        ? {
            title: race ? `${winner} won the race` : `${winner} won the challenge`,
            detail: refund > 0 ? `Your entry fee of ${formatChips(refund)} chips was refunded.` : "See the full results in Challenges.",
            tone: "default",
          }
        : {
            title: race ? `Nobody finished accurately` : `Nobody attempted the challenge`,
            detail: `Your entry fee of ${formatChips(refund)} chips was refunded.`,
            tone: "default",
          };
    }
    case "race.starting": {
      const seconds = Math.max(0, Math.round((new Date(n.data.startsAt).getTime() - new Date(n.data.serverNow).getTime()) / 1000));
      return {
        title: `The race starts in ${seconds} ${seconds === 1 ? "second" : "seconds"}`,
        detail: "The text reveals at the start — get your fingers ready.",
        tone: "default",
      };
    }
    case "challenge.cancelled": {
      const { reason, refund } = n.data;
      return {
        title: `The challenge was cancelled`,
        detail: [reason, refund > 0 ? `Your entry fee of ${formatChips(refund)} chips was refunded.` : null]
          .filter(Boolean)
          .join(" · "),
        tone: "default",
      };
    }
  }
};
