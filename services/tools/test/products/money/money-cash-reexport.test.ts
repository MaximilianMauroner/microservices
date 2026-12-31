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

const HEADER = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
/** One completed row. A time without a date is on 6 May. */
const row = (started: string, amount = "-10.00", balance = "90.00", { completed = started, name = "Shop", type = "Card Payment" } = {}) => {
  const full = (time: string) => time && (time.length > 8 ? `2031-${time}` : `2031-05-06 ${time}`);
  return `${type},Current,${full(started)},${full(completed)},${name},${amount},0.00,EUR,COMPLETED,${balance}`;
};
function cash(...rows: string[]) {
  const bytes = Buffer.from([HEADER, ...rows].join("\n"));
  return { ...parseMoneyImport(bytes), bytes: bytes.length, filename: "statement.csv", actor: "test" };
}
type Statement = ReturnType<typeof cash>;

async function ledger(...statements: Statement[]) {
  const subject = crypto.randomUUID();
  const owner = postgresMoneyRepository(sql).owner(subject);
  const add = async (statement: Statement) => {
    const expected = statement.transactions.length - (await owner.existingSourceKeys(statement)).size;
    const result = await owner.commitImport(statement);
    if (!result.replay) expect(result.insertedCount).toBe(expected);
    return result;
  };
  const rows = async () => sql<{ id: string; time: string; hidden: boolean; category: string }[]>`select id, to_char(completed_at at time zone 'Europe/Berlin', 'MM-DD HH24:MI:SS') "time", duplicate_of is not null hidden, category
    from tools.money_transactions where owner_subject = ${subject} order by occurred_at, source_row`;
  const pairs = async () => (await owner.readLedgerSnapshot("review")).duplicatePairs;
  const open = async () => (await pairs()).filter((pair) => !pair.decision);
  const decide = async (decision: "same" | "different" | undefined, chosen?: readonly { id: string }[]) => owner.decideDuplicates({ pairIds: (chosen ?? await pairs()).map((pair) => pair.id), decision });
  const balances = async () => Object.fromEntries((await sql<{ date: string; value: number }[]>`select to_char(snapshot_date, 'MM-DD') date, value_minor::int value from tools.money_balance_snapshots
    where owner_subject = ${subject} order by snapshot_date`).map((item) => [item.date, item.value]));
  const imports = [] as Awaited<ReturnType<typeof add>>[];
  for (const item of statements) imports.push(await add(item));
  return { subject, owner, add, imports, rows, pairs, open, decide, balances, counting: async () => (await rows()).filter((item) => !item.hidden).length };
}

