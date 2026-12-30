import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, verifyDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { parseMoneyImport } from "../../../products/money/money-import-domain.js";
import { postgresMoneyRepository } from "../../../products/money/money-repository.js";

const url = process.env.TEST_DATABASE_URL;
const enabled = url && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test";
if (enabled && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("Expected loopback PostgreSQL");
const sql = enabled ? postgres(url, { max: 1 }) : undefined as never;

beforeAll(async () => {
  if (!enabled) return;
  await verifyDisposableDatabase({
    readRelationKind: async () => (await sql`select relkind from pg_class where oid = to_regclass('public.tools_runtime_test_sentinel')`)[0]?.relkind,
    readValue: async () => (await sql`select sentinel_value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.sentinel_value
  });
});
afterAll(async () => { await sql?.end(); });

function statement(csv: string) {
  const bytes = Buffer.from(csv);
  return { ...parseMoneyImport(bytes), bytes: bytes.length, filename: "statement.csv", actor: "test" };
}

describe.skipIf(!enabled)("overlapping balance statements", () => {
  it.each([0, 1])("retains the shared observation after removing file %i", async (index) => {
    const subject = crypto.randomUUID();
    const owner = postgresMoneyRepository(sql).owner(subject);
    const january = "Date,Account,Value,Role,Currency\n2026-01-31,Cash,100,cash,EUR";
    const files = [statement(january), statement(january + "\n2026-02-28,Cash,200,cash,EUR")];
    const receipts = [await owner.commitImport(files[0]!), await owner.commitImport(files[1]!)];
    const balances = async () => (await sql`select value_minor::int as value from tools.money_balance_snapshots
      where owner_subject = ${subject} order by snapshot_date`).map((row) => row.value);
    await owner.deleteImport(receipts[index]!.id);
    const expected = index === 0 ? [10000, 20000] : [10000];
    expect(await balances()).toEqual(expected);
    expect((await owner.commitImport(files[1 - index]!)).replay).toBe(true);
    expect(await balances()).toEqual(expected);
    await owner.deleteImport(receipts[1 - index]!.id);
    expect(await balances()).toEqual([]);
  });

  const CASH = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
  const SAVINGS = "Date,Description,Gross Interest Rate Earned,Money in,Money out,Balance";
  const cash = (time: string, amount: number, balance: number, { product = "Current", state = "COMPLETED", day = "2026-01-31" } = {}) =>
    `Topup,${product},${day} ${time},${state === "PENDING" ? "" : `${day} ${time}`},Example ${time},${amount}.00,0.00,EUR,${state},${balance}.00`;
  const saving = (amount: number, balance: number, day = "31 Jan 2026") =>
    `${day},${amount > 0 ? "Deposit to" : "Withdrawal from"} 'Instant Access Savings',,${amount > 0 ? `€${amount}.00` : ""},${amount < 0 ? `€${-amount}.00` : ""},€${balance}.00`;
  const file = (...lines: string[]) => statement(lines.join("\n"));

  function ledger() {
    const subject = crypto.randomUUID();
    const owner = postgresMoneyRepository(sql).owner(subject);
    return {
      owner, subject,
      add: async (...lines: string[]) => (await owner.commitImport(file(...lines))).id,
      balances: async () => (await sql<{ account: string; day: string; value: number }[]>`select a.display_name account, s.snapshot_date::text as day, s.value_minor::int as value
        from tools.money_balance_snapshots s join tools.money_accounts a on a.id = s.account_id
        where s.owner_subject = ${subject} order by a.display_name, s.snapshot_date, s.origin`).map((row) => [row.account, row.day, row.value / 100])
    };
  }

  it("brings back the older balance of the same day when the newer statement goes", async () => {
    const { owner, add, balances } = ledger();
    const older = [CASH, cash("10:00:00", 100, 100)];
    await add(...older);
    const newer = await add(CASH, cash("10:00:00", 100, 100), cash("15:00:00", 50, 150));
    expect(await balances()).toEqual([["Revolut Current", "2026-01-31", 150]]);
    await owner.deleteImport(newer);
    expect(await balances()).toEqual([["Revolut Current", "2026-01-31", 100]]);
    expect((await owner.commitImport(file(...older))).replay).toBe(true);
    expect(await balances()).toEqual([["Revolut Current", "2026-01-31", 100]]);
  });

  it("keeps the newer balance of the same day when the older statement goes", async () => {
    const { owner, add, balances } = ledger();
    const older = await add(CASH, cash("10:00:00", 100, 100));
    const newer = await add(CASH, cash("10:00:00", 100, 100), cash("15:00:00", 50, 150));
    await owner.deleteImport(older);
    expect(await balances()).toEqual([["Revolut Current", "2026-01-31", 150]]);
    await owner.deleteImport(newer);
    expect(await balances()).toEqual([]);
  });

  it.each([[[2, 1, 0], [120, 100]], [[1, 2, 0], [150, 100]], [[0, 2, 1], [150, 120]]])("steps back through three statements of one day, deleted in order %j", async (order, expected) => {
    const { owner, add, balances } = ledger();
    const ids = [await add(CASH, cash("10:00:00", 100, 100)), await add(CASH, cash("12:01:00", 20, 120)), await add(CASH, cash("15:00:00", 30, 150))];
    const seen: unknown[] = [];
    for (const index of order) { await owner.deleteImport(ids[index]!); seen.push((await balances())[0]?.[2]); }
    expect(seen).toEqual([...expected, undefined]);
  });

  it("never restores the balance of a pending or reverted transaction", async () => {
    const { owner, add, balances } = ledger();
    await add(CASH, cash("10:00:00", 100, 100), cash("11:00:00", 900, 900, { state: "REVERTED" }), cash("12:00:00", 800, 800, { state: "PENDING" }));
    const newer = await add(CASH, cash("11:00:00", 900, 900, { state: "REVERTED" }), cash("15:00:00", 50, 150));
    await owner.deleteImport(newer);
    expect(await balances()).toEqual([["Revolut Current", "2026-01-31", 100]]);
    // Only a reverted row is left on the day, so the day has no known balance.
    const other = ledger();
    await other.add(CASH, cash("10:00:00", 100, 100, { day: "2026-01-30" }), cash("11:00:00", 900, 900, { state: "REVERTED" }));
    await other.owner.deleteImport(await other.add(CASH, cash("11:00:00", 900, 900, { state: "REVERTED" }), cash("15:00:00", 50, 150)));
    expect(await other.balances()).toEqual([["Revolut Current", "2026-01-30", 100]]);
  });

  it("restores each account on its own and leaves other people, days, and typed balances alone", async () => {
    const { owner, subject, add, balances } = ledger();
    const other = ledger();
    const deposit = { product: "Deposit" };
    const older = [CASH, cash("10:00:00", 100, 100), cash("10:00:00", 700, 700, deposit), cash("09:00:00", 5, 5, { day: "2026-02-01" })];
    await add(...older);
    await other.add(...older);
    const newer = [CASH, cash("15:00:00", 50, 150), cash("16:00:00", 60, 760, deposit)];
    const id = await add(...newer);
    await other.add(...newer);
    const [account] = await sql<{ id: string }[]>`select id from tools.money_accounts where owner_subject = ${subject} and display_name = 'Revolut Current'`;
    await owner.addManualBalance({ accountId: account!.id, date: "2026-01-31", valueMinor: 12_300, currency: "EUR" });
    await owner.deleteImport(id);
    expect(await balances()).toEqual([["Revolut Current", "2026-01-31", 100], ["Revolut Current", "2026-01-31", 123], ["Revolut Current", "2026-02-01", 5], ["Revolut Instant Access Savings", "2026-01-31", 700]]);
    expect(await other.balances()).toEqual([["Revolut Current", "2026-01-31", 150], ["Revolut Current", "2026-02-01", 5], ["Revolut Instant Access Savings", "2026-01-31", 760]]);
  });

  it.each([[0, 110], [1, 100]])("keeps the other value after a corrected balance file, removing file %i", async (index, expected) => {
    const { owner, add, balances } = ledger();
    const ids = [await add("Date,Account,Value,Role,Currency", "2026-01-31,Cash,100,cash,EUR"), await add("Date,Account,Value,Role,Currency", "2026-01-31,Cash,110,cash,EUR")];
    await owner.deleteImport(ids[index]!);
    expect(await balances()).toEqual([["Cash", "2026-01-31", expected]]);
  });

  it("uses the last savings movement of the day, also when a row kept its number from another file", async () => {
    const { owner, add, balances } = ledger();
    const before = [saving(1, 1, "28 Jan 2026"), saving(1, 2, "29 Jan 2026"), saving(1, 3, "30 Jan 2026")];
    await add(SAVINGS, ...before, saving(10, 13));
    await add(SAVINGS, saving(10, 13), saving(-4, 9));
    const newest = await add(SAVINGS, saving(-4, 9), saving(20, 29));
    expect((await balances()).at(-1)?.[2]).toBe(29);
    await owner.deleteImport(newest);
    expect((await balances()).at(-1)).toEqual(["Revolut Instant Access Savings", "2026-01-31", 9]);
  });

  it("uses the balance before the day when its movements cancel out", async () => {
    const { owner, add, balances } = ledger();
    await add(SAVINGS, saving(3, 3, "30 Jan 2026"), saving(10, 13));
    await add(SAVINGS, saving(3, 3, "30 Jan 2026"), saving(10, 13), saving(-10, 3));
    await owner.deleteImport(await add(SAVINGS, saving(20, 23)));
    expect((await balances()).at(-1)).toEqual(["Revolut Instant Access Savings", "2026-01-31", 3]);
  });

  it("refuses the deletion and changes nothing when the remaining files cannot prove the balance", async () => {
    const { owner, add, balances } = ledger();
    const older = await add(SAVINGS, saving(10, 13));
    const middle = await add(SAVINGS, saving(10, 13), saving(-10, 3));
    const newest = await add(SAVINGS, saving(20, 23));
    const refused = owner.deleteImport(newest);
    await expect(refused).rejects.toMatchObject({ code: "balance_undecided", message: expect.stringMatching(/^Nothing was deleted\..*2026-01-31/) });
    expect(await balances()).toEqual([["Revolut Instant Access Savings", "2026-01-31", 23]]);
    expect((await owner.readLedgerSnapshot("review")).imports).toHaveLength(3);
    // The way out that the message names.
    await owner.deleteImport(older);
    await owner.deleteImport(middle);
    await owner.deleteImport(newest);
    expect(await balances()).toEqual([]);
    await add(SAVINGS, saving(10, 13), saving(-10, 3));
    expect((await balances()).at(-1)?.[2]).toBe(3);
  });
});
