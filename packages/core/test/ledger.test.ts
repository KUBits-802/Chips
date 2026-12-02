import { describe, expect, test } from "bun:test";
import {
  accountFromKey,
  accountKey,
  buildTransaction,
  lockOrder,
  MAX_AMOUNT,
  move,
  parseAmount,
  TRANSACTION_KINDS,
  type Balances,
  type Entry,
  type LedgerAccount,
  type TransactionCommand,
} from "../src/index.ts";

const alice: LedgerAccount = { kind: "player", id: "aaaa" };
const bob: LedgerAccount = { kind: "player", id: "bbbb" };
const mint: LedgerAccount = { kind: "mint" };
const burn: LedgerAccount = { kind: "burn" };
const escrow: LedgerAccount = { kind: "escrow" };

const balances = (b: Record<string, number>): Balances => new Map(Object.entries(b));

const transfer = (entries: readonly Entry[], extra: Partial<TransactionCommand> = {}): TransactionCommand => ({
  kind: "transfer",
  actorId: "aaaa",
  entries,
  ...extra,
});

describe("parseAmount", () => {
  test("accepts positive safe integers up to the cap", () => {
    expect(parseAmount(1)).toEqual({ ok: true, value: 1 });
    expect(parseAmount(MAX_AMOUNT)).toEqual({ ok: true, value: MAX_AMOUNT });
  });

  test("refuses zero, negatives, fractions, NaN, unsafe numbers, non-numbers and amounts above the cap", () => {
    for (const bad of [0, -5, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, MAX_AMOUNT + 1, "10", null, 10n]) {
      expect(parseAmount(bad)).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });
});

describe("buildTransaction", () => {
  test("a transfer becomes balanced entries and reports the balances after", () => {
    const result = buildTransaction(transfer(move(alice, bob, 30)), balances({ aaaa: 100, bbbb: 5 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.entries).toEqual([
      { account: alice, amount: -30 },
      { account: bob, amount: 30 },
    ]);
    expect(result.value.balancesAfter.get("aaaa")).toBe(70);
    expect(result.value.balancesAfter.get("bbbb")).toBe(35);
  });

  test("sending the whole balance is allowed and leaves exactly zero", () => {
    const result = buildTransaction(transfer(move(alice, bob, 100)), balances({ aaaa: 100 }));
    expect(result.ok && result.value.balancesAfter.get("aaaa")).toBe(0);
  });

  test("refuses entries that do not add up to zero", () => {
    const result = buildTransaction(
      transfer([
        { account: alice, amount: -30 },
        { account: bob, amount: 20 },
      ]),
      balances({ aaaa: 100 }),
    );
    expect(result).toEqual({ ok: false, error: { kind: "unbalanced", sum: -10 } });
  });

  test("refuses a transaction with no entries", () => {
    expect(buildTransaction(transfer([]), balances({}))).toEqual({ ok: false, error: { kind: "empty_transaction" } });
  });

  test("refuses zero, fractional and unsafe entry amounts", () => {
    for (const amount of [0, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, MAX_AMOUNT + 1]) {
      const result = buildTransaction(
        transfer([
          { account: alice, amount: -amount },
          { account: bob, amount },
        ]),
        balances({ aaaa: 100 }),
      );
      expect(result).toEqual({ ok: false, error: { kind: "invalid_amount" } });
    }
  });

  test("refuses a player balance going below zero and names the account", () => {
    const result = buildTransaction(transfer(move(alice, bob, 101)), balances({ aaaa: 100 }));
    expect(result).toEqual({
      ok: false,
      error: { kind: "would_go_negative", account: "aaaa", balance: 100, change: -101 },
    });
  });

  test("judges an account that pays and is paid in one transaction on its net change", () => {
    const entries = [...move(alice, bob, 80), ...move(bob, alice, 50)];
    expect(buildTransaction(transfer(entries), balances({ aaaa: 30, bbbb: 0 })).ok).toBe(true);
    expect(buildTransaction(transfer(move(alice, bob, 80)), balances({ aaaa: 30 })).ok).toBe(false);
  });

  test("escrow can never go negative", () => {
    const result = buildTransaction(
      { kind: "challenge_refund", actorId: "x", entries: move(escrow, alice, 10) },
      balances({ escrow: 5 }),
    );
    expect(result).toEqual({
      ok: false,
      error: { kind: "would_go_negative", account: "escrow", balance: 5, change: -10 },
    });
  });

  test("mint and burn may go negative or positive", () => {
    const grant = buildTransaction(
      { kind: "admin_grant", actorId: "root", reason: "welcome", entries: move(mint, alice, 500) },
      balances({}),
    );
    expect(grant.ok && grant.value.balancesAfter.get("mint")).toBe(-500);
    const removal = buildTransaction(
      { kind: "admin_removal", actorId: "root", reason: "house rule", entries: move(alice, burn, 200) },
      balances({ aaaa: 300, burn: -50 }),
    );
    expect(removal.ok && removal.value.balancesAfter.get("burn")).toBe(150);
  });

  test("a balance that would leave the safe integer range is refused", () => {
    const result = buildTransaction(
      { kind: "admin_grant", actorId: "root", reason: "r", entries: move(mint, alice, 10) },
      balances({ aaaa: Number.MAX_SAFE_INTEGER - 5 }),
    );
    expect(result).toEqual({ ok: false, error: { kind: "balance_overflow", account: "aaaa" } });
  });

  test("a system account that the kind does not use is refused", () => {
    const mintedTransfer = buildTransaction(transfer(move(mint, alice, 10)), balances({}));
    expect(mintedTransfer).toEqual({ ok: false, error: { kind: "account_not_allowed", account: "mint" } });
    const grantFromBurn = buildTransaction(
      { kind: "admin_grant", actorId: "root", reason: "r", entries: move(burn, alice, 10) },
      balances({}),
    );
    expect(grantFromBurn).toEqual({ ok: false, error: { kind: "account_not_allowed", account: "burn" } });
  });

  test("admin kinds need a non-empty Reason, other kinds do not", () => {
    const grant = (reason?: string) =>
      buildTransaction(
        { kind: "admin_grant", actorId: "root", ...(reason === undefined ? {} : { reason }), entries: move(mint, alice, 10) },
        balances({}),
      );
    expect(grant()).toEqual({ ok: false, error: { kind: "reason_required" } });
    expect(grant("   ")).toEqual({ ok: false, error: { kind: "reason_required" } });
    expect(grant(" welcome ")).toMatchObject({ ok: true, value: { reason: "welcome" } });
    expect(buildTransaction(transfer(move(alice, bob, 1)), balances({ aaaa: 1 })).ok).toBe(true);
  });

  test("a game transfer needs a Game tag and no other kind may carry one", () => {
    const game = (gameTag?: { label: string; key: string }) =>
      buildTransaction(
        { kind: "game", actorId: "aaaa", ...(gameTag ? { gameTag } : {}), entries: move(alice, bob, 5) },
        balances({ aaaa: 10 }),
      );
    expect(game()).toEqual({ ok: false, error: { kind: "game_tag_required" } });
    expect(game({ label: "Poker", key: "poker" })).toMatchObject({ ok: true, value: { gameTag: { key: "poker" } } });
    const tagged = buildTransaction(
      transfer(move(alice, bob, 5), { gameTag: { label: "Poker", key: "poker" } }),
      balances({ aaaa: 10 }),
    );
    expect(tagged).toEqual({ ok: false, error: { kind: "game_tag_not_allowed" } });
  });

  test("every kind declares its rules", () => {
    expect(Object.keys(TRANSACTION_KINDS).sort()).toEqual(
      [
        "admin_grant", "admin_removal", "challenge_entry", "challenge_prize", "challenge_refund", "daily_reward",
        "game", "loan_disbursement", "loan_repayment", "loan_write_off", "reversal", "season_reset", "season_start",
        "tip", "transfer",
      ].sort(),
    );
  });
});

describe("accounts", () => {
  test("keys round-trip and system accounts never collide with player ids", () => {
    for (const a of [alice, mint, burn, escrow]) expect(accountFromKey(accountKey(a))).toEqual(a);
  });

  test("lockOrder is sorted, deduplicated and independent of entry order", () => {
    const one = lockOrder([...move(bob, alice, 1), ...move(mint, bob, 2)]);
    const two = lockOrder([...move(mint, bob, 2), ...move(alice, bob, 1)]);
    expect(one).toEqual(["aaaa", "bbbb", "mint"]);
    expect(two).toEqual(one);
  });
});
