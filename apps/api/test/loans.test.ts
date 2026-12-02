import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { LiveEvent } from "@chips/core";
import { accounts, loans, notifications } from "../src/db/schema.ts";
import { findLedgerDiscrepancies } from "../src/ledger.ts";
import type { LoanDetail, LoanView } from "../src/loans.ts";
import { closeSeasonLoans } from "../src/loans.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

/** The app's "now". Moved by hand to cross due dates; nothing sleeps. */
let clock = new Date("2026-03-10T12:00:00Z");
let env: TestEnv;
let adminCookie: string;
let n = 0;
const nextIp = () => `10.11.${Math.floor(++n / 250)}.${n % 250}`;
const PASSWORD = "a decent password";

type Player = { id: string; cookie: string; username: string };
const players: Record<string, Player> = {};
const p = (name: string): Player => players[name]!;

const idOf = async (username: string): Promise<string> => {
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return row!.id;
};

const seedPlayer = async (username: string): Promise<Player> => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status: "active" });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  return { id: await idOf(username), cookie: cookie!, username };
};

const balanceOf = async (who: Player): Promise<number> =>
  ((await (await env.request("/api/ledger/balance", { cookie: who.cookie })).json()) as { balance: number }).balance;

const offer = (from: Player | string, json: Record<string, unknown>) =>
  env.request("/api/loans", { json, cookie: typeof from === "string" ? from : from.cookie });
const act = (who: Player, id: string, action: "sign" | "decline" | "cancel" | "repay", json: Record<string, unknown> = {}) =>
  env.request(`/api/loans/${id}/${action}`, { json, cookie: who.cookie });
const view = async (who: Player, id: string): Promise<LoanDetail> => {
  const r = await env.request(`/api/loans/${id}`, { cookie: who.cookie });
  expect(r.status).toBe(200);
  return (await r.json()) as LoanDetail;
};

/** Offer and expect success. */
const newOffer = async (lender: string, borrower: string, extra: Record<string, unknown> = {}): Promise<LoanDetail> => {
  const r = await offer(p(lender), { borrower, principal: 100, ...extra });
  expect(r.status).toBe(200);
  return (await r.json()) as LoanDetail;
};
const newActive = async (lender: string, borrower: string, extra: Record<string, unknown> = {}): Promise<LoanDetail> => {
  const made = await newOffer(lender, borrower, extra);
  expect((await act(p(borrower), made.id, "sign", { username: borrower })).status).toBe(200);
  return view(p(borrower), made.id);
};

type AuditEvent = { kind: string; actor: { username: string } | null; subject: { username: string } | null; payload: Record<string, unknown> };
const auditKinds = async (kind: string): Promise<AuditEvent[]> => {
  const response = await env.request(`/api/audit?kind=${kind}&limit=100`, { cookie: adminCookie });
  return ((await response.json()) as { events: AuditEvent[] }).events;
};
const auditFor = async (kind: string, loanId: string) => (await auditKinds(kind)).filter((e) => e.payload.loanId === loanId);

const error = async (r: Response): Promise<string> => ((await r.json()) as { error: string }).error;

const sql = async (statement: string): Promise<unknown> => env.db.$client.unsafe(statement);
const activeSeasonId = async (): Promise<string> => ((await sql(`select id from seasons where status = 'active'`)) as { id: string }[])[0]!.id;

beforeAll(async () => {
  env = await createTestEnv({ now: () => clock });
  adminCookie = await env.loginAsAdmin();
  for (const name of ["alice", "bob", "carol", "dave", "erin", "frank", "gus", "hana", "ivan", "judy", "kim", "leo", "mia"]) {
    players[name] = await seedPlayer(name);
  }
  await env.seedAccount({ username: "boss", password: PASSWORD, role: "admin", status: "active" });
  await env.seedAccount({ username: "newbie", password: PASSWORD, role: "player", status: "pending" });
});
afterAll(() => env.dispose());

describe("before a season", () => {
  test("an offer needs a running season", async () => {
    const r = await offer(p("alice"), { borrower: "bob", principal: 100 });
    expect(r.status).toBe(409);
    expect(await error(r)).toBe("no_active_season");
  });
  test("a season starts", async () => {
    const r = await env.request("/api/admin/seasons/start", { json: { reason: "test", startingBalance: 10_000 }, cookie: adminCookie });
    expect(r.status).toBe(200);
  });
});

