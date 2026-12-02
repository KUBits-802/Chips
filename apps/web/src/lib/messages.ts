/** Server error kinds -> the sentence a person reads. Add a line per new domain error. */
const messages: Record<string, string> = {
  username_taken: "That username is taken.",
  username_too_short: "Username needs at least 3 characters.",
  username_too_long: "Username can be at most 24 characters.",
  username_invalid: "Username can only use letters, digits, dot, dash and underscore.",
  password_too_short: "Password needs at least 8 characters.",
  too_many_attempts: "Too many attempts. Try again later.",
  reason_required: "Give a reason.",
  not_pending: "Someone already decided this signup.",
  not_found: "That no longer exists.",
  not_active: "Only an active player can be frozen.",
  not_frozen: "That player is not frozen.",
  season_already_active: "A season is already running.",
  open_challenges: "A challenge is still open. Settle or cancel it before ending the season.",
  invalid_amount: "Enter a whole number of chips above zero.",
  no_balance: "Admins hold no chips.",
  account_frozen: "Your account is frozen. You cannot move chips until an admin unfreezes it.",
  insufficient_balance: "Not enough chips.",
  cannot_send_to_self: "You cannot send chips to yourself.",
  recipient_is_admin: "Admins hold no chips. Pick a player.",
  recipient_not_found: "No player has that username.",
  recipient_required: "Pick who gets the chips.",
  recipient_not_active: "That player cannot receive chips right now.",
  game_tag_required: "Type the game this was for.",
  game_tag_too_long: "A game tag can be at most 32 characters.",
  game_tag_not_allowed: "Only game transfers have a game tag.",
  note_too_long: "Keep it to 140 characters or fewer.",
  invalid_kind: "Pick transfer, game or tip.",
  would_go_negative: "That would take a balance below 0.",
  balance_overflow: "That balance would be too large.",
  not_approved: "That player has not been approved yet.",
  already_reversed: "That transaction was already reversed.",
  season_ended: "That transaction belongs to an earlier season and cannot be reversed.",
  already_claimed: "You already claimed today. The day resets at midnight in Bangkok.",
  no_active_season: "No season is running, so chips cannot move yet.",
  invalid_config: "Base and cap must be at least 1, step 0 or more, and the cap at least the base.",
  invalid_interest: "Interest must be a whole percent from 0 to 50.",
  invalid_due_date: "Pick a due date in the future.",
  terms_too_long: "Keep the terms to 1,000 characters or fewer.",
  borrower_required: "Pick who you are lending to.",
  borrower_not_found: "No player has that username.",
  borrower_is_admin: "Admins hold no chips. Pick a player.",
  borrower_not_active: "That player cannot borrow right now.",
  cannot_lend_to_self: "You cannot lend to yourself.",
  signature_mismatch: "Type your username exactly as shown to sign.",
  not_borrower: "Only the borrower can do that.",
  not_lender: "Only the lender can do that.",
  not_offered: "This offer is no longer open: it was signed, declined or cancelled.",
  loan_not_active: "This loan is not active.",
  exceeds_remaining: "That is more than what remains to repay.",
  lender_insufficient_balance: "The lender no longer has enough chips to fund this loan.",
  lender_not_active: "The lender's account cannot move chips right now.",
  // Payment requests
  insufficient_for_request: "Not enough chips to pay this. Ask for a loan to cover it.",
  cannot_request_from_self: "You cannot ask yourself for chips.",
  payers_required: "Pick at least one player to ask.",
  too_many_payers: "You can ask up to 10 players at once.",
  payer_not_found: "No player has that username.",
  payer_is_admin: "Admins hold no chips. Pick a player.",
  payer_not_active: "One of those players cannot pay right now.",
  already_paid: "That request is already paid.",
  already_declined: "That request was already declined.",
  request_cancelled: "The request was cancelled.",
  request_expired: "That request expired after 24 hours.",
  request_not_found: "That request no longer exists.",
  nothing_to_cancel: "Nothing is left to cancel.",
};

const FALLBACK = "That did not work. Try again.";

export const messageFor = (kind: unknown): string =>
  typeof kind === "string" ? (messages[kind] ?? FALLBACK) : FALLBACK;

/** Eden error values look like `{ status, value: { error } }`. */
export const messageForFailure = (failure: { value?: unknown } | null | undefined): string => {
  const value = failure?.value;
  return messageFor(typeof value === "object" && value !== null && "error" in value ? value.error : undefined);
};