describe.skipIf(!enabled)("Revolut cash exported again", () => {
  describe("what the importer decides", () => {
    it("adds and asks nothing when the same file comes again", async () => {
      const file = cash(row("10:00:00"), row("10:00:00"), row("11:00:00"), row("12:00:00", "-5.00", "85.00", { completed: "" }));
      const { add, rows, pairs } = await ledger(file);
      expect((await add(file)).replay).toBe(true);
      expect(await rows()).toHaveLength(4);
      expect(await pairs()).toEqual([]);
    });

    it("adds and asks nothing for the shared rows of a longer statement", async () => {
      const shared = [row("05-05 09:00:00", "-1.00", "110.00"), row("10:00:00", "-10.00", "100.00"), row("10:00:00", "-10.00", "100.00"), row("05-07 12:00:00")];
      const { imports, pairs, counting } = await ledger(cash(...shared), cash(...shared, row("05-08 12:00:00", "-1.00", "89.00")));
      expect(imports[1]).toMatchObject({ insertedCount: 1, duplicateCount: 4 });
      expect(await pairs()).toEqual([]);
      expect(await counting()).toBe(5);
    });

    it.each([
      ["one hour later", row("11:20:10", undefined, undefined, { completed: "05-07 01:40:30" })],
      ["two hours earlier", row("08:20:10", undefined, undefined, { completed: "05-06 22:40:30" })],
      ["under a new name", row("10:20:10", undefined, undefined, { completed: "05-07 00:40:30", name: "New Shop" })],
      ["later under a new name", row("11:20:10", undefined, undefined, { completed: "05-07 01:40:30", name: "New Shop" })],
      ["with another start only", row("11:20:10", undefined, undefined, { completed: "05-07 00:40:30" })],
      ["with a completion that moved the other way", row("11:20:10", undefined, undefined, { completed: "05-06 23:40:30" })],
      ["unchanged, in a statement that does not show whether it is the same", row("10:20:10", undefined, undefined, { completed: "05-07 00:40:30" }) + "\n" + row("05-07 01:00:00", "-1.00", "89.00")]
    ])("keeps and flags a payment that returns %s", async (_, again) => {
      const { imports, open, counting } = await ledger(cash(row("10:20:10", undefined, undefined, { completed: "05-07 00:40:30" })), cash(...again.split("\n")));
      expect(imports[1]!.duplicateCount).toBe(0);
      expect(await counting()).toBe(1 + again.split("\n").length);
      expect(await open()).toHaveLength(1);
    });

    it.each([
      ["balance", row("11:20:10", "-10.00", "80.00")],
      ["amount", row("11:20:10", "-11.00", "90.00")],
      ["minute", row("11:21:10")],
      ["type", row("11:20:10", undefined, undefined, { type: "Transfer" })],
      ["time by three hours", row("13:20:10")]
    ])("asks nothing about a payment with another %s", async (_, other) => {
      const { pairs, counting } = await ledger(cash(row("10:20:10")), cash(other));
      expect(await counting()).toBe(2);
      expect(await pairs()).toEqual([]);
    });

    it("flags a payment that moved by two printed hours in the night when summer time ends", async () => {
      expect(await (await ledger(cash(row("10-26 02:30:00")), cash(row("10-26 04:30:00")))).open()).toHaveLength(1);
    });

    it("asks once for each payment when the whole statement moves", async () => {
      const { open, decide, rows } = await ledger(cash(row("10:20:10"), row("11:20:10")), cash(row("11:20:10"), row("12:20:10")));
      expect((await open()).map((pair) => Date.parse(pair.copy.occurredAt) - Date.parse(pair.original.occurredAt))).toEqual([3_600_000, 3_600_000]);
      await decide("same");
      expect((await rows()).filter((item) => !item.hidden)).toHaveLength(2);
    });

    // Each case lost a payment in an earlier version. The number is the count of true payments.
    const [paid, refund, again] = [row("10:00:00"), row("10:30:00", "10.00", "100.00"), row("11:00:00")];
    it.each<[string, number, Statement[]]>([
      ["paid, refunded and paid again, in one statement after the first", 3, [cash(paid), cash(refund, again)]],
      ["paid, refunded and paid again, over three statements", 3, [cash(paid), cash(paid, refund), cash(refund, again)]],
      ["paid, refunded and paid again, with the refund in both", 3, [cash(paid, refund), cash(refund, again)]],
      ["a new refund and an equal line", 3, [cash(row("10:00:00")), cash(row("09:30:00", "10.00", "100.00"), row("10:00:00"))]],
      ["a new refund and an equal line under a new name", 3, [cash(row("10:00:00")), cash(row("09:30:00", "10.00", "100.00"), row("10:00:00", undefined, undefined, { name: "New" }))]],
      ["two refunds and an equal line under a new name", 4, [cash(row("06:00:00", "10.00", "100.00"), paid, refund), cash(row("09:30:00", "10.00", "100.00"), row("10:00:00", undefined, undefined, { name: "New" }))]],
      ["an equal line after a movement that only one statement lists", 4, [cash(row("09:30:00", "10.00", "100.00")), cash(row("09:00:00", "-5.00", "100.00"), paid, refund), cash(row("09:30:00", "10.00", "100.00"), paid)]],
      ["a payment and a refund that both repeat earlier ones", 6, [cash(row("09:50:00", "10.00", "100.00"), row("10:20:10")),
        cash(row("10:30:00", "-5.00", "85.00"), row("10:40:00", "5.00", "90.00"), row("10:50:00", "10.00", "100.00"), row("11:20:10"))]],
      ["an equal top-up before payments at other times", 5, [cash(row("12:00:00", "30.00", "130.00"), row("13:20:00", "-30.00", "100.00")),
        cash(row("12:00:00", "30.00", "130.00"), row("15:00:00", "-30.00", "100.00"), row("16:00:00", "15.00", "115.00"))]],
      ["an equal payment after midnight, when another payment of the first statement settles the next day", 6, [
        cash(row("08:00:00", "-1.00", "100.00"), row("23:00:00"), row("23:10:00", "-5.00", "85.00", { completed: "05-07 10:00:00" })),
        cash(row("23:00:00", "10.00", "100.00"), row("23:00:00"), row("05-07 11:00:00", "-1.00", "84.00"))]],
      ["an equal payment two printed hours later in the night when summer time ends", 6, [
        cash(row("10-25 22:00:00", "-1.00", "100.00"), row("10-26 01:30:00"), row("10-26 02:00:00", "10.00", "100.00"), row("10-26 03:30:00"), row("10-26 06:00:00", "-1.00", "89.00")),
        cash(row("10-26 01:30:00"), row("10-26 04:30:00", "-5.00", "84.00"))]],
      ["an equal line two hours later, when the other clock printed the hour before it twice", 5, [cash(row("10-25 23:00:00", "-1.00", "100.00"), row("10-26 02:15:00")),
        cash(row("10-26 00:05:00", "10.00", "100.00"), row("10-26 02:15:00"), row("10-26 06:00:00", "-5.00", "85.00"))]]
    ])("never drops a payment: %s", async (_, payments, statements) => {
      const { counting, imports } = await ledger(...statements);
      expect(await counting()).toBeGreaterThanOrEqual(payments);
      expect(imports.reduce((sum, item) => sum + item.insertedCount, 0)).toBe(await counting());
    });
  });

  describe("statements whose clocks do not differ by one fixed time", () => {
    it("does not take one payment for another in the night when summer time starts", async () => {
      // The first statement prints UTC and the second one Berlin time, so 01:30 is another moment in each.
      const { imports, balances, decide, counting } = await ledger(
        cash(row("03-29 20:00:00", "-1.00", "100.00"), row("03-30 00:30:00"), row("03-30 00:45:00", "10.00", "100.00"), row("03-30 01:30:00"), row("03-30 21:30:00", "-10.00", "80.00"), row("03-30 22:30:00", "-30.00", "50.00")),
        cash(row("03-29 21:00:00", "-1.00", "100.00"), row("03-30 01:30:00"), row("03-30 01:45:00", "10.00", "100.00"), row("03-30 03:30:00"), row("03-30 23:30:00", "-10.00", "80.00")));
      expect(imports[1]!.duplicateCount).toBe(0);
      expect((await balances())["03-30"]).not.toBe(8000);
      await decide("same");
      expect(await counting()).toBe(6);
    });

    it("does not take one payment for another when only the start differs", async () => {
      // Both payments complete in one second of winter time, but start in summer time, when the two clocks differ.
      const done = { completed: "10-28 12:00:00" };
      const [before, after] = [row("10-24 06:00:00", "-5.00", "100.00"), row("10-30 12:00:00", "-1.00", "89.00")];
      const { imports, counting, owner } = await ledger(
        cash(before, row("10-24 10:00:00", "-10.00", "90.00", done), row("10-24 10:30:00", "10.00", "100.00", done), row("10-24 11:00:00", "-10.00", "90.00", done), after),
        cash(row("10-24 11:00:00", "-10.00", "90.00", done)),
        cash(row("10-24 11:30:00", "10.00", "100.00", done), row("10-24 12:00:00", "-10.00", "90.00", done)));
      expect(imports.map((item) => item.duplicateCount)).toEqual([0, 0, 0]);
      await owner.deleteImport(imports[0]!.id);
      expect(await counting()).toBe(3);
    });

    it("does not take one payment for another when a clock changes on another day than in Berlin", async () => {
      // Jerusalem changes its clocks two days before Berlin.
      const { imports } = await ledger(
        cash(row("03-27 20:00:00", "-1.00", "100.00"), row("03-28 00:30:00"), row("03-28 00:45:00", "10.00", "100.00"), row("03-28 01:30:00"), row("03-28 22:30:00", "-30.00", "60.00")),
        cash(row("03-27 21:00:00", "-1.00", "100.00"), row("03-28 01:30:00"), row("03-28 01:45:00", "10.00", "100.00"), row("03-28 03:30:00"), row("03-28 23:30:00", "-30.00", "60.00")));
      expect(imports[1]!.duplicateCount).toBe(0);
    });

    it("does not take one payment for another when only the completion differs", async () => {
      // Cairo prints the same time as Berlin on 24 April, and one hour more on 25 April.
      const slow = (completed: string, amount = "-10.00", balance = "90.00") => row("04-24 10:00:00", amount, balance, { completed: `04-25 ${completed}` });
      const { imports } = await ledger(
        cash(row("04-23 06:00:00", "-1.00", "100.00"), slow("10:00:00"), slow("10:30:00", "10.00", "100.00"), slow("11:00:00"), row("04-26 12:00:00", "-1.00", "89.00")),
        cash(slow("11:00:00"), slow("11:30:00", "10.00", "100.00"), slow("12:00:00")));
      expect(imports[1]!.duplicateCount).toBe(0);
    });

    it("does not take a payment that starts and completes at one printed time for an instant one", async () => {
      // Cairo repeats an hour on 30 October. The first payment takes that hour, from 21:30 to 22:30 in Berlin.
      const { imports } = await ledger(
        cash(row("10-30 18:00:00", "-1.00", "100.00"), row("10-30 21:30:00", "-10.00", "90.00", { completed: "10-30 22:30:00" }), row("10-30 23:00:00", "10.00", "100.00"), row("10-30 23:30:00"), row("10-31 06:00:00", "-1.00", "89.00")),
        cash(row("10-30 20:00:00", "-1.00", "100.00"), row("10-30 23:30:00"), row("10-31 00:00:00", "10.00", "100.00"), row("10-31 00:30:00"), row("10-31 07:00:00", "-1.00", "89.00")));
      expect(imports[1]!.duplicateCount).toBe(0);
    });

    it("does not take one payment for another when one clock overtakes the other in between", async () => {
      // The second clock is an hour ahead at the start and an hour behind at the completion.
      const slow = (start: string, completed: string, amount = "-10.00", balance = "90.00") => row(`03-26 ${start}`, amount, balance, { completed: `03-28 ${completed}` });
      const { imports } = await ledger(
        cash(row("03-25 06:00:00", "-1.00", "100.00"), slow("11:00:00", "11:00:00"), slow("11:30:00", "11:30:00", "10.00", "100.00"), slow("10:00:00", "12:00:00"), row("03-31 12:00:00", "-1.00", "89.00")),
        cash(slow("12:00:00", "10:00:00"), slow("12:30:00", "10:30:00", "10.00", "100.00"), slow("11:00:00", "11:00:00")));
      expect(imports[1]!.duplicateCount).toBe(0);
    });

    it("asks nothing about slow payments at the edges of a longer statement", async () => {
      const shared = [row("05-01 10:00:00", "-1.00", "100.00", { completed: "05-02 09:00:00" }), row("05-03 10:00:00"), row("05-04 10:00:00", "-5.00", "85.00", { completed: "05-05 09:00:00" })];
      const { imports, open } = await ledger(cash(...shared), cash(...shared, row("05-08 10:00:00", "-1.00", "84.00")));
      expect(imports[1]).toMatchObject({ insertedCount: 1, duplicateCount: 3 });
      expect(await open()).toEqual([]);
    });

    it("does not take one payment for another when both change their names in one second", async () => {
      const file = (one: string, other: string) => cash(row("06:00:00", "-1.00", "100.00"), row("10:00:00", undefined, undefined, { name: one }), row("10:00:00", "10.00", "100.00"),
        row("10:00:00", undefined, undefined, { name: other }), row("14:00:00", "-5.00", "85.00"));
      const { imports } = await ledger(file("Shop A", "Shop"), file("Shop", "Shop B"));
      expect(imports[1]!.duplicateCount).toBe(3);
    });
  });

  describe("what stays when a statement is deleted", () => {
    const [transfer, later] = [cash(row("10:00:00", undefined, undefined, { type: "Transfer" })), cash(row("11:00:00", undefined, undefined, { type: "Transfer" }))];

    it("keeps the person's category", async () => {
      const { owner, imports, decide, rows } = await ledger(cash(row("10:00:00")), cash(row("11:00:00")));
      await decide("same");
      const { id } = (await rows()).find((item) => !item.hidden)!;
      await owner.setTransactionCategory({ transactionId: id, category: "groceries", actor: "test", createRule: false });
      await owner.deleteImport(imports[0]!.id);
      expect(await rows()).toMatchObject([{ hidden: false, category: "groceries" }]);
    });

    it("keeps the person's answer about a transfer", async () => {
      const { owner, subject, imports, decide, rows } = await ledger(transfer, later);
      await decide("same");
      await owner.setTransferDisposition({ transactionId: (await rows()).find((item) => !item.hidden)!.id, disposition: "spend" });
      await owner.deleteImport(imports[0]!.id);
      expect(await sql`select transfer_disposition, transfer_origin, duplicate_of from tools.money_transactions where owner_subject = ${subject}`)
        .toMatchObject([{ transfer_disposition: "spend", transfer_origin: "manual", duplicate_of: null }]);
    });

    it("keeps the link to the other side of a transfer", async () => {
      const deposit = cash(row("10:00:00", "10.00", "110.00", { type: "Transfer" }).replace(",Current,", ",Deposit,"));
      const { owner, subject, imports, decide, rows } = await ledger(transfer, later, deposit);
      await decide("same");
      const linked = () => sql<{ id: string; time: string; transfer_origin: string }[]>`select id, to_char(completed_at at time zone 'Europe/Berlin', 'HH24:MI') "time", transfer_origin from tools.money_transactions
        where owner_subject = ${subject} and transfer_group_id is not null order by amount_minor`;
      await owner.setTransferDisposition({ transactionId: (await linked())[0]!.id, disposition: "internal_transfer" });
      // Another equal transfer of the day would make a new link ambiguous.
      await owner.commitImport(cash(row("15:00:00", "-10.00", "80.00", { type: "Transfer" })));
      await owner.deleteImport(imports[0]!.id);
      expect(await linked()).toMatchObject([{ time: "11:00", transfer_origin: "manual" }, { time: "10:00", transfer_origin: "manual" }]);
      expect(await rows()).toHaveLength(3);
    });

    it("keeps the person's answer about a transfer when its other side is deleted too", async () => {
      const both = cash(row("23:59:00", undefined, undefined, { type: "Transfer" }), row("05-07 00:01:00", "10.00", "110.00", { type: "Transfer" }).replace(",Current,", ",Deposit,"));
      const { owner, subject, imports, decide } = await ledger(both, cash(row("22:59:00", undefined, undefined, { type: "Transfer" })));
      await owner.setTransferDisposition({ transactionId: (await sql<{ id: string }[]>`select id from tools.money_transactions where owner_subject = ${subject} and amount_minor < 0 and transfer_group_id is not null`)[0]!.id, disposition: "internal_transfer" });
      await decide("same");
      await owner.deleteImport(imports[0]!.id);
      expect(await sql`select transfer_disposition, transfer_origin, transfer_group_id from tools.money_transactions where owner_subject = ${subject}`)
        .toMatchObject([{ transfer_disposition: "internal_transfer", transfer_origin: "manual", transfer_group_id: null }]);
    });

    it("keeps the person's answer about a hidden transfer when the visible one was linked automatically", async () => {
      const deposit = cash(row("10:00:00", "10.00", "110.00", { type: "Transfer" }).replace(",Current,", ",Deposit,"));
      const { owner, subject, add, imports, decide, rows } = await ledger(transfer, deposit);
      await owner.setTransactionCategory({ transactionId: (await sql<{ id: string }[]>`select id from tools.money_transactions where owner_subject = ${subject} and amount_minor < 0`)[0]!.id, category: "other", actor: "test", createRule: false });
      await add(later);
      await add(cash(row("12:00:00", undefined, undefined, { type: "Transfer" })));
      await owner.setTransferDisposition({ transactionId: (await rows()).find((item) => item.time.endsWith("12:00:00"))!.id, disposition: "spend" });
      await decide("same");
      await owner.deleteImport(imports[0]!.id);
      expect(await sql`select transfer_disposition, transfer_origin, category from tools.money_transactions where owner_subject = ${subject} and amount_minor < 0 and duplicate_of is null`)
        .toMatchObject([{ transfer_disposition: "spend", transfer_origin: "manual", category: "other" }]);
    });

    it("keeps a savings balance that a cash statement still shows", async () => {
      const deposit = (time: string, amount: string, balance: string) => row(time, amount, balance, { type: "Interest" }).replace(",Current,", ",Deposit,");
      const { owner, balances } = await ledger(cash(deposit("05-05 09:00:00", "1.00", "100.00"), deposit("05-06 09:00:00", "50.00", "150.00")));
      const expected = await balances();
      expect(expected).toEqual({ "05-05": 10000, "05-06": 15000 });
      const bytes = Buffer.from("Date,Description,Gross Interest Rate Earned,Money in,Money out,Balance\n6 May 2031,Net Interest Paid to 'Instant Access Savings',2.00%,€50.00,,€150.00");
      const savings = await owner.commitImport({ ...parseMoneyImport(bytes), bytes: bytes.length, filename: "savings.csv", actor: "test" });
      await owner.deleteImport(savings.id);
      expect(await balances()).toEqual(expected);
    });
  });

  describe("what the person decides", () => {
    const first = () => cash(row("10:00:00"), row("10:05:00", "-10.00", "80.00"));
    const moved = () => cash(row("11:00:00"), row("11:05:00", "-10.00", "80.00"));

    it("counts both rows until the answer, then one, and both again after an undo", async () => {
      const { open, decide, counting, owner, rows } = await ledger(first(), moved());
      const total = async () => (await owner.readActivityPage({ query: "", offset: 0, limit: 50 })).total;
      expect(await open()).toHaveLength(2);
      expect((await owner.readReviewCounts()).duplicates).toBe(2);
      expect([await counting(), await total()]).toEqual([4, 4]);
      expect(await decide("same")).toEqual({ affectedCount: 2, skippedCount: 0 });
      expect((await owner.readReviewCounts()).duplicates).toBe(0);
      expect([await counting(), await total(), (await rows()).length]).toEqual([2, 2, 4]);
      await decide(undefined);
      expect(await open()).toHaveLength(2);
      expect([await counting(), await total()]).toEqual([4, 4]);
      await decide("different");
      expect(await open()).toEqual([]);
      expect([await counting(), await total()]).toEqual([4, 4]);
    });

    it.each([["same", 2], ["different", 4]] as const)("remembers '%s' when either statement is deleted and imported again", async (decision, count) => {
      const { decide, counting, imports, owner, add, pairs } = await ledger(first(), moved());
      await decide(decision);
      for (const [index, statement] of [[0, first()], [1, moved()]] as const) {
        await owner.deleteImport(imports[index]!.id);
        expect(await counting()).toBe(2);
        await add(statement);
        expect(await counting()).toBe(count);
        expect((await pairs()).map((pair) => pair.decision)).toEqual([decision, decision]);
      }
    });

    it("does not give a decision to another payment with an equal line", async () => {
      const { decide, owner, imports, add, counting, open } = await ledger(cash(row("10:00:00")), cash(row("11:00:00")));
      await decide("same");
      await owner.deleteImport(imports[1]!.id);
      await add(cash(row("10:30:00", "10.00", "100.00"), row("11:00:00")));
      expect(await counting()).toBe(3);
      expect(await open()).toHaveLength(1);
    });

    it("does not ask about, or join, a payment that was called different from the confirmed copy", async () => {
      const { add, open, decide, pairs, counting, owner, subject } = await ledger(cash(row("10:00:00")), cash(row("11:00:00")));
      await decide("same");
      await add(cash(row("10:30:00", "10.00", "100.00"), row("12:00:00")));
      await decide("different", await open());
      expect(await open()).toEqual([]);
      const undecided = await sql<{ id: string }[]>`select id from tools.money_duplicate_pairs where owner_subject = ${subject} and decision is null`;
      expect(await pairs()).toHaveLength(2);
      expect(undecided).toHaveLength(1);
      expect(await owner.decideDuplicates({ pairIds: undecided.map((pair) => pair.id), decision: "same" })).toEqual({ affectedCount: 0, skippedCount: 1 });
      expect(await counting()).toBe(3);
    });

    it("asks when the stored statement does not record the rows that it skipped", async () => {
      const { imports, subject, add, open } = await ledger(cash(row("10:00:00")), cash(row("08:00:00", "-1.00", "100.00"), row("10:00:00"), row("10:30:00", "10.00", "100.00"), row("11:00:00"), row("14:00:00", "-1.00", "89.00")));
      // An older import skipped the 10:00 payment and kept no trace of it.
      await sql`delete from tools.money_transactions where owner_subject = ${subject} and import_id = ${imports[1]!.id} and occurred_at = '2031-05-06T08:00:00Z'`;
      const { duplicateCount } = await add(cash(row("11:00:00")));
      expect(duplicateCount).toBe(0);
      expect(await open()).not.toHaveLength(0);
    });

    it("asks again about two rows when the row that joined them is deleted", async () => {
      const { add, open, decide, owner, imports, counting } = await ledger(cash(row("10:00:00")), cash(row("11:00:00")));
      await decide("same");
      await add(cash(row("12:00:00")));
      await decide("same", await open());
      expect(await counting()).toBe(1);
      await owner.deleteImport(imports[1]!.id);
      expect(await counting()).toBe(2);
      expect(await open()).toHaveLength(1);
    });

    it("asks when one of two equal lines comes back under a new name", async () => {
      const file = (name: string) => cash(row("08:00:00", "-1.00", "100.00"), row("10:00:00", undefined, undefined, { name }), row("10:00:00", "10.00", "100.00"), row("10:00:00"), row("14:00:00", "-1.00", "89.00"));
      const { rows, open, add } = await ledger(file("Shop"));
      const [, first, , second] = await rows();
      await add(file("New Shop"));
      const asked = await open();
      expect(asked.find((pair) => pair.copy.description === "New Shop")!.original.id).toBe(first!.id);
      expect(asked.find((pair) => pair.copy.description === "Shop")!.original.id).toBe(second!.id);
    });

    it("keeps a savings movement that equals a hidden cash row", async () => {
      const interest = (time: string) => cash(row(time, "1.00", "101.00", { type: "Interest" }).replace(",Current,", ",Deposit,"));
      const { decide, owner } = await ledger(interest("05-06 23:30:00"), interest("05-07 00:30:00"));
      await decide("same");
      const bytes = Buffer.from("Date,Description,Gross Interest Rate Earned,Money in,Money out,Balance\n7 May 2031,Withdrawal from 'Instant Access Savings',,,€1.00,€100.00\n7 May 2031,Net Interest Paid to 'Instant Access Savings',2.00%,€1.00,,€101.00");
      const savings = { ...parseMoneyImport(bytes), bytes: bytes.length, filename: "savings.csv", actor: "test" };
      await owner.commitImport(savings);
      expect((await owner.readActivityPage({ query: "", offset: 0, limit: 50 })).total).toBe(3);
      expect((await owner.existingSourceKeys(savings)).size).toBe(2);
    });

    it("refuses to join two payments that one statement lists", async () => {
      const { owner, subject, rows, counting } = await ledger(cash(row("10:00:00"), row("10:30:00", "10.00", "100.00"), row("11:00:00")));
      const keys = (await sql<{ key: string }[]>`select source_key "key" from tools.money_transactions where owner_subject = ${subject} and amount_minor < 0 order by occurred_at`).map((item) => item.key);
      const id = crypto.randomUUID();
      await sql`insert into tools.money_duplicate_pairs ${sql({ id, owner_subject: subject, copy_key: keys[1]!, original_key: keys[0]!, priority: 0, created_at: new Date() })}`;
      expect(await owner.decideDuplicates({ pairIds: [id], decision: "same" })).toEqual({ affectedCount: 0, skippedCount: 1 });
      expect(await counting()).toBe((await rows()).length);
    });

    it("asks about the next payment that fits after the answer 'different'", async () => {
      const { open, decide } = await ledger(cash(row("10:00:00"), row("10:30:00", "10.00", "100.00"), row("11:00:00")), cash(row("12:00:00")));
      const asked = await open();
      expect(asked).toHaveLength(1);
      await decide("different", asked);
      const next = await open();
      expect(next).toHaveLength(1);
      expect(next[0]!.original.id).not.toBe(asked[0]!.original.id);
    });

    it("counts both payments when a later statement gives them the two names of one confirmed payment", async () => {
      const file = (one: string, other: string) => cash(row("06:00:00", "-1.00", "100.00"), row("10:00:00", undefined, undefined, { name: one }), row("10:00:00", "10.00", "100.00"),
        row("10:00:00", undefined, undefined, { name: other }), row("14:00:00", "-5.00", "85.00"));
      const { owner, imports, decide, add, counting } = await ledger(file("A", "C"), file("B", "C"));
      await decide("same");
      expect(await counting()).toBe(5);
      // Both names are known, but no statement lists them together, so neither row is certain.
      expect((await add(file("A", "B"))).duplicateCount).toBe(3);
      for (const { id } of imports) await owner.deleteImport(id);
      expect(await counting()).toBe(5);
    });

    it("lets 'different' win when a row that is imported again brings back an older 'same'", async () => {
      const moved = cash(row("11:00:00"));
      const { owner, imports, add, open, decide, counting, pairs } = await ledger(cash(row("10:00:00")), moved);
      await decide("same");
      await add(cash(row("10:30:00", "10.00", "100.00"), row("12:00:00")));
      await decide("same", await open());
      await owner.deleteImport(imports[1]!.id);
      await decide("different", await open());
      await add(moved);
      expect(await counting()).toBe(3);
      expect((await pairs()).map((pair) => pair.decision).sort()).toEqual(["different", "same"]);
    });

    it("leaves a hidden copy alone when an older page still lists it", async () => {
      const { owner, open, decide, rows } = await ledger(cash(row("10:00:00", undefined, undefined, { type: "Transfer" })), cash(row("11:00:00", undefined, undefined, { type: "Transfer", name: "New" })));
      const { id } = (await open())[0]!.copy;
      await decide("same");
      expect(await owner.setTransferDispositions({ transactionIds: [id], disposition: "spend" })).toEqual({ affectedCount: 0 });
      await expect(owner.setTransferDisposition({ transactionId: id, disposition: "spend" })).rejects.toThrow();
      await expect(owner.setTransactionCategory({ transactionId: id, category: "groceries", actor: "test", createRule: false })).rejects.toThrow();
      expect((await rows()).find((item) => item.id === id)).toMatchObject({ hidden: true });
    });

    it("shows the row with the person's category and keeps both rows' categories", async () => {
      const { decide, owner, rows, pairs } = await ledger(first(), moved());
      const copy = (await pairs())[0]!.copy;
      await sql`update tools.money_transactions set category = 'groceries', category_origin = 'manual' where id = ${copy.id}`;
      await decide("same");
      expect((await rows()).find((item) => item.id === copy.id)).toMatchObject({ hidden: false, category: "groceries" });
      expect((await owner.readLedgerSnapshot("review")).duplicatePairs).toHaveLength(2);
    });

    it("does not let one person decide for another", async () => {
      const { pairs, counting } = await ledger(first(), moved());
      const stranger = postgresMoneyRepository(sql).owner(crypto.randomUUID());
      expect(await stranger.decideDuplicates({ pairIds: (await pairs()).map((pair) => pair.id), decision: "same" })).toEqual({ affectedCount: 0, skippedCount: 2 });
      expect(await counting()).toBe(4);
    });
  });

  describe("day balances", () => {
    it.each<[string, Statement[], Record<string, number>, Record<string, number>]>([
      ["uses the start of a completed row without a completion time", [cash(row("10:00:00", undefined, undefined, { completed: "" }))],
        { "05-06": 9000 }, { "05-06": 9000 }],
      ["follows the order of a statement when a balance returns to an earlier value", [cash(row("09:00:00", "-10.00", "90.00"), row("10:00:00", "10.00", "100.00"), row("11:00:00", "-10.00", "90.00"))],
        { "05-06": 9000 }, { "05-06": 9000 }],
      ["follows the file for movements of one moment", [cash(row("10:00:00", "-10.00", "90.00"), row("10:00:00", "10.00", "100.00"), row("10:00:00", "-10.00", "90.00"), row("10:00:00", "-5.00", "85.00"))],
        { "05-06": 8500 }, { "05-06": 8500 }],
      ["closes with a later payment that another statement moved back", [cash(row("11:10:00", "-5.00", "85.00")), cash(row("10:10:00", "-5.00", "85.00"), row("10:20:00", "15.00", "100.00")), cash(row("11:00:00"), row("11:10:00", "-5.00", "85.00"))],
        {}, { "05-06": 10000 }],
      ["closes with a new payment that follows one moved an hour earlier", [cash(row("12:00:00")), cash(row("11:00:00"), row("11:30:00", "-5.00", "85.00"))],
        {}, { "05-06": 8500 }],
      ["stores none when only a chain of three statements shows the order", [cash(row("12:00:00")), cash(row("11:00:00"), row("11:30:00", "-5.00", "85.00")), cash(row("11:30:00", "-5.00", "85.00"), row("12:00:00", "-5.00", "80.00"))],
        {}, {}],
      ["stores none when two statements disagree about what follows a payment", [cash(row("12:00:00")), cash(row("11:00:00"), row("11:45:00", "-2.00", "88.00")), cash(row("11:00:00"), row("11:30:00", "-5.00", "85.00"))],
        {}, {}],
      ["closes with the last payment when new ones come before it", [cash(row("10:00:00"), row("10:05:00", "-10.00", "80.00")), cash(row("10:30:00", "-20.00", "105.00"), row("10:40:00", "-5.00", "100.00"), row("11:00:00"), row("11:05:00", "-10.00", "80.00"))],
        { "05-06": 8000 }, { "05-06": 8000 }],
      ["closes both days when a payment moves back over midnight", [cash(row("05-07 00:20:00")), cash(row("05-06 22:00:00", "-20.00", "100.00"), row("05-06 23:20:00"))],
        { "05-06": 9000, "05-07": 9000 }, { "05-06": 10000, "05-07": 9000 }],
      ["closes the next day with a payment after one that moved back over midnight", [cash(row("05-07 00:20:00")), cash(row("05-06 23:20:00"), row("05-07 00:10:00", "-5.00", "85.00"))],
        { "05-06": 9000 }, { "05-07": 8500 }],
      ["closes the evening when its last payment moves over midnight", [cash(row("05-06 23:20:00")), cash(row("05-06 23:50:00", "-20.00", "100.00"), row("05-07 00:20:00"))],
        { "05-07": 9000 }, { "05-06": 9000 }],
      ["does not settle a day with a movement of the next one", [cash(row("05-04 12:00:00", "-10.00", "100.00"), row("12:00:00"), row("12:30:00", "-10.00", "80.00")), cash(row("11:00:00", "10.00", "90.00"), row("11:30:00", "10.00", "100.00"), row("05-08 12:00:00", "-30.00", "70.00"))],
        { "05-04": 10000, "05-08": 7000 }, { "05-04": 10000, "05-08": 7000 }],
      ["does not settle a day with a movement of the next one, in the other order", [cash(row("11:00:00", "10.00", "90.00"), row("11:30:00", "10.00", "100.00"), row("05-08 12:00:00", "-30.00", "70.00")), cash(row("05-04 12:00:00", "-10.00", "100.00"), row("12:00:00"), row("12:30:00", "-10.00", "80.00"))],
        { "05-04": 10000, "05-08": 7000 }, { "05-04": 10000, "05-08": 7000 }],
      ["does not guess around midnight from three separate statements", [cash(row("05-06 23:20:00", "-20.00", "90.00")), cash(row("05-06 23:00:00", "20.00", "100.00")), cash(row("05-07 00:40:00", "-10.00", "80.00"))],
        {}, {}],
      ["closes the evening with payments that count on it, not with an earlier one", [cash(row("22:03:00"), row("23:03:00", "-10.00", "80.00")), cash(row("22:30:00", "-20.00", "100.00"), row("05-07 00:03:00"))], {}, {}],
      ["stores none for two movements a second apart in the night when summer time ends", [cash(row("10-26 03:30:00")), cash(row("10-26 01:30:01", "-5.00", "85.00"))], {}, {}],
      ["stores none after the hour that the night prints twice", [cash(row("10-26 02:55:00"), row("10-26 02:05:00", "-5.00", "85.00"))], {}, {}],
      ["follows the file for one second although an earlier row is known", [cash(row("06:00:00", "-1.00", "100.00")),
        cash(row("02:00:00", "-2.00", "101.00"), row("06:00:00", "-1.00", "100.00"), row("10:00:00"), row("10:00:00", "-5.00", "100.00"))], { "05-06": 10000 }, { "05-06": 10000 }],
      ["stores none for two movements of one second in clocks two hours apart", [cash(row("12:00:00")), cash(row("10:00:00", "-5.00", "85.00"))], {}, {}],
      ["stores none for two movements of one second in clocks two hours apart around midnight", [cash(row("05-07 01:30:00")), cash(row("05-06 23:30:00", "-5.00", "85.00"))], { "05-06": 8500 }, { "05-06": 8500 }],
      ["stores none when a slow payment of another statement completes on the day", [cash(row("09:00:00"), row("05-07 10:00:00", "-10.00", "65.00")),
        cash(row("05-05 20:00:00", "-10.00", "100.00"), row("05-05 23:00:00", "-15.00", "75.00", { completed: "05-06 10:30:00" }))], { "05-05": 10000, "05-07": 6500 }, { "05-05": 10000, "05-07": 6500 }],
      ["does not compare UTC with London time after summer time starts", [
        cash(row("03-29 10:00:00", "-1.00", "99.00"), row("03-30 14:30:00", "-19.00", "80.00"), row("03-30 15:00:00", "-30.00", "50.00")), cash(row("03-29 10:00:00", "-1.00", "99.00"), row("03-30 15:30:00", "-19.00", "80.00"))],
        { "03-29": 9900 }, { "03-29": 9900, "03-30": 5000 }],
      ["does not compare two clocks that agreed on the day before", [
        cash(row("04-24 10:00:00", "-1.00", "99.00"), row("04-25 14:30:00", "-19.00", "80.00"), row("04-25 15:00:00", "-30.00", "50.00")), cash(row("04-24 10:00:00", "-1.00", "99.00"), row("04-25 15:30:00", "-19.00", "80.00"))],
        { "04-24": 9900 }, { "04-24": 9900, "04-25": 5000 }],
      ["closes the evening before summer time starts", [cash(row("03-29 10:00:00", "-1.00", "99.00"), row("03-29 23:30:00", "-9.00", "90.00"), row("03-31 12:00:00", "-1.00", "89.00"))],
        { "03-29": 9000, "03-31": 8900 }, { "03-29": 9000, "03-31": 8900 }],
      ["does not compare UTC with London time before summer time ends", [
        cash(row("10-25 14:30:00", "-19.00", "80.00"), row("10-25 15:00:00", "-30.00", "50.00"), row("10-26 12:00:00", "-1.00", "49.00")), cash(row("10-25 15:30:00", "-19.00", "80.00"), row("10-26 12:00:00", "-1.00", "49.00"))],
        { "10-26": 4900 }, { "10-25": 5000, "10-26": 4900 }],
      ["stores none when the last row of the day prints no balance", [cash(row("10:00:00"), row("11:00:00", "-5.00", ""))], {}, {}]
    ])("%s", async (_, statements, undecided, joined) => {
      const { balances, decide } = await ledger(...statements);
      expect(await balances()).toEqual(undecided);
      await decide("same");
      expect(await balances()).toEqual(joined);
    });

    it("keeps the closing balance after the first statement is deleted", async () => {
      const { decide, owner, imports, balances } = await ledger(cash(row("10:00:00"), row("10:05:00", "-10.00", "80.00")),
        cash(row("10:30:00", "-20.00", "105.00"), row("10:40:00", "-5.00", "100.00"), row("11:00:00"), row("11:05:00", "-10.00", "80.00")));
      await decide("same");
      await owner.deleteImport(imports[0]!.id);
      expect(await balances()).toEqual({ "05-06": 8000 });
    });
  });
});
