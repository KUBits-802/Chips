import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { move, type LedgerAccount } from "@chips/core";
import { accounts, seasons } from "../src/db/schema.ts";
import { findLedgerDiscrepancies, postTransaction } from "../src/ledger.ts";
import { createTestEnv, type TestEnv } from "./harness.ts";

let env: TestEnv;
let adminCookie: string;
let adminId: string;
let n = 0;
const nextIp = () => `10.7.${Math.floor(++n / 250)}.${n % 250}`;
const PASSWORD = "a decent password";
const STARTING = 1000;

beforeAll(async () => {
  env = await createTestEnv();
  adminCookie = await env.loginAsAdmin();
  adminId = await idOf("admin");
});
afterAll(() => env.dispose());

const idOf = async (username: string): Promise<string> => {
  const [row] = await env.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.username, username));
  return row!.id;
};

const seedPlayer = async (username: string, status: "active" | "frozen" | "pending" = "active") => {
  await env.seedAccount({ username, password: PASSWORD, role: "player", status });
  const { cookie } = await env.login(username, PASSWORD, nextIp());
  return { id: await idOf(username), cookie: cookie! };
};

const player = (id: string): LedgerAccount => ({ kind: "player", id });
const post = (path: string, json: unknown, cookie = adminCookie) => env.request(path, { json, cookie });
const grant = (playerId: string, amount: unknown, reason: unknown = "because") =>
  post("/api/admin/chips/grant", { playerId, amount, reason });
const remove = (playerId: string, amount: unknown, reason: unknown = "because") =>
  post("/api/admin/chips/remove", { playerId, amount, reason });
const reverse = (transactionId: string, reason: unknown = "mistake", cookie = adminCookie) =>
  post(`/api/admin/transactions/${transactionId}/reverse`, { reason }, cookie);

const balanceOf = async (cookie: string): Promise<number> => {
  const response = await env.request("/api/ledger/balance", { cookie });
  return ((await response.json()) as { balance: number }).balance;
};

type AuditEvent = {
  kind: string;
  actor: { username: string } | null;
  subject: { username: string } | null;
  reason: string | null;
  payload: Record<string, unknown>;
};
const audit = async (query: string): Promise<AuditEvent[]> => {
  const response = await env.request(`/api/audit?${query}`, { cookie: adminCookie });
  return ((await response.json()) as { events: AuditEvent[] }).events;
};

type TxView = {
  id: string;
  kind: string;
  actor: string;
  reason: string | null;
  reverses: string | null;
  reversedBy: string | null;
  reversible: boolean;
  entries: { account: string; label: string; amount: number }[];
};
const transactions = async (query = ""): Promise<{ transactions: TxView[]; nextBefore: number | null }> => {
  const response = await env.request(`/api/admin/transactions${query}`, { cookie: adminCookie });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ transactions: TxView[]; nextBefore: number | null }>;
};

/** Post a Transaction the way later tickets will (setup only; assertions go through HTTP). */
const transfer = async (from: string, to: string, amount: number) => {
  const posted = await postTransaction(env.db, { kind: "transfer", actorId: from, entries: move(player(from), player(to), amount) });
  if (!posted.ok) throw new Error(`setup transfer failed: ${posted.error.kind}`);
  return posted.value.id;
};

// Players exist before the season starts so each gets the starting balance.
let alice: { id: string; cookie: string };
let bob: { id: string; cookie: string };
let carol: { id: string; cookie: string };
let dave: { id: string; cookie: string };
let pending: { id: string; cookie: string };

describe("no season", () => {
  test("grants and reversals are refused while no season is running", async () => {
    alice = await seedPlayer("alice");
    bob = await seedPlayer("bob");
    carol = await seedPlayer("carol");
    dave = await seedPlayer("dave", "frozen");
    pending = await seedPlayer("newcomer", "pending");
    const response = await grant(alice.id, 10);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "no_active_season" });
  });

  test("start the season", async () => {
    const response = await post("/api/admin/seasons/start", { reason: "kick off", startingBalance: STARTING });
    expect(response.status).toBe(200);
  });
});