describe("offering", () => {
  test("creates an offered contract with the exact total owed, and moves nothing", async () => {
    const r = await offer(p("alice"), { borrower: " Bob ", principal: 33, interestPercent: 10, dueAt: "2026-04-01T00:00:00Z", terms: "  แบ่งจ่ายได้  " });
    expect(r.status).toBe(200);
    const loan = (await r.json()) as LoanDetail;
    expect(loan).toMatchObject({
      lender: "alice",
      borrower: "bob",
      principal: 33,
      interestPercent: 10,
      interest: 4,
      totalOwed: 37, // 33 + ceil(3.3)
      repaid: 0,
      remaining: 37,
      status: "offered",
      displayStatus: "offered",
      overdue: false,
      dueAt: "2026-04-01T00:00:00.000Z",
      terms: "แบ่งจ่ายได้",
      borrowerSignedAt: null,
    });
    expect(loan.lenderSignedAt).toBe(clock.toISOString());
    expect(await balanceOf(p("alice"))).toBe(10_000);
    expect(await balanceOf(p("bob"))).toBe(10_000);
  });

  test("interest and due date are optional", async () => {
    const loan = await newOffer("alice", "bob");
    expect(loan).toMatchObject({ interestPercent: 0, totalOwed: 100, dueAt: null, terms: "" });
  });

  test("writes a loan.offered audit event", async () => {
    const loan = await newOffer("alice", "carol", { principal: 50, interestPercent: 20 });
    const [event] = await auditFor("loan.offered", loan.id);
    expect(event).toMatchObject({ actor: { username: "alice" }, subject: { username: "carol" } });
    expect(event?.payload).toMatchObject({ principal: 50, interestPercent: 20, totalOwed: 60 });
  });

  test("the lender needs no chips yet: the principal is reserved only at signing", async () => {
    const loan = await newOffer("erin", "bob", { principal: 5000 });
    expect(loan.status).toBe("offered");
  });

  const refused = async (from: string, json: Record<string, unknown>, code: number, kind: string) => {
    const before = (await auditKinds("loan.offered")).length;
    const r = await offer(p(from), { principal: 10, ...json });
    expect(r.status).toBe(code);
    expect(await error(r)).toBe(kind);
    expect((await auditKinds("loan.offered")).length).toBe(before);
  };

  test("interest outside 0 to 50 percent, or not whole, is refused", async () => {
    await refused("alice", { borrower: "bob", interestPercent: 51 }, 400, "invalid_interest");
    await refused("alice", { borrower: "bob", interestPercent: -1 }, 400, "invalid_interest");
    await refused("alice", { borrower: "bob", interestPercent: 2.5 }, 400, "invalid_interest");
    await refused("alice", { borrower: "bob", interestPercent: "10" }, 400, "invalid_interest");
    expect((await offer(p("alice"), { borrower: "bob", principal: 10, interestPercent: 50 })).status).toBe(200);
    expect((await offer(p("alice"), { borrower: "bob", principal: 10, interestPercent: 0 })).status).toBe(200);
  });
  test("bad principal, due date and terms are refused", async () => {
    await refused("alice", { borrower: "bob", principal: 0 }, 400, "invalid_amount");
    await refused("alice", { borrower: "bob", principal: 1.5 }, 400, "invalid_amount");
    await refused("alice", { borrower: "bob", dueAt: "2026-03-09T00:00:00Z" }, 400, "invalid_due_date");
    await refused("alice", { borrower: "bob", dueAt: "soon" }, 400, "invalid_due_date");
    await refused("alice", { borrower: "bob", terms: "x".repeat(1001) }, 400, "terms_too_long");
  });
  test("lending to yourself is refused", async () => {
    await refused("alice", { borrower: "alice" }, 400, "cannot_lend_to_self");
    await refused("alice", { borrower: " ALICE " }, 400, "cannot_lend_to_self");
  });
  test("lending to an admin, a pending player or a stranger is refused", async () => {
    await refused("alice", { borrower: "boss" }, 400, "borrower_is_admin");
    await refused("alice", { borrower: "newbie" }, 409, "borrower_not_active");
    await refused("alice", { borrower: "nobody" }, 404, "borrower_not_found");
  });
  test("an admin cannot offer, and signed-out requests get 401", async () => {
    const r = await offer(adminCookie, { borrower: "bob", principal: 10 });
    expect(r.status).toBe(403);
    expect(await error(r)).toBe("forbidden");
    expect((await env.request("/api/loans", { json: { borrower: "bob", principal: 10 } })).status).toBe(401);
  });
});

