/** Join class names, skipping falsy parts. No conflict resolution: do not pass two classes for the same property. */
export const cn = (...parts: ReadonlyArray<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" ");
