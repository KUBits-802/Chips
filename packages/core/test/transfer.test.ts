import { describe, expect, test } from "bun:test";
import { normalizeGameTag, parseTransferInput, GAME_TAG_MAX_LENGTH } from "../src/index.ts";

describe("normalizeGameTag", () => {
  test("trims, collapses inner whitespace and keeps the typed display form", () => {
    expect(normalizeGameTag("  Texas \t Hold'em \n Night ")).toEqual({
      ok: true,
      value: { label: "Texas Hold'em Night", key: "texas hold'em night" },
    });
  });

  test("groups case-insensitively: different typing, same key", () => {
    const keys = ["Poker", "poker", " POKER ", "pOkEr"].map((raw) => {
      const tag = normalizeGameTag(raw);
      return tag.ok ? tag.value.key : null;
    });
    expect(new Set(keys)).toEqual(new Set(["poker"]));
  });

  test("treats a different spacing of words as the same tag", () => {
    const a = normalizeGameTag("Pok  Deng");
    const b = normalizeGameTag("pok deng");
    expect(a.ok && b.ok && a.value.key === b.value.key).toBe(true);
  });

  test("does not merge different words", () => {
    const a = normalizeGameTag("Poker");
    const b = normalizeGameTag("Pokers");
    expect(a.ok && b.ok && a.value.key !== b.value.key).toBe(true);
  });

  test("refuses an empty or whitespace-only tag", () => {
    expect(normalizeGameTag("")).toEqual({ ok: false, error: { kind: "game_tag_required" } });
    expect(normalizeGameTag(" \t\n ")).toEqual({ ok: false, error: { kind: "game_tag_required" } });
  });

  test("allows exactly 32 characters and refuses 33", () => {
    expect(GAME_TAG_MAX_LENGTH).toBe(32);
    expect(normalizeGameTag("a".repeat(32)).ok).toBe(true);
    expect(normalizeGameTag("a".repeat(33))).toEqual({ ok: false, error: { kind: "game_tag_too_long" } });
  });

  test("counts length after collapsing whitespace", () => {
    expect(normalizeGameTag(`${"a".repeat(30)}      b`).ok).toBe(true);
  });

  test("counts characters, not UTF-16 units: Thai and emoji tags work", () => {
    expect(normalizeGameTag("ไพ่ป๊อกเด้ง").ok).toBe(true);
    expect(normalizeGameTag("🃏".repeat(32)).ok).toBe(true);
    expect(normalizeGameTag("🃏".repeat(33)).ok).toBe(false);
  });

  test("treats composed and decomposed accents as the same tag", () => {
    const a = normalizeGameTag("Café");
    const b = normalizeGameTag("Café");
    expect(a.ok && b.ok && a.value.key === b.value.key).toBe(true);
  });
});

describe("parseTransferInput", () => {
  const base = { kind: "transfer", to: " Bob ", amount: 50 };

  test("a plain transfer normalizes the recipient and drops an empty note", () => {
    expect(parseTransferInput({ ...base, note: "  " })).toEqual({
      ok: true,
      value: { kind: "transfer", to: "bob", amount: 50 },
    });
  });

  test("keeps a trimmed note on a transfer and a message on a tip", () => {
    expect(parseTransferInput({ ...base, note: " lunch " })).toEqual({
      ok: true,
      value: { kind: "transfer", to: "bob", amount: 50, note: "lunch" },
    });
    expect(parseTransferInput({ ...base, kind: "tip", note: "🎉" })).toEqual({
      ok: true,
      value: { kind: "tip", to: "bob", amount: 50, note: "🎉" },
    });
  });

  test("a game transfer needs a tag and carries the normalized one", () => {
    expect(parseTransferInput({ ...base, kind: "game", gameTag: " Pok  Deng " })).toEqual({
      ok: true,
      value: { kind: "game", to: "bob", amount: 50, gameTag: { label: "Pok Deng", key: "pok deng" } },
    });
    expect(parseTransferInput({ ...base, kind: "game" })).toEqual({ ok: false, error: { kind: "game_tag_required" } });
    expect(parseTransferInput({ ...base, kind: "game", gameTag: "  " })).toEqual({
      ok: false,
      error: { kind: "game_tag_required" },
    });
  });

  test("a tag on any other kind is refused", () => {
    expect(parseTransferInput({ ...base, gameTag: "Poker" })).toEqual({ ok: false, error: { kind: "game_tag_not_allowed" } });
  });

  test("refuses zero, negative, fractional and non-numeric amounts", () => {
    for (const amount of [0, -5, 1.5, Number.NaN, "10", null]) {
      expect(parseTransferInput({ ...base, amount })).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });

  test("refuses unknown kinds, including kinds players may not send", () => {
    for (const kind of ["admin_grant", "reversal", "", "TIP"]) {
      expect(parseTransferInput({ ...base, kind })).toEqual({ ok: false, error: { kind: "invalid_kind" } });
    }
  });

  test("needs a recipient", () => {
    expect(parseTransferInput({ ...base, to: "  " })).toEqual({ ok: false, error: { kind: "recipient_required" } });
  });

  test("limits the note to 140 characters", () => {
    expect(parseTransferInput({ ...base, note: "x".repeat(140) }).ok).toBe(true);
    expect(parseTransferInput({ ...base, note: "x".repeat(141) })).toEqual({ ok: false, error: { kind: "note_too_long" } });
  });
});
