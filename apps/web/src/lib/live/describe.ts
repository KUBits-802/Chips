import type { NotificationView } from "@chips/api";
import { formatChips } from "#lib/ui/index.ts";

export type Described = {
  title: string;
  detail?: string;
  /** `gold` is a celebration (DESIGN.md): a tip received. Everything else is a plain toast. */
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
  }
};
