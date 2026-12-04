import { describe, expect, test } from "bun:test";
import {
  MAX_REQUEST_PAYERS,
  REQUEST_TTL_MS,
  decideShare,
  parseRequestInput,
  requestExpiresAt,
  shareStatus,
  type ShareStatus,
} from "../src/index.ts";

const at = (iso: string) => new Date(iso);
const created = at("2026-03-10T12:00:00Z");
const share = (status: ShareStatus) => ({ status, createdAt: created });

describe("expiry", () => {
  test("a request expires exactly 24 hours after creation", () => {
    expect(REQUEST_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(requestExpiresAt(created).toISOString()).toBe("2026-03-11T12:00:00.000Z");
  });

  test("a pending share is pending until the 24h mark, then expired, with no sweeper", () => {
    expect(shareStatus(share("pending"), at("2026-03-11T11:59:59.999Z"))).toBe("pending");
    expect(shareStatus(share("pending"), at("2026-03-11T12:00:00.000Z"))).toBe("expired");
    expect(shareStatus(share("pending"), at("2026-04-01T00:00:00Z"))).toBe("expired");
  });

  test("a settled share never becomes expired", () => {
    for (const status of ["paid", "declined", "cancelled"] as const) {
      expect(shareStatus(share(status), at("2027-01-01T00:00:00Z"))).toBe(status);
    }
  });
});

describe("decideShare", () => {
  const now = at("2026-03-10T13:00:00Z");

  test("a pending share can be paid, declined or cancelled", () => {
    expect(decideShare(share("pending"), "pay", now)).toEqual({ ok: true, value: "paid" });
    expect(decideShare(share("pending"), "decline", now)).toEqual({ ok: true, value: "declined" });
    expect(decideShare(share("pending"), "cancel", now)).toEqual({ ok: true, value: "cancelled" });
  });

  test("an expired share cannot be paid, declined or cancelled, even if no sweeper ran", () => {
    const late = at("2026-03-11T12:00:00Z");
    for (const action of ["pay", "decline", "cancel"] as const) {
      expect(decideShare(share("pending"), action, late)).toEqual({ ok: false, error: { kind: "request_expired" } });
    }
  });

  test("a paid share cannot be paid again, declined or cancelled", () => {
    for (const action of ["pay", "decline", "cancel"] as const) {
      expect(decideShare(share("paid"), action, now)).toEqual({ ok: false, error: { kind: "already_paid" } });
    }
  });

  test("a declined or cancelled share is closed", () => {
    expect(decideShare(share("declined"), "pay", now)).toEqual({ ok: false, error: { kind: "already_declined" } });
    expect(decideShare(share("cancelled"), "pay", now)).toEqual({ ok: false, error: { kind: "request_cancelled" } });
    expect(decideShare(share("cancelled"), "cancel", now)).toEqual({ ok: false, error: { kind: "request_cancelled" } });
  });

  test("a share stored as expired stays expired", () => {
    expect(decideShare(share("expired"), "pay", now)).toEqual({ ok: false, error: { kind: "request_expired" } });
  });
});

describe("parseRequestInput", () => {
  const ok = { payers: ["Bob", " carol "], amount: 50, gameTag: "  Pok   Deng " };

  test("normalizes payers, amount and the game tag like a game transfer", () => {
    expect(parseRequestInput(ok, "alice")).toEqual({
      ok: true,
      value: { payers: ["bob", "carol"], amount: 50, gameTag: { label: "Pok Deng", key: "pok deng" } },
    });
  });

  test("the same payer typed twice is asked once", () => {
    const parsed = parseRequestInput({ ...ok, payers: ["bob", "BOB", " bob"] }, "alice");
    expect(parsed.ok && parsed.value.payers).toEqual(["bob"]);
  });

  test("refuses asking yourself, in any case", () => {
    expect(parseRequestInput({ ...ok, payers: ["bob", "ALICE"] }, "alice")).toEqual({
      ok: false,
      error: { kind: "cannot_request_from_self" },
    });
  });

  test("needs at least one payer and at most the cap", () => {
    expect(parseRequestInput({ ...ok, payers: [] }, "alice")).toEqual({ ok: false, error: { kind: "payers_required" } });
    expect(parseRequestInput({ ...ok, payers: ["  "] }, "alice")).toEqual({ ok: false, error: { kind: "payers_required" } });
    const many = Array.from({ length: MAX_REQUEST_PAYERS + 1 }, (_, i) => `p${i}`);
    expect(parseRequestInput({ ...ok, payers: many }, "alice")).toEqual({ ok: false, error: { kind: "too_many_payers" } });
  });

  test("amount must be a positive whole number of chips", () => {
    for (const amount of [0, -5, 1.5, "10", null, Number.NaN]) {
      expect(parseRequestInput({ ...ok, amount }, "alice")).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });

  test("the game tag is required and bounded like in a transfer", () => {
    expect(parseRequestInput({ ...ok, gameTag: "   " }, "alice")).toEqual({ ok: false, error: { kind: "game_tag_required" } });
    expect(parseRequestInput({ ...ok, gameTag: "x".repeat(33) }, "alice")).toEqual({
      ok: false,
      error: { kind: "game_tag_too_long" },
    });
  });
});
