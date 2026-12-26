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

const deposit = "8 Aug 2026,Deposit to 'Instant Access Savings',,€10.00,,€10.00";
const csv = ["Date,Description,Gross Interest Rate Earned,Money in,Money out,Balance", deposit,
  "8 Aug 2026,Withdrawal from 'Instant Access Savings',,,€10.00,€0.00", deposit].join("\n");

it("counts a second deposit even when it restores the same balance", () => {
  const file = statement(csv);
  expect(new Set(file.transactions.map((row) => row.sourceKey)).size).toBe(3);
  expect(file.transactions.reduce((sum, row) => sum + row.amountMinor, 0)).toBe(1000);
});

describe.skipIf(!enabled)("savings imports", () => {
  it("preserves both deposits across replay and overlapping uploads", async () => {
    const subject = crypto.randomUUID();
    const owner = postgresMoneyRepository(sql).owner(subject);
    const file = statement(csv);
    expect((await owner.commitImport(file)).insertedCount).toBe(3);
    expect((await owner.commitImport(file)).replay).toBe(true);
    expect((await owner.commitImport(statement(csv + "\n"))).insertedCount).toBe(0);
    expect((await sql`select count(*)::int as rows, sum(amount_minor)::int as net from tools.money_transactions
      where owner_subject = ${subject}`)[0]).toMatchObject({ rows: 3, net: 1000 });
  });
});
