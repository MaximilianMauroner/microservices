import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, verifyDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { kitchenStore } from "../../../products/kitchen/repository.js";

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

describe.skipIf(!enabled)("copying recipes", () => {
  it("rolls back earlier ingredients if the next amount would change from grams to cans", async () => {
    const store = kitchenStore(sql);
    const who = { role: "admin", subject: crypto.randomUUID() } as const;
    const source = crypto.randomUUID(), target = crypto.randomUUID();
    await sql`insert into tools.kitchens (id, name, created_at) values
      (${source}, ${source}, now()), (${target}, ${target}, now())`;
    const from = await store.open(who, source);
    const into = await store.open(who, target);
    const ingredient = (name: string, unit: "g" | "can") => ({
      name, unit, section: "Food", otherGroups: [], notes: "",
      nutrition: { kcal: unit === "g" ? 100 : 400, protein: null, carbs: null, fat: null }
    });
    const salt = await from.saveIngredient(undefined, ingredient("Salt", "g"));
    const beans = await from.saveIngredient(undefined, ingredient("Beans", "g"));
    await into.saveIngredient(undefined, ingredient("Beans", "can"));
    const recipe = await from.saveRecipe(undefined, { name: "Dinner", servings: 1, minutes: null, instructions: "",
      lines: [{ ingredientId: salt.id, amount: 1, note: "" }, { ingredientId: beans.id, amount: 400, note: "" }] });
    await expect(store.copyRecipe(who, source, recipe.id, target)).rejects.toMatchObject({ code: "conflict" });
    expect(await into.recipes()).toHaveLength(0);
    expect((await into.ingredients()).map((item) => item.name)).toEqual(["Beans"]);
  });
});
