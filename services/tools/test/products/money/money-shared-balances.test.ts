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
});
