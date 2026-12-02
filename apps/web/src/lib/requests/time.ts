/** "23h left", "45m left", "under a minute left". Pure, so the caller passes `now`. */
export const timeLeft = (expiresAt: string, now: number = Date.now()): string => {
  const ms = Date.parse(expiresAt) - now;
  if (ms <= 0) return "expired";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "under a minute left";
  if (minutes < 60) return `${minutes}m left`;
  return `${Math.floor(minutes / 60)}h left`;
};