describe("access", () => {
  test("only active admins may use the endpoints; players get 403 and anonymous callers 401", async () => {
    const someTx = await transfer(alice.id, bob.id, 1);
    const calls: [string, unknown?][] = [
      ["/api/admin/players"],
      ["/api/admin/transactions"],
      ["/api/admin/chips/grant", { playerId: alice.id, amount: 5, reason: "x" }],
      ["/api/admin/chips/remove", { playerId: alice.id, amount: 5, reason: "x" }],
      [`/api/admin/transactions/${someTx}/reverse`, { reason: "x" }],
    ];
    for (const [path, json] of calls) {
      for (const who of [alice.cookie, dave.cookie, pending.cookie]) {
        const r = await env.request(path, { cookie: who, ...(json ? { json } : {}) });
        expect(r.status).toBe(403);
      }
      expect((await env.request(path, json ? { json } : {})).status).toBe(401);
    }
    expect(await balanceOf(alice.cookie)).toBe(STARTING - 1);
    expect((await transactions()).transactions.some((t) => t.reverses !== null)).toBe(false);
  });
});

describe("grant", () => {
  test("adds chips from mint, appears in the history and names the admin and the reason in the audit log", async () => {
    const before = await balanceOf(carol.cookie);
    const response = await grant(carol.id, 250, "won the raffle");
    expect(response.status).toBe(200);
    expect(await balanceOf(carol.cookie)).toBe(before + 250);

    const history = (await (await env.request("/api/ledger/history?limit=1", { cookie: carol.cookie })).json()) as {
      entries: { kind: string; amount: number; counterparties: string[]; reason: string | null }[];
    };
    expect(history.entries[0]).toMatchObject({ kind: "admin_grant", amount: 250, counterparties: ["mint"], reason: "won the raffle" });

    const [event] = await audit("kind=chips.granted&player=carol");
    expect(event).toMatchObject({ actor: { username: "admin" }, subject: { username: "carol" }, reason: "won the raffle" });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("a frozen player can still be granted chips", async () => {
    expect((await grant(dave.id, 5, "sorry")).status).toBe(200);
    expect(await balanceOf(dave.cookie)).toBe(5);
  });

  test("a reason is required and nothing is written without one", async () => {
    const before = await balanceOf(alice.cookie);
    for (const reason of ["", "   "]) {
      const r = await grant(alice.id, 10, reason);
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: "reason_required" });
    }
    expect((await post("/api/admin/chips/grant", { playerId: alice.id, amount: 10 })).status).toBe(422);
    expect(await balanceOf(alice.cookie)).toBe(before);
  });

  test("amounts must be positive whole numbers", async () => {
    for (const amount of [0, -5, 1.5, 1e13]) {
      const r = await grant(alice.id, amount);
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: "invalid_amount" });
    }
  });
});

describe("removal", () => {
  test("takes chips into burn and is audited", async () => {
    const before = await balanceOf(bob.cookie);
    expect((await remove(bob.id, 40, "house rule")).status).toBe(200);
    expect(await balanceOf(bob.cookie)).toBe(before - 40);
    const [event] = await audit("kind=chips.removed&player=bob");
    expect(event).toMatchObject({ actor: { username: "admin" }, subject: { username: "bob" }, reason: "house rule" });
    const [tx] = (await transactions()).transactions;
    expect(tx).toMatchObject({ kind: "admin_removal", reason: "house rule" });
    expect(tx!.entries.map((e) => e.account).sort()).toEqual(["bob", "burn"]);
  });

  test("removing more than the balance is refused and changes nothing", async () => {
    const before = await balanceOf(bob.cookie);
    const r = await remove(bob.id, before + 1);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "would_go_negative" });
    expect(await balanceOf(bob.cookie)).toBe(before);
  });

  test("removing exactly the whole balance leaves zero", async () => {
    const eve = await seedPlayer("eve");
    await grant(eve.id, 7);
    const total = await balanceOf(eve.cookie);
    expect((await remove(eve.id, total)).status).toBe(200);
    expect(await balanceOf(eve.cookie)).toBe(0);
  });

  test("a reason is required", async () => {
    const r = await remove(bob.id, 1, " ");
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "reason_required" });
  });
});