describe("signing", () => {
  test("typing the exact username moves the principal, freezes the contract and timestamps both signatures", async () => {
    const made = await newOffer("alice", "dave", { principal: 200, interestPercent: 10 });
    const [a0, d0] = [await balanceOf(p("alice")), await balanceOf(p("dave"))];
    clock = new Date("2026-03-10T12:30:00Z");
    const r = await act(p("dave"), made.id, "sign", { username: "dave" });
    expect(r.status).toBe(200);
    const signed = (await r.json()) as LoanDetail;
    expect(signed).toMatchObject({ status: "active", displayStatus: "active", totalOwed: 220, remaining: 220 });
    expect(signed.lenderSignedAt).toBe("2026-03-10T12:00:00.000Z");
    expect(signed.borrowerSignedAt).toBe("2026-03-10T12:30:00.000Z");
    expect(await balanceOf(p("alice"))).toBe(a0 - 200);
    expect(await balanceOf(p("dave"))).toBe(d0 + 200);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);

    const disbursed = (await auditKinds("chips.loan_disbursed")).find((e) => e.actor?.username === "dave" && (e.payload.entries as { amount: number }[]).some((x) => x.amount === 200));
    expect(disbursed?.payload.transactionKind).toBe("loan_disbursement");
    expect(await auditFor("loan.signed", made.id)).toHaveLength(1);
    clock = new Date("2026-03-10T12:00:00Z");
  });

  test("a different username, a different case or a sign by someone else is refused", async () => {
    const made = await newOffer("alice", "dave");
    for (const typed of ["Dave", "dav", "alice", ""]) {
      const r = await act(p("dave"), made.id, "sign", { username: typed });
      expect(r.status).toBe(400);
      expect(await error(r)).toBe("signature_mismatch");
    }
    const lender = await act(p("alice"), made.id, "sign", { username: "dave" });
    expect(lender.status).toBe(403);
    expect(await error(lender)).toBe("not_borrower");
    const third = await act(p("carol"), made.id, "sign", { username: "dave" });
    expect(third.status).toBe(403);
    expect((await view(p("dave"), made.id)).status).toBe("offered");
  });

  test("spaces around the typed name are forgiven", async () => {
    const made = await newOffer("alice", "dave", { principal: 1 });
    expect((await act(p("dave"), made.id, "sign", { username: "  dave " })).status).toBe(200);
  });

  test("an unknown contract is 404", async () => {
    expect((await act(p("dave"), crypto.randomUUID(), "sign", { username: "dave" })).status).toBe(404);
    expect((await act(p("dave"), "not-a-uuid", "sign", { username: "dave" })).status).toBe(404);
  });

  test("signing is refused when the lender can no longer cover the principal, and nothing changes", async () => {
    const made = await newOffer("frank", "dave", { principal: 9000 });
    // Frank spends down below 9,000 after offering.
    expect((await env.request("/api/transfers", { json: { kind: "transfer", to: "gus", amount: 2000 }, cookie: p("frank").cookie })).status).toBe(200);
    const [f0, d0] = [await balanceOf(p("frank")), await balanceOf(p("dave"))];
    const r = await act(p("dave"), made.id, "sign", { username: "dave" });
    expect(r.status).toBe(409);
    expect(await error(r)).toBe("lender_insufficient_balance");
    expect(await balanceOf(p("frank"))).toBe(f0);
    expect(await balanceOf(p("dave"))).toBe(d0);
    expect((await view(p("dave"), made.id)).status).toBe("offered");
    expect(await auditFor("loan.signed", made.id)).toHaveLength(0);
  });

  test("a frozen lender cannot fund, a frozen borrower cannot sign", async () => {
    const forLender = await newOffer("hana", "ivan");
    const forBorrower = await newOffer("hana", "judy");
    const freeze = (who: Player) => env.request(`/api/admin/accounts/${who.id}/freeze`, { json: { reason: "test" }, cookie: adminCookie });
    const unfreeze = (who: Player) => env.request(`/api/admin/accounts/${who.id}/unfreeze`, { json: { reason: "test" }, cookie: adminCookie });

    expect((await freeze(p("hana"))).status).toBe(200);
    const a = await act(p("ivan"), forLender.id, "sign", { username: "ivan" });
    expect(a.status).toBe(409);
    expect(await error(a)).toBe("lender_not_active");
    expect((await unfreeze(p("hana"))).status).toBe(200);

    expect((await freeze(p("judy"))).status).toBe(200);
    const b = await act(p("judy"), forBorrower.id, "sign", { username: "judy" });
    expect(b.status).toBe(403);
    expect(await error(b)).toBe("account_frozen");
    expect((await unfreeze(p("judy"))).status).toBe(200);

    // A frozen lender cannot offer either.
    expect((await freeze(p("hana"))).status).toBe(200);
    const c = await offer(p("hana"), { borrower: "ivan", principal: 5 });
    expect(c.status).toBe(403);
    expect(await error(c)).toBe("account_frozen");
    expect((await unfreeze(p("hana"))).status).toBe(200);
  });

  test("signing twice at once disburses exactly once", async () => {
    const made = await newOffer("alice", "kim", { principal: 300 });
    const [a0, k0] = [await balanceOf(p("alice")), await balanceOf(p("kim"))];
    const results = await Promise.all(Array.from({ length: 8 }, () => act(p("kim"), made.id, "sign", { username: "kim" })));
    const codes = results.map((r) => r.status).sort();
    expect(codes).toEqual([200, 409, 409, 409, 409, 409, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(await error(r)).toBe("not_offered");
    expect(await balanceOf(p("alice"))).toBe(a0 - 300);
    expect(await balanceOf(p("kim"))).toBe(k0 + 300);
    expect(await auditFor("loan.signed", made.id)).toHaveLength(1);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("a sign racing a cancel ends in exactly one outcome", async () => {
    const outcomes = { signed: 0, cancelled: 0 };
    for (let i = 0; i < 12; i++) {
      const made = await newOffer("alice", "leo", { principal: 10 });
      const [a0, l0] = [await balanceOf(p("alice")), await balanceOf(p("leo"))];
      const [signed, cancelled] = await Promise.all([
        act(p("leo"), made.id, "sign", { username: "leo" }),
        act(p("alice"), made.id, "cancel"),
      ]);
      const final = (await view(p("leo"), made.id)).status;
      if (signed.status === 200) {
        // The sign won: the cancel must have been refused and the chips moved once.
        expect(cancelled.status).toBe(409);
        expect(await error(cancelled)).toBe("not_offered");
        expect(final).toBe("active");
        expect(await balanceOf(p("leo"))).toBe(l0 + 10);
        expect(await balanceOf(p("alice"))).toBe(a0 - 10);
        outcomes.signed += 1;
      } else {
        expect(signed.status).toBe(409);
        expect(await error(signed)).toBe("not_offered");
        expect(cancelled.status).toBe(200);
        expect(final).toBe("cancelled");
        expect(await balanceOf(p("leo"))).toBe(l0);
        expect(await balanceOf(p("alice"))).toBe(a0);
        outcomes.cancelled += 1;
      }
    }
    expect(outcomes.signed + outcomes.cancelled).toBe(12);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});

describe("declining and cancelling", () => {
  test("the borrower declines; the lender is told; no chips move", async () => {
    const made = await newOffer("alice", "mia", { principal: 60 });
    const a0 = await balanceOf(p("alice"));
    const notAllowed = await act(p("alice"), made.id, "decline");
    expect(notAllowed.status).toBe(403);
    expect(await error(notAllowed)).toBe("not_borrower");
    const r = await act(p("mia"), made.id, "decline");
    expect(r.status).toBe(200);
    expect(((await r.json()) as LoanView).status).toBe("declined");
    expect(await balanceOf(p("alice"))).toBe(a0);
    expect(await auditFor("loan.declined", made.id)).toHaveLength(1);
    const again = await act(p("mia"), made.id, "sign", { username: "mia" });
    expect(again.status).toBe(409);
    expect(await error(again)).toBe("not_offered");
  });

  test("the lender cancels an unsigned offer, never a signed one", async () => {
    const made = await newOffer("alice", "mia");
    const other = await act(p("mia"), made.id, "cancel");
    expect(other.status).toBe(403);
    expect(await error(other)).toBe("not_lender");
    const r = await act(p("alice"), made.id, "cancel");
    expect(r.status).toBe(200);
    expect(((await r.json()) as LoanView).status).toBe("cancelled");
    expect(await auditFor("loan.cancelled", made.id)).toHaveLength(1);

    const live = await newActive("alice", "mia", { principal: 5 });
    const tooLate = await act(p("alice"), live.id, "cancel");
    expect(tooLate.status).toBe(409);
    expect(await error(tooLate)).toBe("not_offered");
    const tooLateDecline = await act(p("mia"), live.id, "decline");
    expect(tooLateDecline.status).toBe(409);
  });
});

describe("terms are frozen", () => {
  test("no route edits a contract", async () => {
    const made = await newOffer("alice", "mia");
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const r = await env.request(`/api/loans/${made.id}`, { method, json: { principal: 1 }, cookie: p("alice").cookie });
      expect([404, 405]).toContain(r.status);
    }
    const after = await view(p("alice"), made.id);
    expect(after).toMatchObject({ principal: 100, totalOwed: 100 });
  });

  test("the database rejects any change to the terms, signed or not", async () => {
    const offered = await newOffer("alice", "mia", { principal: 40, interestPercent: 10 });
    const active = await newActive("alice", "mia", { principal: 40, interestPercent: 10 });
    for (const id of [offered.id, active.id]) {
      for (const change of [
        "principal = 1",
        "total_owed = 1",
        "interest_percent = 0",
        "terms = 'changed'",
        "due_at = now()",
        "lender_id = borrower_id",
        "borrower_id = lender_id",
        "season_id = gen_random_uuid()",
        "lender_signed_at = now() + interval '1 day'",
      ]) {
        await expect((async () => sql(`update loans set ${change} where id = '${id}'`))()).rejects.toThrow();
      }
    }
    expect(await view(p("mia"), active.id)).toMatchObject({ principal: 40, interestPercent: 10, totalOwed: 44, terms: "" });
  });

  test("the database rejects a wrong rounding, a self loan and a deletion", async () => {
    const seasonId = await activeSeasonId();
    const aliceId = p("alice").id;
    const miaId = p("mia").id;
    const insert = (principal: number, percent: number, total: number, lender = aliceId, borrower = miaId) =>
      (async () =>
        sql(
          `insert into loans (season_id, lender_id, borrower_id, principal, interest_percent, total_owed) values ('${seasonId}', '${lender}', '${borrower}', ${principal}, ${percent}, ${total})`,
        ))();
    await expect(insert(33, 10, 36)).rejects.toThrow(); // rounded down
    await expect(insert(33, 10, 38)).rejects.toThrow();
    await expect(insert(10, 51, 16)).rejects.toThrow();
    await expect(insert(10, 0, 10, aliceId, aliceId)).rejects.toThrow();
    await expect(insert(33, 10, 37)).resolves.toBeDefined();
    const made = await newOffer("alice", "mia");
    await expect((async () => sql(`delete from loans where id = '${made.id}'`))()).rejects.toThrow();
  });

  test("status only moves forward, repayments only add up", async () => {
    const active = await newActive("alice", "mia", { principal: 40 });
    const closed = await newOffer("alice", "mia");
    await act(p("alice"), closed.id, "cancel");
    await expect((async () => sql(`update loans set status = 'offered' where id = '${active.id}'`))()).rejects.toThrow();
    await expect((async () => sql(`update loans set status = 'active', borrower_signed_at = now() where id = '${closed.id}'`))()).rejects.toThrow();
    await expect((async () => sql(`update loans set borrower_signed_at = now() where id = '${active.id}'`))()).rejects.toThrow();
    await expect((async () => sql(`update loans set repaid = 40, status = 'active' where id = '${active.id}'`))()).rejects.toThrow(); // full but still active
    expect((await act(p("mia"), active.id, "repay", { amount: 10 })).status).toBe(200);
    await expect((async () => sql(`update loans set repaid = 5 where id = '${active.id}'`))()).rejects.toThrow();
  });

  test("repayment rows cannot be edited or deleted", async () => {
    const active = await newActive("alice", "mia", { principal: 40 });
    expect((await act(p("mia"), active.id, "repay", { amount: 10 })).status).toBe(200);
    await expect((async () => sql(`update loan_repayments set amount = 1 where loan_id = '${active.id}'`))()).rejects.toThrow();
    await expect((async () => sql(`delete from loan_repayments where loan_id = '${active.id}'`))()).rejects.toThrow();
    await expect((async () => sql(`truncate loan_repayments`))()).rejects.toThrow();
  });
});

describe("repayment", () => {
  test("partial payments move chips, shrink what remains and keep a history", async () => {
    const loan = await newActive("alice", "bob", { principal: 100, interestPercent: 10 }); // owes 110
    const [a0, b0] = [await balanceOf(p("alice")), await balanceOf(p("bob"))];
    clock = new Date("2026-03-11T09:00:00Z");
    const r = await act(p("bob"), loan.id, "repay", { amount: 40 });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { loan: LoanDetail; amount: number; balance: number; completed: boolean };
    expect(body).toMatchObject({ amount: 40, balance: b0 - 40, completed: false });
    expect(body.loan).toMatchObject({ repaid: 40, remaining: 70, status: "active" });
    expect(await balanceOf(p("alice"))).toBe(a0 + 40);

    clock = new Date("2026-03-12T09:00:00Z");
    expect((await act(p("bob"), loan.id, "repay", { amount: 30 })).status).toBe(200);
    const detail = await view(p("carol"), loan.id); // anyone can read it
    expect(detail).toMatchObject({ repaid: 70, remaining: 40, status: "active" });
    expect(detail.repayments.map((x) => [x.amount, x.at])).toEqual([
      [40, "2026-03-11T09:00:00.000Z"],
      [30, "2026-03-12T09:00:00.000Z"],
    ]);
    const entries = (await auditKinds("chips.loan_repaid")).filter((e) => e.actor?.username === "bob");
    expect(entries.length).toBeGreaterThanOrEqual(2);
    clock = new Date("2026-03-10T12:00:00Z");
  });

  test("more than what remains is refused, nothing moves", async () => {
    const loan = await newActive("alice", "bob", { principal: 100 });
    await act(p("bob"), loan.id, "repay", { amount: 60 });
    const b0 = await balanceOf(p("bob"));
    const r = await act(p("bob"), loan.id, "repay", { amount: 41 });
    expect(r.status).toBe(409);
    expect(await error(r)).toBe("exceeds_remaining");
    expect(await balanceOf(p("bob"))).toBe(b0);
    expect((await view(p("bob"), loan.id)).remaining).toBe(40);
  });

  test("bad amounts are refused", async () => {
    const loan = await newActive("alice", "bob", { principal: 100 });
    for (const amount of [0, -5, 1.5, "10", null]) {
      const r = await act(p("bob"), loan.id, "repay", { amount });
      expect(r.status).toBe(400);
      expect(await error(r)).toBe("invalid_amount");
    }
  });

  test("paying exactly what remains marks it repaid, and a repaid loan takes no more", async () => {
    const loan = await newActive("alice", "bob", { principal: 33, interestPercent: 10 }); // owes 37
    const r = await act(p("bob"), loan.id, "repay", { amount: 37 });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { loan: LoanDetail; completed: boolean };
    expect(body.completed).toBe(true);
    expect(body.loan).toMatchObject({ status: "repaid", displayStatus: "repaid", remaining: 0, repaid: 37 });
    expect(body.loan.closedAt).not.toBeNull();
    expect(await auditFor("loan.repaid", loan.id)).toHaveLength(1);
    const more = await act(p("bob"), loan.id, "repay", { amount: 1 });
    expect(more.status).toBe(409);
    expect(await error(more)).toBe("loan_not_active");
  });

  test("only the borrower repays, and only an active loan", async () => {
    const loan = await newActive("alice", "bob", { principal: 10 });
    const lender = await act(p("alice"), loan.id, "repay", { amount: 5 });
    expect(lender.status).toBe(403);
    expect(await error(lender)).toBe("not_borrower");
    const offered = await newOffer("alice", "bob");
    const r = await act(p("bob"), offered.id, "repay", { amount: 5 });
    expect(r.status).toBe(409);
    expect(await error(r)).toBe("loan_not_active");
  });

  test("a borrower without the chips cannot pay, a frozen one cannot either", async () => {
    const loan = await newActive("alice", "carol", { principal: 100 });
    // Carol gives away everything.
    const balance = await balanceOf(p("carol"));
    expect((await env.request("/api/transfers", { json: { kind: "transfer", to: "gus", amount: balance }, cookie: p("carol").cookie })).status).toBe(200);
    const broke = await act(p("carol"), loan.id, "repay", { amount: 10 });
    expect(broke.status).toBe(409);
    expect(await error(broke)).toBe("insufficient_balance");
    expect((await view(p("carol"), loan.id)).repaid).toBe(0);

    expect((await env.request("/api/transfers", { json: { kind: "transfer", to: "carol", amount: 50 }, cookie: p("gus").cookie })).status).toBe(200);
    expect((await env.request(`/api/admin/accounts/${p("carol").id}/freeze`, { json: { reason: "test" }, cookie: adminCookie })).status).toBe(200);
    const frozen = await act(p("carol"), loan.id, "repay", { amount: 10 });
    expect(frozen.status).toBe(403);
    expect(await error(frozen)).toBe("account_frozen");
    expect((await env.request(`/api/admin/accounts/${p("carol").id}/unfreeze`, { json: { reason: "test" }, cookie: adminCookie })).status).toBe(200);
  });

  test("simultaneous repayments never overpay", async () => {
    const loan = await newActive("alice", "dave", { principal: 100 });
    const results = await Promise.all(Array.from({ length: 12 }, () => act(p("dave"), loan.id, "repay", { amount: 20 })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(5);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
      expect(["exceeds_remaining", "loan_not_active"]).toContain(await error(r));
    }
    expect(await view(p("dave"), loan.id)).toMatchObject({ status: "repaid", repaid: 100, remaining: 0 });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});

describe("overdue is derived", () => {
  test("shows on the contract and in my loans once the due date passes, and clears on full repayment", async () => {
    const loan = await newActive("alice", "erin", { principal: 50, dueAt: "2026-03-20T00:00:00Z" });
    expect(loan.displayStatus).toBe("active");

    clock = new Date("2026-03-20T00:00:01Z");
    const late = await view(p("carol"), loan.id);
    expect(late).toMatchObject({ status: "active", displayStatus: "overdue", overdue: true });
    const mine = (await (await env.request("/api/loans/mine", { cookie: p("erin").cookie })).json()) as { lent: LoanView[]; borrowed: LoanView[] };
    expect(mine.borrowed.find((l) => l.id === loan.id)?.overdue).toBe(true);
    const theirs = (await (await env.request("/api/loans/mine", { cookie: p("alice").cookie })).json()) as { lent: LoanView[] };
    expect(theirs.lent.find((l) => l.id === loan.id)?.displayStatus).toBe("overdue");
    const all = (await (await env.request("/api/loans", { cookie: p("dave").cookie })).json()) as { loans: LoanView[] };
    expect(all.loans.find((l) => l.id === loan.id)?.overdue).toBe(true);

    // The stored status never changed: no job flipped it.
    const [row] = await env.db.select().from(loans).where(eq(loans.id, loan.id));
    expect(row?.status).toBe("active");

    // Partial payment keeps it overdue; nothing was collected automatically.
    const b0 = await balanceOf(p("erin"));
    expect((await act(p("erin"), loan.id, "repay", { amount: 10 })).status).toBe(200);
    expect(await balanceOf(p("erin"))).toBe(b0 - 10);
    expect((await view(p("erin"), loan.id)).overdue).toBe(true);

    // Full repayment clears it.
    const paid = (await (await act(p("erin"), loan.id, "repay", { amount: 40 })).json()) as { loan: LoanDetail };
    expect(paid.loan).toMatchObject({ status: "repaid", displayStatus: "repaid", overdue: false });

    // Rewinding the clock un-overdues an unpaid one: it is only a function of the clock.
    const other = await newActive("alice", "erin", { principal: 5, dueAt: "2026-03-25T00:00:00Z" });
    clock = new Date("2026-03-26T00:00:00Z");
    expect((await view(p("erin"), other.id)).overdue).toBe(true);
    clock = new Date("2026-03-24T00:00:00Z");
    expect((await view(p("erin"), other.id)).overdue).toBe(false);
    clock = new Date("2026-03-10T12:00:00Z");
  });
});

describe("viewing", () => {
  test("any approved account can read any contract; pending and signed-out cannot", async () => {
    const loan = await newOffer("alice", "bob");
    expect((await view(p("hana"), loan.id)).id).toBe(loan.id);
    expect((await env.request(`/api/loans/${loan.id}`, { cookie: adminCookie })).status).toBe(200);
    expect((await env.request(`/api/loans/${loan.id}`)).status).toBe(401);
    const { cookie } = await env.login("newbie", PASSWORD, nextIp());
    const pending = await env.request(`/api/loans/${loan.id}`, { cookie: cookie! });
    expect(pending.status).toBe(403);
    expect((await env.request(`/api/loans/${crypto.randomUUID()}`, { cookie: p("hana").cookie })).status).toBe(404);
  });

  test("my loans lists what I lent and what I borrowed", async () => {
    const lent = await newOffer("judy", "ivan");
    const borrowed = await newOffer("ivan", "judy");
    const mine = (await (await env.request("/api/loans/mine", { cookie: p("judy").cookie })).json()) as { lent: LoanView[]; borrowed: LoanView[] };
    expect(mine.lent.map((l) => l.id)).toContain(lent.id);
    expect(mine.lent.map((l) => l.id)).not.toContain(borrowed.id);
    expect(mine.borrowed.map((l) => l.id)).toContain(borrowed.id);
    expect(mine.borrowed.map((l) => l.id)).not.toContain(lent.id);
    expect(mine.lent.every((l) => l.lender === "judy") && mine.borrowed.every((l) => l.borrower === "judy")).toBe(true);
    const admin = (await (await env.request("/api/loans/mine", { cookie: adminCookie })).json()) as { lent: LoanView[]; borrowed: LoanView[] };
    expect(admin).toEqual({ lent: [], borrowed: [] });
  });
});

describe("live notifications", () => {
  const isNotification = (e: LiveEvent): e is Extract<LiveEvent, { type: "notification" }> => e.type === "notification";
  /** A notification of this kind about this loan (outbox rows from earlier tests may still arrive). */
  const kindIs = (kind: string, loanId: string) => (e: LiveEvent): e is Extract<LiveEvent, { type: "notification" }> =>
    isNotification(e) && e.notification.kind === kind && (e.notification.data as { loanId?: string }).loanId === loanId;

  test("the borrower hears of the offer; the lender of signing, repayment, repaid and declining", async () => {
    const bob = env.openLive(p("bob").cookie);
    const alice = env.openLive(p("alice").cookie);
    expect(await Promise.all([bob.ready, alice.ready])).toEqual(["open", "open"]);

    const made = await newOffer("alice", "bob", { principal: 20, interestPercent: 50 });
    const offered = await bob.waitFor(kindIs("loan.offered", made.id));
    expect(offered.notification.data).toMatchObject({ from: "alice", loanId: made.id, principal: 20, totalOwed: 30 });

    await act(p("bob"), made.id, "sign", { username: "bob" });
    expect((await alice.waitFor(kindIs("loan.signed", made.id))).notification.data).toMatchObject({ from: "bob", loanId: made.id });

    await act(p("bob"), made.id, "repay", { amount: 10 });
    expect((await alice.waitFor(kindIs("loan.repayment", made.id))).notification.data).toMatchObject({ amount: 10, remaining: 20 });

    await act(p("bob"), made.id, "repay", { amount: 20 });
    expect((await alice.waitFor(kindIs("loan.repaid", made.id))).notification.data).toMatchObject({ from: "bob", loanId: made.id });

    const second = await newOffer("alice", "bob", { principal: 5 });
    await act(p("bob"), second.id, "decline");
    expect((await alice.waitFor(kindIs("loan.declined", second.id))).notification.data).toMatchObject({ from: "bob", loanId: second.id });
    bob.close();
    alice.close();
  });

  test("a refused action notifies nobody", async () => {
    const before = (await env.db.select().from(notifications)).length;
    const r = await offer(p("alice"), { borrower: "bob", principal: 10, interestPercent: 99 });
    expect(r.status).toBe(400);
    expect((await env.db.select().from(notifications)).length).toBe(before);
  });
});

describe("season end (for #12)", () => {
  test("cancels offered, writes off active and overdue, leaves closed loans, and is idempotent", async () => {
    const offered = await newOffer("leo", "mia", { principal: 10 });
    const active = await newActive("leo", "mia", { principal: 50, interestPercent: 10 });
    await act(p("mia"), active.id, "repay", { amount: 5 });
    const overdue = await newActive("leo", "mia", { principal: 20, dueAt: "2026-03-15T00:00:00Z" });
    clock = new Date("2026-03-16T00:00:00Z");
    const repaid = await newActive("leo", "mia", { principal: 5 });
    await act(p("mia"), repaid.id, "repay", { amount: 5 });
    const declined = await newOffer("leo", "mia", { principal: 5 });
    await act(p("mia"), declined.id, "decline");

    const seasonId = await activeSeasonId();
    const adminId = await idOf("boss");
    const before = await balanceOf(p("mia"));
    const result = await env.db.transaction((tx) => closeSeasonLoans(tx, { seasonId, adminId, now: clock }));
    expect(result.cancelled).toBeGreaterThanOrEqual(1);
    expect(result.writtenOff).toBeGreaterThanOrEqual(2);

    expect((await view(p("mia"), offered.id)).status).toBe("cancelled");
    expect(await view(p("mia"), active.id)).toMatchObject({ status: "written_off", displayStatus: "written_off", repaid: 5, remaining: 50 });
    expect((await view(p("mia"), overdue.id)).status).toBe("written_off");
    expect((await view(p("mia"), repaid.id)).status).toBe("repaid");
    expect((await view(p("mia"), declined.id)).status).toBe("declined");
    expect(await balanceOf(p("mia"))).toBe(before); // no chips move: the season reset burns balances

    const [event] = await auditFor("loan.written_off", active.id);
    expect(event).toMatchObject({ actor: { username: "boss" }, subject: { username: "mia" } });
    expect(event?.payload.remaining).toBe(50);
    expect(await auditFor("loan.cancelled", offered.id)).toHaveLength(1);

    const again = await env.db.transaction((tx) => closeSeasonLoans(tx, { seasonId, adminId, now: clock }));
    expect(again).toEqual({ cancelled: 0, writtenOff: 0, writtenOffRemaining: 0 });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });
});
