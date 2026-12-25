import { randomUUID } from "node:crypto";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { createSealer } from "../../../platform/security/sealed.js";
import type { FoodEntry, WeightReading } from "../../../products/bodyshop/domain.js";
import { bodyshopStore, type ImportRecords } from "../../../products/bodyshop/repository.js";

const sealer = createSealer(Buffer.alloc(32, 7), "bodyshop");
const owner = "import-owner";
const entry = (index: number, extra: Partial<FoodEntry> = {}): FoodEntry => ({
  id: randomUUID(), day: "2026-09-22", time: null, meal: "Lunch", food: `Food ${index}`, amount: 100, unit: "g", source: "Saved food", notes: "",
  reference: null, range: null, fiberRange: null, createdAt: "2026-09-22T12:00:00.000Z", updatedAt: "2026-09-22T12:00:00.000Z", ...extra
});
const weight = (): WeightReading => ({ id: randomUUID(), day: "2026-09-22", kg: 80, time: null, notes: "", source: "Scale" });
const entries = (count: number, extra: Partial<FoodEntry> = {}) => Array.from({ length: count }, (_, index) => ({ record: entry(index, extra), source: `Food Log!${index + 2}` }));

/** Counts the statements an import sends, without a database. */
async function statements(records: ImportRecords) {
  const sent: { text: string; values: unknown[] }[] = [];
  const tag = async (strings: TemplateStringsArray, ...values: unknown[]) => { sent.push({ text: strings.join("?"), values }); return []; };
  const sql = Object.assign(tag, { begin: (work: (inner: unknown) => unknown) => work(tag) }) as unknown as Sql;
  await bodyshopStore(sql, sealer).owner(owner).commitImport("digest", {}, records);
  const inserts = sent.filter(({ text }) => text.includes("insert into tools.bodyshop_records"));
  return { total: sent.length, inserts, rows: inserts.map(({ values }) => (values.find(Array.isArray) as unknown[]).length) };
}

describe("Bodyshop import statements", () => {
  it("sends 100 rows per statement, across kinds", async () => {
    const { total, rows } = await statements({ entry: entries(1500), weight: [{ record: weight(), source: "Weight!2" }] });
    expect(rows).toEqual([...Array<number>(15).fill(100), 1]);
    // The lock, the replay check, the retirement of the previous import, and the receipt.
    expect(total).toBe(rows.length + 4);
  });

  it("sends no insert for an empty import", async () => {
    expect((await statements({ entry: [] })).rows).toEqual([]);
  });

  it("limits a statement by payload size, and sends one larger record alone", async () => {
    const { inserts, rows } = await statements({ entry: [...entries(20, { notes: "n".repeat(30_000) }), ...entries(1, { notes: "n".repeat(400_000) }), ...entries(1)] });
    expect(rows.reduce((sum, count) => sum + count, 0)).toBe(22);
    expect(rows.slice(-2)).toEqual([1, 1]);
    for (const { values } of inserts.slice(0, -2)) expect(values.filter(Array.isArray).flat().join("").length).toBeLessThan(300_000);
  });
});

/** The database suite runs only against a confirmed, disposable loopback PostgreSQL. */
function loopbackDatabaseUrl(url: string | undefined) {
  if (!url) return undefined;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
  return url;
}
const databaseUrl = loopbackDatabaseUrl(process.env.TEST_DATABASE_URL);
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 3 }) : undefined;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.bodyshop_records, tools.bodyshop_imports`; });
});

afterAll(async () => { await sql?.end(); });

describe.skipIf(!sql)("Bodyshop import repository", () => {
  const stored = () => sql!<{ id: string; owner_subject: string; kind: string; record_id: string; revision: number; current: boolean; removed: boolean; day: string | null; payload: string; import_id: string; source: string; at_import: boolean }[]>`
    select r.*, r.day::text as day, r.created_at = i.created_at as at_import from tools.bodyshop_records r
    join tools.bodyshop_imports i on i.id = r.import_id order by r.change_sequence`;

  it("stores every row in record order with the fields a single insert writes", async () => {
    const records = {
      entry: [...entries(250), { record: entry(250, { day: "2026-02-28", notes: 'Quote " slash \\ {brace}, NULL\n🍞' }), source: 'Odd "x", {\\}' }],
      weight: [{ record: weight(), source: "Weight!2" }],
      setting: [{ record: { id: randomUUID(), label: "Goal", value: 1, unit: "", notes: "", order: 2 }, source: "NULL" }],
    } satisfies ImportRecords;
    await bodyshopStore(sql!, sealer).owner(owner).commitImport("digest", { ok: true }, records);

    const expected = Object.entries(records).flatMap(([kind, list]) => list.map(({ record, source }) => ({ kind, record, source })));
    const rows = await stored();
    expect(rows).toHaveLength(expected.length);
    rows.forEach((row, index) => {
      const { kind, record, source } = expected[index]!;
      expect(row).toMatchObject({ owner_subject: owner, kind, record_id: record.id, revision: 1, current: true, removed: false, day: "day" in record ? record.day : null, source, at_import: true });
      expect(sealer.open(row.payload, `${owner}:${kind}:${row.id}`)).toEqual(record);
    });
  });

  it("keeps the previous import current when a late batch fails", async () => {
    const scope = bodyshopStore(sql!, sealer).owner(owner);
    await scope.commitImport("first", {}, { entry: entries(3) });
    const before = await stored();
    const broken = [...entries(249), { record: entry(249, { id: "not-a-uuid" }), source: "Food Log!251" }];
    await expect(scope.commitImport("second", {}, { entry: broken })).rejects.toThrow();
    expect(await stored()).toEqual(before);
    expect(await scope.imports()).toHaveLength(1);
  });

  it("writes the same file once when two uploads race, and replaces it with the next file", async () => {
    const scope = bodyshopStore(sql!, sealer).owner(owner);
    const records = { entry: entries(250) };
    const results = await Promise.all([scope.commitImport("same", { n: 1 }, records), scope.commitImport("same", { n: 1 }, records)]);
    expect(results.map(({ replay }) => replay).sort()).toEqual([false, true]);
    expect(await scope.list("entry")).toHaveLength(250);
    await scope.commitImport("next", {}, { entry: entries(2) });
    expect(await scope.list("entry")).toHaveLength(2);
  });
});
