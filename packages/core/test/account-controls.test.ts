import { describe, expect, test } from "bun:test";
import { checkChipAction, decideFreeze } from "../src/index.ts";

describe("decideFreeze", () => {
  test("freezes only active accounts and unfreezes only frozen ones", () => {
    expect(decideFreeze("active", "freeze")).toEqual({ ok: true, value: "frozen" });
    expect(decideFreeze("frozen", "unfreeze")).toEqual({ ok: true, value: "active" });
    for (const s of ["pending", "rejected", "frozen"] as const)
      expect(decideFreeze(s, "freeze")).toEqual({ ok: false, error: { kind: "not_active" } });
    for (const s of ["pending", "rejected", "active"] as const)
      expect(decideFreeze(s, "unfreeze")).toEqual({ ok: false, error: { kind: "not_frozen" } });
  });
});

describe("checkChipAction", () => {
  test("only an active player may move chips", () => {
    expect(checkChipAction({ role: "player", status: "active" }).ok).toBe(true);
    expect(checkChipAction({ role: "player", status: "frozen" })).toEqual({ ok: false, error: { kind: "account_frozen" } });
    expect(checkChipAction({ role: "player", status: "pending" })).toEqual({ ok: false, error: { kind: "not_approved" } });
    expect(checkChipAction({ role: "admin", status: "active" })).toEqual({ ok: false, error: { kind: "forbidden" } });
  });
});
