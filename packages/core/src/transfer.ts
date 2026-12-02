import { normalizeUsername } from "./auth.ts";
import { parseAmount, type GameTag, type InvalidAmount } from "./ledger.ts";
import { err, ok, type Result } from "./result.ts";

export const GAME_TAG_MAX_LENGTH = 32;
export const NOTE_MAX_LENGTH = 140;

export type GameTagError = { readonly kind: "game_tag_required" } | { readonly kind: "game_tag_too_long" };

const length = (text: string): number => Array.from(text).length;

/**
 * Game tags are free text typed by a Player. The label is what they typed, trimmed
 * with inner whitespace collapsed to single spaces. The key groups tags
 * case-insensitively (Unicode NFC, then lower case). 1 to 32 characters (code points)
 * after collapsing. Reused by every ticket that reads or filters by Game tag.
 */
export const normalizeGameTag = (raw: string): Result<GameTag, GameTagError> => {
  const label = raw.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (label === "") return err({ kind: "game_tag_required" });
  if (length(label) > GAME_TAG_MAX_LENGTH) return err({ kind: "game_tag_too_long" });
  return ok({ label, key: label.toLowerCase() });
};

/** Kinds a Player may send with the transfer operation. */
export const PLAYER_TRANSFER_KINDS = ["transfer", "game", "tip"] as const;
export type PlayerTransferKind = (typeof PLAYER_TRANSFER_KINDS)[number];

export type TransferInput = {
  readonly kind: PlayerTransferKind;
  /** Normalized username of the recipient. */
  readonly to: string;
  readonly amount: number;
  /** The note of a transfer, or the message of a tip. */
  readonly note?: string;
  readonly gameTag?: GameTag;
};

export type TransferInputError =
  | { readonly kind: "invalid_kind" }
  | { readonly kind: "recipient_required" }
  | { readonly kind: "note_too_long" }
  | { readonly kind: "game_tag_not_allowed" }
  | GameTagError
  | InvalidAmount;

/** Parse the body of a transfer request. Pure; knows nothing about balances or accounts. */
export const parseTransferInput = (raw: {
  kind: unknown;
  to: string;
  amount: unknown;
  note?: string | undefined;
  gameTag?: string | undefined;
}): Result<TransferInput, TransferInputError> => {
  const kind = PLAYER_TRANSFER_KINDS.find((k) => k === raw.kind);
  if (!kind) return err({ kind: "invalid_kind" });
  const to = normalizeUsername(raw.to);
  if (to === "") return err({ kind: "recipient_required" });
  const amount = parseAmount(raw.amount);
  if (!amount.ok) return amount;

  const note = raw.note?.trim() ?? "";
  if (length(note) > NOTE_MAX_LENGTH) return err({ kind: "note_too_long" });

  let gameTag: GameTag | undefined;
  if (kind === "game") {
    const tag = normalizeGameTag(raw.gameTag ?? "");
    if (!tag.ok) return tag;
    gameTag = tag.value;
  } else if (raw.gameTag !== undefined) {
    return err({ kind: "game_tag_not_allowed" });
  }

  return ok({
    kind,
    to,
    amount: amount.value,
    ...(note ? { note } : {}),
    ...(gameTag ? { gameTag } : {}),
  });
};
