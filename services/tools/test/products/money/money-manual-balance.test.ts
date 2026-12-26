import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { postgresMoneyRepository } from "../../../products/money/money-repository.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;

describe.skipIf(!sql)("a balance entered for Trade Republic cash", () => {
  const db = sql!, owner = `owner-${randomUUID()}`, cash = randomUUID(), investment = randomUUID(), file = randomUUID();
  const money = sql && postgresMoneyRepository(sql).owner(owner);
  const row = async (account: string, day: string, cents: number, kind: "transfer" | "trade") => db`insert into tools.money_transactions ${db({
    id: randomUUID(), owner_subject: owner, account_id: account, import_id: file, source_key: randomUUID(), source_row: 2, occurred_at: `${day}T10:00:00Z`, local_date: day, description: kind,
    amount_minor: cents, fee_minor: 0, tax_minor: 0, base_amount_minor: cents, base_fee_minor: 0, base_tax_minor: 0, base_currency: "EUR", currency: "EUR", status: "completed",
    source_type: kind === "trade" ? "BUY" : "CUSTOMER_INBOUND", flow_kind: kind, category: "other", category_origin: "source"
  })}`;
  const remove = async () => { for (const table of ["money_balance_snapshots", "money_transactions", "money_accounts", "money_imports"]) await db`delete from tools.${db(table)} where owner_subject = ${owner}`; };

  beforeAll(async () => {
    await withVerifiedDisposableDatabase({
      readRelationKind: async () => (await db<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
      readValue: async () => (await db<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
    }, remove);
    await db`insert into tools.money_imports ${db({ id: file, owner_subject: owner, digest: randomUUID(), format: "portfolio_transaction_export_v1", filename: "export.csv", bytes: 1, source_row_count: 5, inserted_row_count: 5, duplicate_row_count: 0, warnings: [], committed_at: new Date(), created_by: "test" } as never)}`;
    for (const [id, role] of [[cash, "cash"], [investment, "investment"]] as const) await db`insert into tools.money_accounts ${db({ id, owner_subject: owner, provider: "portfolio_export", external_ref: `portfolio:${owner}:${role}`, display_name: role, role, currency: "EUR", created_at: new Date(), updated_at: new Date() })}`;
    await row(cash, "2026-01-10", 100_000, "transfer");
    await row(investment, "2026-02-10", -30_000, "trade");
    await row(cash, "2026-03-10", 50_000, "transfer");
    await row(cash, "2026-04-05", 10_000, "transfer");
    await row(cash, "2026-04-20", 7_000, "transfer");
  });
  afterAll(async () => { await remove(); await db.end(); });

  const balances = async () => (await money!.readCashSince("2026-01-31")).snapshots.map(({ date, valueMinor }) => [date, valueMinor]);

  it("keeps the months before it", async () => {
    const before = [["2026-01-10", 100_000], ["2026-02-10", 70_000], ["2026-03-10", 120_000]];
    expect(await balances()).toEqual([...before, ["2026-04-20", 137_000]]);
    await money!.addManualBalance({ accountId: cash, date: "2026-04-12", valueMinor: 125_000, currency: "EUR" });
    expect(await balances()).toEqual([...before, ["2026-04-05", 130_000], ["2026-04-12", 125_000]]);
    // The buy still explains why cash fell in February.
    expect((await money!.readCashSince("2026-01-31")).flows.find((day) => day.date === "2026-02-10")).toMatchObject({ accountId: cash, tradesMinor: -30_000 });
    // An earlier one counts from its own day.
    await money!.addManualBalance({ accountId: cash, date: "2026-02-20", valueMinor: 69_000, currency: "EUR" });
    expect(await balances()).toEqual([["2026-01-10", 100_000], ["2026-02-10", 70_000], ["2026-02-20", 69_000], ["2026-04-12", 125_000]]);
  });
});
