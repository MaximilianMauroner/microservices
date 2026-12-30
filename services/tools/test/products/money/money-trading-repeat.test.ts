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

function trade(quantity: string) {
  return statement("Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n" +
    `2026-01-02T12:00:00.000Z,AAPL,BUY - MARKET,${quantity},USD 100,USD -100,USD,1`);
}

it("uses the parsed trade for identity", () => {
  const key = trade("1").transactions[0]!.tradingMatchKey;
  expect(trade("1.00").transactions[0]!.tradingMatchKey).toBe(key);
  expect(trade("2").transactions[0]!.tradingMatchKey).not.toBe(key);
});

describe.skipIf(!enabled)("overlapping trading statements", () => {
  it.each(["1", "1.00"])("matches legacy quantity %s in preview and commit", async (quantity) => {
    const subject = crypto.randomUUID();
    const owner = postgresMoneyRepository(sql).owner(subject);
    await owner.commitImport(trade(quantity));
    const next = trade(quantity === "1" ? "1.00" : "1");
    expect(await owner.existingSourceKeys(next)).toContain(next.transactions[0]!.sourceKey);
    expect((await owner.commitImport(next)).insertedCount).toBe(0);
    expect((await owner.existingSourceKeys({ ...next, transactions: [...trade(quantity).transactions, ...next.transactions] })).size).toBe(1);
    expect((await sql`select e.quantity::int as shares, t.base_amount_minor::int as debit
      from tools.money_transactions t join tools.money_investment_events e on e.transaction_id = t.id
      where t.owner_subject = ${subject}`).map((row) => ({ ...row }))).toEqual([{ shares: 1, debit: -10000 }]);
  });
});
