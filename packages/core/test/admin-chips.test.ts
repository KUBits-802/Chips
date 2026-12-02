import { describe, expect, test } from "bun:test";
import {
  buildTransaction,
  planGrant,
  planRemoval,
  planReversal,
  TRANSACTION_KINDS,
  type Balances,
  type OriginalTransaction,
} from "../src/index.ts";

const balances = (b: Record<string, number>): Balances => new Map(Object.entries(b));
const ADMIN = "admin-1";

describe("planGrant and planRemoval", () => {
  test("a grant moves chips from mint to the player and needs a reason", () => {
    const plan = planGrant({ adminId: ADMIN, playerId: "p1", amount: 50, reason: " fixing a typo " });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.value.kind).toBe("admin_grant");
    expect(plan.value.reason).toBe("fixing a typo");
    expect(plan.value.entries).toEqual([
      { account: { kind: "mint" }, amount: -50 },
      { account: { kind: "player", id: "p1" }, amount: 50 },
    ]);
    expect(planGrant({ adminId: ADMIN, playerId: "p1", amount: 50, reason: "  " })).toEqual({ ok: false, error: { kind: "reason_required" } });
  });

  test("a removal moves chips from the player to burn", () => {
    const plan = planRemoval({ adminId: ADMIN, playerId: "p1", amount: 20, reason: "house rule" });
    expect(plan.ok && plan.value.kind).toBe("admin_removal");
    expect(plan.ok && plan.value.entries).toEqual([
      { account: { kind: "player", id: "p1" }, amount: -20 },
      { account: { kind: "burn" }, amount: 20 },
    ]);
  });

  test("bad amounts are refused", () => {
    for (const amount of [0, -1, 1.5, Number.NaN]) {
      expect(planGrant({ adminId: ADMIN, playerId: "p1", amount, reason: "x" })).toEqual({ ok: false, error: { kind: "invalid_amount" } });
      expect(planRemoval({ adminId: ADMIN, playerId: "p1", amount, reason: "x" })).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });
});

describe("planReversal", () => {
  const original = (kind: OriginalTransaction["kind"], entries: OriginalTransaction["entries"]): OriginalTransaction => ({
    id: "tx-1",
    kind,
    entries,
  });

  test("negates every stored entry and references the original", () => {
    const tx = original("transfer", [
      { account: "p1", amount: -30 },
      { account: "p2", amount: 30 },
    ]);
    const plan = planReversal({ original: tx, alreadyReversed: false, adminId: ADMIN, reason: "wrong person" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.value.kind).toBe("reversal");
    expect(plan.value.reverses).toBe("tx-1");
    expect(plan.value.entries).toEqual([
      { account: { kind: "player", id: "p1" }, amount: 30 },
      { account: { kind: "player", id: "p2" }, amount: -30 },
    ]);
  });

  test("works for any kind, including system accounts and many entries, without special cases", () => {
    const kinds = Object.keys(TRANSACTION_KINDS) as OriginalTransaction["kind"][];
    const entries = [
      { account: "mint", amount: -300 },
      { account: "escrow", amount: 100 },
      { account: "p1", amount: 150 },
      { account: "p2", amount: 50 },
    ];
    for (const kind of kinds) {
      const plan = planReversal({ original: original(kind, entries), alreadyReversed: false, adminId: ADMIN, reason: "r" });
      expect(plan.ok).toBe(true);
      if (!plan.ok) continue;
      expect(plan.value.entries.map((e) => e.amount)).toEqual([300, -100, -150, -50]);
      const built = buildTransaction(plan.value, balances({ p1: 150, p2: 50, escrow: 100, mint: -300 }));
      expect(built.ok).toBe(true);
    }
  });

  test("refuses a second reversal and a missing reason", () => {
    const tx = original("tip", [
      { account: "p1", amount: -5 },
      { account: "p2", amount: 5 },
    ]);
    expect(planReversal({ original: tx, alreadyReversed: true, adminId: ADMIN, reason: "again" })).toEqual({
      ok: false,
      error: { kind: "already_reversed" },
    });
    expect(planReversal({ original: tx, alreadyReversed: false, adminId: ADMIN, reason: "" })).toEqual({
      ok: false,
      error: { kind: "reason_required" },
    });
  });

  test("a reversal that would push a balance below 0 is refused by the ledger rules", () => {
    const tx = original("transfer", [
      { account: "p1", amount: -30 },
      { account: "p2", amount: 30 },
    ]);
    const plan = planReversal({ original: tx, alreadyReversed: false, adminId: ADMIN, reason: "r" });
    if (!plan.ok) throw new Error("plan failed");
    const built = buildTransaction(plan.value, balances({ p1: 0, p2: 10 }));
    expect(built).toEqual({ ok: false, error: { kind: "would_go_negative", account: "p2", balance: 10, change: -30 } });
  });
});