describe("targets", () => {
  test("admins, system accounts and unknown ids cannot be targeted", async () => {
    const other = await post("/api/admin/admins", { username: "second_admin", password: PASSWORD, reason: "help" });
    const otherId = ((await other.json()) as { id: string }).id;
    for (const target of [adminId, otherId, "mint", "burn", "escrow", "not-an-id", "00000000-0000-4000-8000-000000000000"]) {
      for (const call of [grant, remove]) {
        const r = await call(target, 5);
        expect(r.status).toBe(404);
        expect(await r.json()).toEqual({ error: "not_found" });
      }
    }
    expect(await env.request("/api/ledger/balance", { cookie: adminCookie }).then((r) => r.json())).toMatchObject({ balance: null });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("a player who is not approved yet cannot be targeted", async () => {
    for (const call of [grant, remove]) {
      const r = await call(pending.id, 5);
      expect(r.status).toBe(409);
      expect(await r.json()).toEqual({ error: "not_approved" });
    }
  });
});

describe("reversal", () => {
  test("a transfer is undone by a new reversal that references it, and the original stays", async () => {
    const a = await balanceOf(alice.cookie);
    const b = await balanceOf(bob.cookie);
    const original = await transfer(alice.id, bob.id, 100);
    expect(await balanceOf(bob.cookie)).toBe(b + 100);

    const r = await reverse(original, "sent to the wrong person");
    expect(r.status).toBe(200);
    const { transactionId } = (await r.json()) as { transactionId: string };
    expect(await balanceOf(alice.cookie)).toBe(a);
    expect(await balanceOf(bob.cookie)).toBe(b);

    const list = (await transactions()).transactions;
    const originalView = list.find((t) => t.id === original)!;
    const reversal = list.find((t) => t.id === transactionId)!;
    expect(originalView.kind).toBe("transfer");
    expect(originalView.reversedBy).toBe(transactionId);
    expect(originalView.reversible).toBe(false);
    expect(originalView.entries.map((e) => e.amount)).toEqual([-100, 100]);
    expect(reversal).toMatchObject({ kind: "reversal", reverses: original, actor: "admin", reason: "sent to the wrong person" });
    expect(reversal.entries.map((e) => e.amount)).toEqual([100, -100]);

    const [event] = await audit("kind=chips.reversed&player=alice");
    expect(event).toMatchObject({ actor: { username: "admin" }, reason: "sent to the wrong person" });
    expect(event!.payload).toMatchObject({ reverses: original });
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("reversing the same transaction twice is refused, also when two admins race", async () => {
    const original = await transfer(alice.id, bob.id, 10);
    const first = await reverse(original);
    expect(first.status).toBe(200);
    const second = await reverse(original);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "already_reversed" });

    const a = await balanceOf(alice.cookie);
    const b = await balanceOf(bob.cookie);
    const racing = await transfer(alice.id, bob.id, 11);
    const results = await Promise.all([reverse(racing), reverse(racing), reverse(racing)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await balanceOf(alice.cookie)).toBe(a);
    expect(await balanceOf(bob.cookie)).toBe(b);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("a reason is required", async () => {
    const original = await transfer(alice.id, bob.id, 3);
    const r = await reverse(original, "  ");
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "reason_required" });
    expect((await transactions()).transactions.find((t) => t.id === original)!.reversedBy).toBeNull();
  });

  test("a reversal that would push a balance below 0 is refused and nothing changes", async () => {
    const x = await seedPlayer("poor_x");
    const y = await seedPlayer("poor_y");
    // Seeded after the season started: they hold 0, so give x something to send.
    await grant(x.id, 50);
    const original = await transfer(x.id, y.id, 50);
    await transfer(y.id, carol.id, 50); // y spent it
    const r = await reverse(original);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "would_go_negative" });
    expect(await balanceOf(y.cookie)).toBe(0);
    expect(await balanceOf(x.cookie)).toBe(0);
    expect((await transactions()).transactions.find((t) => t.id === original)!.reversedBy).toBeNull();
  });

  test("grants and removals can be reversed: the opposite entries come from the stored ones", async () => {
    const g = await seedPlayer("grantee");
    const grantResponse = await grant(g.id, 80, "oops");
    expect(grantResponse.status).toBe(200);
    const grantTx = (await transactions()).transactions.find((t) => t.kind === "admin_grant" && t.entries.some((e) => e.account === "grantee"))!;
    expect((await reverse(grantTx.id)).status).toBe(200);
    expect(await balanceOf(g.cookie)).toBe(0);

    await grant(g.id, 30);
    await remove(g.id, 30);
    const removalTx = (await transactions()).transactions.find((t) => t.kind === "admin_removal" && t.entries.some((e) => e.account === "grantee"))!;
    expect((await reverse(removalTx.id)).status).toBe(200);
    expect(await balanceOf(g.cookie)).toBe(30);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("any kind works, including one that touches several accounts and escrow", async () => {
    const w = await seedPlayer("winner");
    const l = await seedPlayer("loser");
    // A challenge-style prize paid from mint.
    await grant(l.id, 40);
    const posted = await postTransaction(env.db, {
      kind: "challenge_prize",
      actorId: adminId,
      entries: move({ kind: "mint" }, player(w.id), 100),
    });
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    expect(await balanceOf(w.cookie)).toBe(100);
    expect((await reverse(posted.value.id)).status).toBe(200);
    expect(await balanceOf(w.cookie)).toBe(0);

    // Escrow entries are reversed too.
    const fee = await postTransaction(env.db, {
      kind: "challenge_entry",
      actorId: l.id,
      entries: move(player(l.id), { kind: "escrow" }, 25),
    });
    expect(fee.ok).toBe(true);
    if (!fee.ok) return;
    expect(await balanceOf(l.cookie)).toBe(15);
    expect((await reverse(fee.value.id)).status).toBe(200);
    expect(await balanceOf(l.cookie)).toBe(40);
    expect(await findLedgerDiscrepancies(env.db)).toEqual([]);
  });

  test("a reversal can itself be reversed once, which re-applies the original", async () => {
    const original = await transfer(alice.id, bob.id, 5);
    const a = await balanceOf(alice.cookie);
    const first = (await (await reverse(original)).json()) as { transactionId: string };
    const second = await reverse(first.transactionId, "undo the undo");
    expect(second.status).toBe(200);
    expect(await balanceOf(alice.cookie)).toBe(a);
    expect((await reverse(first.transactionId)).status).toBe(409);
  });

  test("unknown transactions are 404", async () => {
    for (const id of ["not-a-uuid", "00000000-0000-4000-8000-000000000000"]) {
      const r = await reverse(id);
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: "not_found" });
    }
  });

  test("listing pages through newest first", async () => {
    const page = await transactions("?limit=2");
    expect(page.transactions.length).toBe(2);
    expect(page.nextBefore).not.toBeNull();
    const next = await transactions(`?limit=2&before=${page.nextBefore}`);
    expect(next.transactions.some((t) => page.transactions.some((p) => p.id === t.id))).toBe(false);
  });

  test("a transaction from a season that ended cannot be reversed in the new season", async () => {
    const original = await transfer(alice.id, bob.id, 2);
    await env.db.update(seasons).set({ status: "ended", endedAt: new Date() }).where(eq(seasons.status, "active"));
    const noSeason = await reverse(original);
    expect(noSeason.status).toBe(409);
    expect(await noSeason.json()).toEqual({ error: "no_active_season" });
    expect((await post("/api/admin/seasons/start", { reason: "season two" })).status).toBe(200);
    const r = await reverse(original);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "season_ended" });
  });
});

describe("players list", () => {
  test("gives admins every player with a balance, and no admin accounts", async () => {
    const response = await env.request("/api/admin/players", { cookie: adminCookie });
    expect(response.status).toBe(200);
    const list = (await response.json()) as { id: string; username: string; status: string; balance: number }[];
    expect(list.map((p) => p.username)).toContain("alice");
    expect(list.map((p) => p.username)).not.toContain("admin");
    expect(list.map((p) => p.username)).not.toContain("newcomer");
    expect(list.find((p) => p.username === "dave")).toMatchObject({ status: "frozen" });
  });
});
