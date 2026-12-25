import { randomUUID } from "node:crypto";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { applyAppActions } from "../../../products/kitchen/actions.js";
import type { RecipeInput, RecipeLineInput } from "../../../products/kitchen/domain.js";
import { kitchenStore } from "../../../products/kitchen/repository.js";

const who = { role: "admin", subject: "cook" } as const;
const MISSING = { code: "not_found", message: "This ingredient does not exist." };
const recipeOf = (lines: readonly RecipeLineInput[], extra: Partial<RecipeInput> = {}): RecipeInput => ({ name: "Soup", servings: 2, minutes: null, instructions: "", lines, ...extra });
const lineFor = (ingredientId: string, index = 0): RecipeLineInput => ({ ingredientId, amount: index + 1, note: "" });

/** Counts the statements one change sends, without a database. Only an awaited query is sent; a nested fragment is not. */
async function statements(change: (scope: Awaited<ReturnType<ReturnType<typeof kitchenStore>["open"]>>, lines: RecipeLineInput[]) => Promise<unknown>, count: number) {
  const sent: string[] = [];
  const row = { id: randomUUID(), name: "Soup", servings: 2, updated_at: 0, cooked_at: null, custom_servings: null, day: "2026-12-25" };
  const tag = (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    return { then: (done: (rows: unknown[]) => unknown, failed: (error: unknown) => unknown) => {
      sent.push(text);
      const found = /from tools\.(kitchens|kitchen_plan_entries)|select id, name, servings/.test(text) || text === "? and e.id = ?" || text === "? and i.id = ? group by i.id";
      return Promise.resolve(found ? [row] : []).then(done, failed);
    } };
  };
  const sql = Object.assign(tag, { begin: (work: (inner: unknown) => unknown) => work(tag) }) as unknown as Sql;
  const scope = await kitchenStore(sql).open(who, randomUUID());
  sent.length = 0;
  await change(scope, Array.from({ length: count }, (_, index) => lineFor(randomUUID(), index)));
  return sent.length;
}

describe("Kitchen line statements", () => {
  it.each<[string, Parameters<typeof statements>[0], number]>([
    // The name check, the ingredient check, the recipe, its lines, and the two reads of the answer.
    ["a new recipe", (scope, lines) => scope.saveRecipe(undefined, recipeOf(lines)), 6],
    // Also two reads of the old recipe and the removal of its lines.
    ["a changed recipe", (scope, lines) => scope.saveRecipe(randomUUID(), recipeOf(lines)), 9],
    ["a restored meal", (scope, lines) => scope.plan({ day: "2026-12-25", meal: "dinner", recipeId: randomUUID(), servings: 2, restore: { cookedAt: null, lines } }), 7],
    ["a customized meal", (scope, lines) => scope.customizePlan(randomUUID(), lines), 7],
  ])("sends the same number for %s with 1, 12, and 200 lines", async (_name, change, expected) => {
    expect([await statements(change, 1), await statements(change, 12), await statements(change, 200)]).toEqual([expected, expected, expected]);
  });
});

