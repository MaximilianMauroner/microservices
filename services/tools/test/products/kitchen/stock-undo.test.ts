import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { applyKitchenAction, type KitchenAction } from "../../../products/kitchen/actions.js";
import { STOCK_CHANGED } from "../../../products/kitchen/domain.js";
import { kitchenStore } from "../../../products/kitchen/repository.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 4 }) : undefined;

const anna = { role: "admin", subject: "phone-a" } as const;
const ben = { role: "admin", subject: "phone-b" } as const;
const refused = { code: "conflict", message: STOCK_CHANGED };

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.kitchens, tools.kitchen_applied_actions cascade`; });
});
afterAll(async () => { await sql?.end(); });

/** A kitchen with 100 g of each named ingredient, and the changes that two phones send to it. */
async function pantry(...names: string[]) {
  const store = kitchenStore(sql!);
  const { id } = await store.admin(anna).create("Home");
  const scope = await store.open(anna, id);
  const ids: string[] = [];
  for (const name of names) {
    const item = await scope.ingredientNamed(name, "g");
    await scope.setStock(item.id, 100);
    ids.push(item.id);
  }
  const set = (ingredientId: string, from: number, to: number, undoOf?: string) =>
    ({ type: "stock.set", ingredientId, amount: to, expected: { amount: from, unit: "g" }, operationId: randomUUID(), ...(undoOf && { undoOf }) }) satisfies KitchenAction;
  return {
    ids, set, scope,
    send: (who: typeof anna | typeof ben, action: KitchenAction) => applyKitchenAction(store, who, id, action),
    amounts: async () => (await sql!<{ amount: number }[]>`select s.amount from tools.kitchen_stock s join tools.kitchen_ingredients i on i.id = s.ingredient_id order by i.name`).map((row) => row.amount)
  };
}

describe.skipIf(!sql)("Used up and its Undo on two phones", () => {
  it("clears and restores untouched stock, and only once", async () => {
    const { ids: [rice], set, send, amounts } = await pantry("Rice");
    const clear = set(rice!, 100, 0);
    await send(anna, clear);
    expect(await amounts()).toEqual([0]);
    await send(anna, set(rice!, 0, 100, clear.operationId));
    expect(await amounts()).toEqual([100]);
    await send(ben, set(rice!, 100, 0));
    await expect(send(anna, set(rice!, 0, 100, clear.operationId))).rejects.toMatchObject(refused);
    expect(await amounts()).toEqual([0]);
  });

  it("refuses to clear stock that the other phone topped up", async () => {
    const { ids: [rice], set, send, amounts } = await pantry("Rice");
    await send(ben, { type: "stock.add", ingredientId: rice!, amount: 50, unit: "g", operationId: randomUUID() });
    await expect(send(anna, set(rice!, 100, 0))).rejects.toMatchObject(refused);
    expect(await amounts()).toEqual([150]);
  });

  it("refuses an Undo after the other phone added stock, also when that stock is used up again", async () => {
    const { ids: [rice], set, send, amounts } = await pantry("Rice");
    const clear = set(rice!, 100, 0);
    await send(anna, clear);
    await send(ben, { type: "stock.add", ingredientId: rice!, amount: 50, unit: "g", operationId: randomUUID() });
    await expect(send(anna, set(rice!, 0, 100, clear.operationId))).rejects.toMatchObject(refused);
    expect(await amounts()).toEqual([50]);
    await send(ben, set(rice!, 50, 0));
    await expect(send(anna, set(rice!, 0, 100, clear.operationId))).rejects.toMatchObject(refused);
    expect(await amounts()).toEqual([0]);
  });

  it("applies a retried Used up once, also after the same amount was bought again", async () => {
    const { ids: [rice], set, send, amounts } = await pantry("Rice");
    const clear = set(rice!, 100, 0);
    await send(anna, clear);
    await expect(send(anna, clear)).resolves.toEqual({ status: "applied" });
    await send(ben, { type: "stock.add", ingredientId: rice!, amount: 100, unit: "g", operationId: randomUUID() });
    await expect(send(anna, clear)).resolves.toEqual({ status: "applied" });
    expect(await amounts()).toEqual([100]);
  });

  it("applies a retried Undo once, also after the stock was used up again", async () => {
    const { ids: [rice], set, send, amounts } = await pantry("Rice");
    const clear = set(rice!, 100, 0);
    await send(anna, clear);
    const undo = set(rice!, 0, 100, clear.operationId);
    await send(anna, undo);
    await send(ben, set(rice!, 100, 0));
    await expect(send(anna, undo)).resolves.toEqual({ status: "applied" });
    expect(await amounts()).toEqual([0]);
  });

  it("lets one of two phones clear the same stock, and the other cannot bring it back", async () => {
    const { ids: [rice], set, send, amounts } = await pantry("Rice");
    const clears = [set(rice!, 100, 0), set(rice!, 100, 0)];
    const results = await Promise.allSettled([send(anna, clears[0]!), send(ben, clears[1]!)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const loser = results[0]!.status === "rejected" ? 0 : 1;
    await expect(send([anna, ben][loser]!, set(rice!, 0, 100, clears[loser]!.operationId))).rejects.toMatchObject(refused);
    expect(await amounts()).toEqual([0]);
  });

  it("keeps several ingredients and purchases apart", async () => {
    const { ids: [oats, rice], set, send, amounts } = await pantry("Oats", "Rice");
    await send(anna, { type: "stock.add", ingredientId: rice!, amount: 25, unit: "g", operationId: randomUUID() });
    const clears = [set(oats!, 100, 0), set(rice!, 125, 0)];
    for (const clear of clears) await send(anna, clear);
    await send(ben, { type: "stock.add", ingredientId: oats!, amount: 40, unit: "g", operationId: randomUUID() });
    await expect(send(anna, set(oats!, 0, 100, clears[0]!.operationId))).rejects.toMatchObject(refused);
    // A receipt for one ingredient does not open another.
    await expect(send(anna, set(rice!, 0, 125, clears[0]!.operationId))).rejects.toMatchObject(refused);
    await send(anna, set(rice!, 0, 125, clears[1]!.operationId));
    expect(await amounts()).toEqual([40, 125]);
  });

  it("refuses to clear or restore stock that is already zero", async () => {
    const { ids: [rice], set, send, scope, amounts } = await pantry("Rice");
    await scope.setStock(rice!, 0);
    const clear = set(rice!, 100, 0);
    await expect(send(anna, clear)).rejects.toMatchObject(refused);
    await expect(send(anna, set(rice!, 0, 100, clear.operationId))).rejects.toMatchObject(refused);
    expect(await amounts()).toEqual([0]);
  });
});
