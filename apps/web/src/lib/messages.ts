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
  not_found: "That signup no longer exists.",
  not_active: "Only an active player can be frozen.",
  not_frozen: "That player is not frozen.",
  season_already_active: "A season is already running.",
  invalid_amount: "Enter a whole number of chips above zero.",
  no_balance: "Admins hold no chips.",
  already_claimed: "You already claimed today. The day resets at midnight in Bangkok.",
  no_active_season: "No season is running, so chips cannot move yet.",
  invalid_config: "Base and cap must be at least 1, step 0 or more, and the cap at least the base.",
};

const FALLBACK = "That did not work. Try again.";

export const messageFor = (kind: unknown): string =>
  typeof kind === "string" ? (messages[kind] ?? FALLBACK) : FALLBACK;

/** Eden error values look like `{ status, value: { error } }`. */
export const messageForFailure = (failure: { value?: unknown } | null | undefined): string => {
  const value = failure?.value;
  return messageFor(typeof value === "object" && value !== null && "error" in value ? value.error : undefined);
};