/** The database suite runs only against a confirmed, disposable loopback PostgreSQL. */
function loopbackDatabaseUrl(url: string | undefined) {
  if (!url) return undefined;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
  return url;
}
const databaseUrl = loopbackDatabaseUrl(process.env.TEST_DATABASE_URL);
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 4 }) : undefined;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.kitchens, tools.kitchen_applied_actions cascade`; });
});

afterAll(async () => { await sql?.end(); });

describe.skipIf(!sql)("Kitchen lines in PostgreSQL", () => {
  async function kitchenWith(count: number) {
    const store = kitchenStore(sql!);
    const { id } = await store.admin(who).create(`Kitchen ${randomUUID()}`);
    const ids = Array.from({ length: count }, () => randomUUID());
    if (count) await sql!`insert into tools.kitchen_ingredients (id, kitchen_id, name, unit, section, updated_at)
      select ingredient, ${id}, 'Ingredient ' || ingredient, 'g', '', now() from unnest(${ids}::uuid[]) as ingredient`;
    return { store, id, ids, scope: await store.open(who, id) };
  }
  const written = (lines: readonly RecipeLineInput[]) => lines.map(({ ingredientId, amount, note }) => ({ ingredientId, amount, note }));

  it("keeps the order, amounts, and notes of every line", async () => {
    const { scope, ids } = await kitchenWith(200);
    const notes = ['Quote " slash \\ {brace}, NULL', "NULL", "", "Grüße 🍞\nsecond line", "'; drop"];
    const amounts = [0.001, 0.1, 333.333, 1_000_000, 7];
    const lines = ids.map((ingredientId, index) => ({ ingredientId, amount: amounts[index % 5]!, note: notes[index % 5]! })).reverse();
    const saved = await scope.saveRecipe(undefined, recipeOf(lines));
    expect(written(saved.lines)).toEqual(lines);
    const changed = [lines[7]!, lines[3]!];
    expect(written((await scope.saveRecipe(saved.id, recipeOf(changed))).lines)).toEqual(changed);
    const meal = await scope.plan({ day: "2026-12-25", meal: "dinner", recipeId: saved.id, servings: 2, restore: { cookedAt: null, lines } });
    expect(written(meal.lines)).toEqual(lines);
    expect(written((await scope.customizePlan(meal.id, changed)).lines)).toEqual(changed);
    expect(await sql!`select position from tools.kitchen_plan_lines order by position`).toEqual([{ position: 0 }, { position: 1 }]);
    expect((await scope.saveRecipe(saved.id, recipeOf([]))).lines).toEqual([]);
    expect((await scope.customizePlan(meal.id, [])).lines).toEqual([]);
  });

  it("refuses a missing, foreign, or malformed ingredient anywhere in the list, and changes nothing", async () => {
    const { scope, ids } = await kitchenWith(3);
    const other = await kitchenWith(1);
    const saved = await scope.saveRecipe(undefined, recipeOf(ids.map(lineFor)));
    for (const wrong of [randomUUID(), other.ids[0]!, "not-a-uuid", ""]) {
      for (const list of [[wrong, ids[0]!, ids[1]!], [ids[0]!, ids[1]!, wrong]]) {
        const lines = list.map(lineFor);
        await expect(scope.saveRecipe(saved.id, recipeOf(lines, { name: "New" }))).rejects.toMatchObject(MISSING);
        await expect(scope.plan({ day: "2026-12-25", meal: "dinner", recipeId: saved.id, servings: 2, restore: { cookedAt: null, lines } })).rejects.toMatchObject(MISSING);
      }
    }
    expect(await scope.recipes()).toEqual([saved]);
    expect(await scope.planFrom("2026-01-01")).toEqual([]);
  });

  it("reports a name clash first, then an ingredient, then an unknown recipe", async () => {
    const { scope, ids } = await kitchenWith(1);
    await scope.saveRecipe(undefined, recipeOf([]));
    const wrong = [lineFor(randomUUID())];
    await expect(scope.saveRecipe(randomUUID(), recipeOf(wrong))).rejects.toMatchObject({ code: "conflict" });
    await expect(scope.saveRecipe(randomUUID(), recipeOf(wrong, { name: "Stew" }))).rejects.toMatchObject(MISSING);
    await expect(scope.saveRecipe(randomUUID(), recipeOf([lineFor(ids[0]!)], { name: "Stew" }))).rejects.toMatchObject({ code: "not_found", message: "This recipe does not exist." });
  });

  it("rejects one ingredient sent twice, also in another letter case, and keeps the old recipe", async () => {
    const { store, id, scope, ids } = await kitchenWith(2);
    const saved = await scope.saveRecipe(undefined, recipeOf(ids.map(lineFor)));
    await expect(scope.saveRecipe(saved.id, recipeOf([lineFor(ids[0]!), lineFor(ids[0]!)]))).rejects.toThrow("Each ingredient can appear once.");
    const lines = [lineFor(ids[1]!), lineFor(ids[1]!.toUpperCase())];
    await expect(scope.saveRecipe(saved.id, recipeOf(lines))).rejects.toMatchObject({ code: "23505" });
    const now = new Date();
    const [result] = await applyAppActions(store, who, { actions: [{ clientActionId: randomUUID(), kitchenId: id, queuedAt: now.toISOString(), action: { type: "recipe.save", id: saved.id, ...recipeOf(lines) } }] }, now);
    expect(result).toMatchObject({ status: "rejected", message: "This change no longer fits the kitchen. Someone else changed the same thing." });
    expect(await scope.recipe(saved.id)).toEqual(saved);
  });

  it("rejects a customized meal with a wrong ingredient, keeps its lines, and applies the next queued change", async () => {
    const { store, id, scope, ids } = await kitchenWith(3);
    const other = await kitchenWith(1);
    const saved = await scope.saveRecipe(undefined, recipeOf(ids.map(lineFor)));
    const meal = await scope.plan({ day: "2026-12-25", meal: "dinner", recipeId: saved.id, servings: 2, restore: { cookedAt: null, lines: [lineFor(ids[2]!)] } });
    const twice = [ids[0]!, ids[0]!.toUpperCase()];
    const absent = "This ingredient does not exist.";
    const clash = "This change no longer fits the kitchen. Someone else changed the same thing.";
    const now = new Date();
    for (const [index, [list, message]] of ([
      [["not-a-uuid"], absent], [[ids[0]!, ""], absent], [[...twice, "not-a-uuid"], absent],
      [[randomUUID(), ids[0]!], clash], [[ids[0]!, other.ids[0]!], clash], [twice, clash], [[randomUUID(), ...twice], clash],
    ] as [string[], string][]).entries()) {
      const queued = (action: unknown) => ({ clientActionId: randomUUID(), kitchenId: id, queuedAt: now.toISOString(), action });
      const results = await applyAppActions(store, who, { actions: [
        queued({ type: "plan.customize", id: meal.id, lines: list.map(lineFor) }),
        queued({ type: "stock.set", ingredientId: ids[1]!, amount: index + 1 }),
      ] }, now);
      expect(results, list.join()).toMatchObject([{ status: "rejected", message }, { status: "applied" }]);
      expect(await scope.planFrom("2026-01-01")).toEqual([meal]);
    }
  });

  it("keeps one complete version when two people save the same recipe at once", async () => {
    const { scope, ids } = await kitchenWith(40);
    const { id } = await scope.saveRecipe(undefined, recipeOf([]));
    const versions = [ids.slice(0, 30), ids.slice(10).reverse()].map((list, index) => recipeOf(list.map(lineFor), { instructions: `Version ${index}` }));
    for (let round = 0; round < 10; round += 1) {
      await Promise.all(versions.map((version) => scope.saveRecipe(id, version)));
      const { instructions, lines } = await scope.recipe(id);
      expect(written(lines)).toEqual(versions.find((version) => version.instructions === instructions)!.lines);
    }
  });
});
