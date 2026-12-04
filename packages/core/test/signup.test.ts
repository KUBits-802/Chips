import { describe, expect, test } from "bun:test";
import { decideSignup, parseReason, parseSignupInput } from "../src/index.ts";

describe("parseSignupInput", () => {
  test("normalizes the username and keeps the password as typed", () => {
    expect(parseSignupInput({ username: " Alice_1 ", password: " long enough " })).toEqual({
      ok: true,
      value: { username: "alice_1", password: " long enough " },
    });
  });

  test("refuses usernames that are too short, too long or use odd characters", () => {
    const bad = (username: string) => parseSignupInput({ username, password: "long enough" });
    expect(bad("ab")).toEqual({ ok: false, error: { kind: "username_too_short" } });
    expect(bad("a".repeat(25))).toEqual({ ok: false, error: { kind: "username_too_long" } });
    expect(bad("al ice")).toEqual({ ok: false, error: { kind: "username_invalid" } });
    expect(bad("alice!")).toEqual({ ok: false, error: { kind: "username_invalid" } });
  });

  test("refuses short passwords", () => {
    expect(parseSignupInput({ username: "alice", password: "1234567" })).toEqual({
      ok: false,
      error: { kind: "password_too_short" },
    });
  });
});

describe("parseReason", () => {
  test("trims a Reason and refuses an empty one", () => {
    expect(parseReason("  known friend ")).toEqual({ ok: true, value: "known friend" });
    expect(parseReason("   ")).toEqual({ ok: false, error: { kind: "reason_required" } });
  });
});

describe("decideSignup", () => {
  test("a pending signup becomes active on approval and rejected on rejection", () => {
    expect(decideSignup("pending", "approve")).toEqual({ ok: true, value: "active" });
    expect(decideSignup("pending", "reject")).toEqual({ ok: true, value: "rejected" });
  });

  test("any other status cannot be decided again", () => {
    for (const status of ["active", "rejected", "frozen"] as const) {
      expect(decideSignup(status, "approve")).toEqual({ ok: false, error: { kind: "not_pending" } });
    }
  });
});
