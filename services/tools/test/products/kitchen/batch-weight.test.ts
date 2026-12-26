import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { kitchenStore } from "../../../products/kitchen/repository.js";

/** The database suite runs only against a confirmed, disposable loopback PostgreSQL. */
function loopbackDatabaseUrl(url: string | undefined) {
  if (!url) return undefined;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
  return url;
}
const databaseUrl = loopbackDatabaseUrl(process.env.TEST_DATABASE_URL);
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.kitchens cascade`; });
});

afterAll(async () => { await sql?.end(); });

describe.skipIf(!sql)("a corrected cooked weight in PostgreSQL", () => {
  const perServing = { kcal: 100, protein: null, carbs: null, fat: null, fiber: null };

  /** Four servings that weigh 1,000 g, with 250 g taken. The next revision is 2. */
  async function batch() {
    const store = kitchenStore(sql!);
    const who = { role: "admin", subject: "cook" } as const;
    const { id: kitchenId } = await store.admin(who).create(`Kitchen ${randomUUID()}`);
    const kitchen = await store.open(who, kitchenId);
    const { id } = await kitchen.addLeftover({ name: "Stew", servings: 4, useBy: "2026-12-28" });
    await kitchen.correctBatch(id, { revision: 1, cookedGrams: 1000, perServing });
    await kitchen.takePortion(id, 250, "g", 2);
    const servings = async () => (await kitchen.leftovers()).find((one) => one.id === id)?.servings;
    return { kitchen, id, servings };
  }

  it("leaves 550 g of an 800 g batch after 250 g, and not a gram more", async () => {
    const { kitchen, id, servings } = await batch();
    expect((await kitchen.correctBatch(id, { revision: 2, cookedGrams: 800, perServing })).servings).toBeCloseTo(2.75);
    expect(await servings()).toBeCloseTo(2.75);
    await expect(kitchen.takePortion(id, 551, "g", 3)).rejects.toThrow("less than this amount");
    await kitchen.takePortion(id, 550, "g", 3);
    expect(await servings()).toBeUndefined();
  });

  it("refuses a weight below what is logged and changes nothing", async () => {
    const { kitchen, id } = await batch();
    const before = await kitchen.leftovers();
    await expect(kitchen.correctBatch(id, { revision: 2, cookedGrams: 200, perServing })).rejects.toThrow("already logged");
    expect(await kitchen.leftovers()).toEqual(before);
  });

  it("refuses a weight below what is logged also when nothing is left", async () => {
    const { kitchen, id, servings } = await batch();
    await kitchen.takePortion(id, 750, "g", 2);
    await expect(kitchen.correctBatch(id, { revision: 2, cookedGrams: 800, perServing })).rejects.toThrow("already logged");
    await kitchen.correctBatch(id, { revision: 2, cookedGrams: 1200, perServing });
    expect(await servings()).toBeUndefined();

    // 500 g and two of four portions: at 800 g that would be four and a half.
    const mixed = await batch();
    await mixed.kitchen.takePortion(mixed.id, 250, "g", 2);
    await mixed.kitchen.takePortion(mixed.id, 2, "portion", 2);
    await expect(mixed.kitchen.correctBatch(mixed.id, { revision: 2, cookedGrams: 800, perServing })).rejects.toThrow("already logged");
  });

  it("counts servings that were eaten, and no longer after Undo", async () => {
    const eaten = await batch(), undoId = randomUUID();
    await eaten.kitchen.takePortion(eaten.id, 250, "g", 2);
    await eaten.kitchen.eatLeftover(eaten.id, 2, undoId);
    await expect(eaten.kitchen.correctBatch(eaten.id, { revision: 2, cookedGrams: 800, perServing })).rejects.toThrow("already logged");
    await eaten.kitchen.restoreLeftover(eaten.id, undoId, 2);
    expect((await eaten.kitchen.leftovers())[0]).toMatchObject({ servings: 2, batch: { logged: { grams: 500, gramServings: 2, portions: 0 } } });
    expect((await eaten.kitchen.correctBatch(eaten.id, { revision: 2, cookedGrams: 800, perServing })).servings).toBeCloseTo(1.5);

    const removed = await batch(), other = randomUUID();
    await removed.kitchen.removeLeftover(removed.id, other);
    await removed.kitchen.restoreLeftover(removed.id, other, 2);
    expect((await removed.kitchen.leftovers())[0]).toMatchObject({ servings: 3, batch: { logged: { grams: 250 } } });
  });

  it("keeps a removed batch removed, and the servings of a batch from before grams were kept", async () => {
    const removed = await batch();
    await removed.kitchen.removeLeftover(removed.id);
    await removed.kitchen.correctBatch(removed.id, { revision: 2, cookedGrams: 2000, perServing });
    expect(await removed.servings()).toBeUndefined();

    const old = await batch();
    await sql!`update tools.kitchen_leftovers set batch = batch - 'logged' where id = ${old.id}`;
    await old.kitchen.correctBatch(old.id, { revision: 2, cookedGrams: 800, perServing });
    expect(await old.servings()).toBe(3);
  });
});
