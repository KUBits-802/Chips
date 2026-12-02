/** Exact amount with thousands separators, never abbreviated. The sign is added by the caller. */
export const formatChips = (value: number): string =>
  Math.abs(Math.trunc(value)).toLocaleString("en-US");
