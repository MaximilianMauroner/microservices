import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  KitchenError, MEALS, addDays, nativeKitchenAction, scaledLines,
  type Ingredient, type KitchenSnapshot, type KitchenSync, type Recipe, type RecipeLine,
} from "@tools-platform/service/kitchen-contract";
import { compareText } from "../compare";
import type { OutboxItem, QueuedAction } from "./model";
import { project, reducers } from "./project";

vi.mock("@tools-platform/service/kitchen-contract", async (original) => {
  const contract = await original<typeof import("@tools-platform/service/kitchen-contract")>();
  return { ...contract, scaledLines: vi.fn(contract.scaledLines) };
});

const TODAY = "2026-11-05";
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// The reference: rebuild every derived field after every change, with plain scans.

function get<T extends { id: string }>(items: readonly T[], key: string): T {
  const item = items.find((one) => one.id === key);
  if (!item) throw new KitchenError("Missing.", "not_found");
  return item;
}

function rebuild(kitchen: KitchenSnapshot): KitchenSnapshot {
  const named = (lines: readonly RecipeLine[]) => lines.map((line) => {
    const { name, unit } = get(kitchen.ingredients, line.ingredientId);
    return { ...line, ingredient: name, unit };
  });
  const recipes = kitchen.recipes.map((recipe) => ({ ...recipe, lines: named(recipe.lines) }));
  return {
    ...kitchen,
    ingredients: kitchen.ingredients.map((one) => ({
      ...one, recipeCount: kitchen.recipes.filter((recipe) => recipe.lines.some((line) => line.ingredientId === one.id)).length,
    })),
    recipes,
    plan: kitchen.plan.map((entry) => {
      const recipe = get(recipes, entry.recipeId);
      return { ...entry, recipe: recipe.name, lines: entry.custom ? named(entry.lines) : scaledLines(recipe, entry.servings) };
    }),
    stock: kitchen.stock.filter((item) => item.amount > 0).map((item) => {
      const { name, unit, section } = get(kitchen.ingredients, item.ingredientId);
      return { ...item, ingredient: name, unit, section };
    }),
  };
}

const PORTION_CHANGES = ["leftover.eat", "leftover.remove", "leftover.restore", "batch.log", "batch.correct", "batch.correctDiary"];
const CREATES: Record<string, "ingredients" | "recipes" | "plan" | "leftovers" | "extras"> = {
  "ingredient.scan": "ingredients", "ingredient.save": "ingredients", "recipe.save": "recipes", "plan.add": "plan", "leftover.add": "leftovers", "extra.add": "extras",
};
type Outcome = "applied" | "refused" | "refused while deriving";

function reference(snapshot: KitchenSync, outbox: readonly OutboxItem[], local: boolean, seen: (type: string, outcome: Outcome) => void): KitchenSync {
  const kitchens = [...snapshot.kitchens];
  for (const item of [...outbox].sort((a, b) => a.seq - b.seq)) {
    const index = kitchens.findIndex((one) => one.kitchen.id === item.kitchenId);
    const parsed = nativeKitchenAction.safeParse(item.action);
    if (index === -1 || !parsed.success || parsed.data.type === "recipe.copy") continue;
    const before = kitchens[index]!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one loose shape keeps the reference short
    const action: any = { ...parsed.data, createId: ("createId" in parsed.data && parsed.data.createId) || `local:${item.clientActionId}` };
    if (item.action.type === "leftover.restore") action.preview = item.action.preview;
    if (action.type === "plan.cook") action.leftover ??= { useBy: addDays(item.queuedAt.slice(0, 10), 3) };
    const list = CREATES[action.type];
    if (list && !action.id && kitchens.some((one) => one[list].some((row) => row.id === action.createId))) continue;
    const receipts = before.stockUndo ?? [];
    if (local && action.undoOf && !receipts.includes(action.undoOf)) continue;
    let reduced = false;
    try {
      let next: KitchenSnapshot = (reducers[action.type as QueuedAction["type"]] as (kitchen: KitchenSnapshot, action: unknown) => KitchenSnapshot)(before, action);
      reduced = true;
      if (next !== before && PORTION_CHANGES.includes(action.type)) {
        const portionUndo = (before.portionUndo ?? []).filter((row) => row.id !== action.id);
        if (action.type !== "leftover.restore" && action.undoId) portionUndo.push({ id: action.id, token: action.undoId });
        next = { ...next, portionUndo: portionUndo.slice(-20) };
      }
      next = rebuild(next);
      if (local && action.operationId) next = { ...next, stockUndo: [...receipts, action.operationId].slice(-20) };
      else if (local && action.undoOf) next = { ...next, stockUndo: receipts.filter((one) => one !== action.undoOf) };
      if (action.type === "plan.cook") next = { ...next, plan: next.plan.map((entry) => entry.id === action.id ? { ...entry, cookedAt: item.queuedAt } : entry) };
      kitchens[index] = next;
      seen(action.type, "applied");
    } catch (error) {
      if (!(error instanceof KitchenError)) throw error;
      seen(action.type, reduced ? "refused while deriving" : "refused");
    }
  }
  const name = (a: { name: string }, b: { name: string }) => compareText(a.name.toLowerCase(), b.name.toLowerCase());
  return { ...snapshot, kitchens: kitchens.map((one) => ({
    ...one,
    ingredients: [...one.ingredients].sort(name),
    recipes: one.recipes.map((recipe) => ({ ...recipe, updatedAt: recipe.updatedAt || `${snapshot.today}T00:00:00.000Z` })).sort(name),
    plan: one.plan.filter((entry) => entry.day >= snapshot.planFrom).sort((a, b) => compareText(a.day, b.day) || MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal)),
    stock: [...one.stock].sort((a, b) => compareText(a.section, b.section) || compareText(a.ingredient.toLowerCase(), b.ingredient.toLowerCase())),
    leftovers: [...one.leftovers].sort((a, b) => compareText(a.useBy, b.useBy)),
  })) };
}

/** A repeatable random source. */
function dice(seed: number) {
  let state = seed;
  const below = (n: number): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  return { below, chance: (percent: number) => below(100) < percent, pick: <T,>(items: readonly T[]): T => items[below(items.length)]! };
}
type Dice = ReturnType<typeof dice>;

function kitchen(n: number, ingredientCount: number, recipeCount: number, planCount: number): KitchenSnapshot {
  const ingredients: Ingredient[] = Array.from({ length: ingredientCount }, (_, i) => ({
    id: id(n + i), name: `Food ${i}`, unit: i % 3 ? "g" : "ml", section: `Group ${i % 3}`, otherGroups: [],
    nutrition: { kcal: i % 4 ? 100 + i : null, protein: 5, carbs: 10, fat: 2 }, notes: "", recipeCount: 0,
    ...(i % 5 === 0 && { product: { code: `code-${i}`, brand: "", quantity: "" } }),
  }));
  const line = (i: number, amount: number): RecipeLine => ({ ingredientId: ingredients[i % ingredientCount]!.id, ingredient: ingredients[i % ingredientCount]!.name, unit: ingredients[i % ingredientCount]!.unit, amount, note: "" });
  const recipes: Recipe[] = Array.from({ length: recipeCount }, (_, i) => ({
    id: id(n + 1000 + i), name: `Dish ${i}`, servings: 2, minutes: null, instructions: "", updatedAt: "2026-10-01T00:00:00.000Z", lines: [line(i, 100), line(i + 1, 33), line(i + 3, 7)],
  }));
  return rebuild({
    kitchen: { id: id(n + 9000), name: "Home", mcpEnabled: false, hidden: false, members: [], groups: ["Group 0"] }, ingredients, recipes,
    plan: Array.from({ length: planCount }, (_, i) => ({
      id: id(n + 2000 + i), day: addDays(TODAY, i % 4), meal: MEALS[i % 4]!, recipeId: recipes[i % recipeCount]!.id, recipe: "", servings: 1 + i % 3, cooked: i % 5 === 4,
      custom: i % 4 === 3, ...(i % 4 === 3 && { customBasis: { servings: 1, lines: [line(i, 50)] } }), lines: [line(i, 50)],
    })),
    stock: ingredients.slice(0, Math.ceil(ingredientCount / 2)).map((one) => ({ ingredientId: one.id, ingredient: "", unit: one.unit, section: "", amount: 150 })),
    leftovers: [{ id: id(n + 3000), name: "Soup", servings: 3, useBy: "2026-11-07" }], extras: [{ id: id(n + 4000), name: "Milk", everyWeek: true, boughtWeek: null }],
  });
}

/** Snapshots a phone can hold although the server never sends them: old names and counts, or rows that point at nothing. */
const DAMAGE: readonly ((one: KitchenSnapshot) => KitchenSnapshot)[] = [
  (one) => one, (one) => one, (one) => one,
  (one) => ({ ...one, ingredients: one.ingredients.map((row, i) => ({ ...row, name: `Renamed ${i}`, section: "Moved", recipeCount: 0 })) }),
  (one) => ({ ...one, recipes: one.recipes.map((row) => ({ ...row, servings: 4 })), stock: one.stock.map((row, i) => i ? row : { ...row, amount: 0 }) }),
  (one) => ({ ...one, stock: [...one.stock, { ...one.stock[0]!, ingredientId: id(777) }] }),
  (one) => ({ ...one, plan: one.plan.map((row, i) => i ? row : { ...row, recipeId: id(777) }) }),
  (one) => ({ ...one, recipes: one.recipes.map((row, i) => i ? row : { ...row, lines: [{ ...row.lines[0]!, ingredientId: id(777) }] }) }),
  (one) => ({ ...one, ingredients: [...one.ingredients, { ...one.ingredients[0]!, name: "Same ID", unit: "can" }] }),
];

type Made = Record<"ingredient" | "recipe" | "plan" | "leftover" | "extra" | "token", string[]>;

const nutrition = { kcal: 90, protein: null, carbs: 3, fat: 1 };
const perServing = { kcal: 10, protein: null, carbs: 1, fat: 1, fiber: 1 };

/** One change of each type. Targets, amounts and dates are sometimes wrong on purpose. */
const CHANGES = {
  "ingredient.save": (d, t, fresh) => ({
    type: "ingredient.save", ...(d.chance(70) ? { id: t("ingredient") } : { createId: fresh("ingredient") }), name: d.pick(["Oats", "Food 1", " ", `Food ${d.below(99)}`]),
    unit: d.pick(["g", "ml", "piece"]), section: d.pick(["Group 1", "New"]), ...nutrition, notes: "", ...(d.chance(60) && { oldPerNew: 50 }), ...(d.chance(40) && { addToRecipes: [{ recipeId: t("recipe"), amount: 3 }] }),
  }),
  "ingredient.scan": (d, t, fresh) => ({
    type: "ingredient.scan", createId: fresh("ingredient"), scan: { name: `Food ${d.below(12)}`, unit: "g", nutrition, ...(d.chance(60) && { confirmedId: t("ingredient") }), ...(d.chance(50) && { product: { code: `code-${d.below(9)}`, brand: "", quantity: "" } }) },
    ...(d.chance(60) && { stock: 20 }),
  }),
  "ingredient.delete": (_, t) => ({ type: "ingredient.delete", id: t("ingredient") }),
  "recipe.save": (d, t, fresh) => ({
    type: "recipe.save", ...(d.chance(60) ? { id: t("recipe") } : { createId: fresh("recipe") }), name: `Dish ${d.below(40)}`, servings: d.pick([0, 1, 3, 4]), minutes: null, instructions: "",
    lines: Array.from({ length: d.below(3) }, () => ({ ingredientId: t("ingredient"), amount: d.pick([0, 5, 80]), note: "" })),
  }),
  "recipe.delete": (_, t) => ({ type: "recipe.delete", id: t("recipe") }),
  "plan.add": (d, t, fresh) => ({
    type: "plan.add", createId: fresh("plan"), day: d.pick([TODAY, "2026-11-09", "2026-09-01", "2026-02-30"]), meal: d.pick(MEALS), recipeId: t("recipe"), servings: 1 + d.below(4),
    ...(d.chance(30) && { restore: { cookedAt: null, basisServings: 2, lines: [{ ingredientId: t("ingredient"), amount: 9, note: "" }] } }),
  }),
  "plan.update": (d, t) => ({ type: "plan.update", id: t("plan"), day: d.pick([TODAY, "2026-02-30"]), meal: d.pick(MEALS), servings: d.below(6) }),
  "plan.remove": (_, t) => ({ type: "plan.remove", id: t("plan") }),
  "plan.customize": (d, t) => ({ type: "plan.customize", id: t("plan"), lines: [{ ingredientId: t("ingredient"), amount: d.pick([0, 12, 60]), note: "" }] }),
  "plan.reset": (_, t) => ({ type: "plan.reset", id: t("plan") }),
  "plan.cook": (d, t, fresh) => ({ type: "plan.cook", id: t("plan"), ...(d.chance(70) && { leftover: { createId: fresh("leftover"), ...(d.chance(50) && { servings: d.below(3) }), useBy: d.pick([TODAY, "2026-02-30"]) } }) }),
  "plan.uncook": (_, t) => ({ type: "plan.uncook", id: t("plan"), batchId: t("leftover") }),
  "stock.set": (d, t, fresh) => ({ type: "stock.set", ingredientId: t("ingredient"), amount: d.pick([-1, 0, 1.23456, 150]), ...(d.chance(30) && { expected: { amount: 150, unit: "g" } }), ...receipt(d, t, fresh) }),
  "stock.subtract": (d, t, fresh) => ({ type: "stock.subtract", ingredientId: t("ingredient"), amount: d.pick([1, 150, 900]), unit: "g", ...receipt(d, t, fresh) }),
  "stock.add": (d, t, fresh) => ({ type: "stock.add", ingredientId: t("ingredient"), amount: d.pick([-1, 0, 5]), ...(d.chance(30) && { unit: "g" }), ...receipt(d, t, fresh) }),
  "leftover.add": (d, _, fresh) => ({ type: "leftover.add", createId: fresh("leftover"), name: d.pick(["Stew", " "]), servings: d.pick([1, 2.5]), useBy: "2026-11-08" }),
  "leftover.eat": (d, t, fresh) => ({ type: "leftover.eat", id: t("leftover"), servings: d.pick([0, 0.5, 1]), undoId: fresh("token") }),
  "leftover.remove": (_, t, fresh) => ({ type: "leftover.remove", id: t("leftover"), undoId: fresh("token") }),
  "leftover.restore": (d, t) => {
    const target = t("leftover");
    return { type: "leftover.restore", id: target, undoId: t("token"), revision: 1, preview: { id: target, name: "Soup", servings: d.pick([1, 3]), useBy: "2026-11-07" } };
  },
  "batch.log": (d, t) => ({ type: "batch.log", id: t("leftover"), revision: 1, amount: d.pick([0.5, 99]), unit: d.pick(["g", "portion", "portion"]), day: TODAY, meal: "Lunch", time: null }),
  "batch.correct": (d, t) => ({ type: "batch.correct", id: t("leftover"), revision: 1 + d.below(2), cookedGrams: 300, perServing }),
  "batch.correctDiary": (d, t) => ({ type: "batch.correctDiary", id: t("leftover"), revision: 1 + d.below(2), cookedGrams: null, perServing }),
  "extra.add": (d, _, fresh) => ({ type: "extra.add", createId: fresh("extra"), name: d.pick(["Tea", " "]), everyWeek: d.chance(50) }),
  "extra.mark": (d, t) => ({ type: "extra.mark", id: t("extra"), week: TODAY, bought: d.chance(50) }),
  "extra.remove": (_, t) => ({ type: "extra.remove", id: t("extra") }),
  "groups.set": (d) => ({ type: "groups.set", groups: d.chance(20) ? Array.from({ length: 51 }, (_, i) => `G${i}`) : ["Group 2", "Other", "New"] }),
} satisfies { [Type in QueuedAction["type"]]: (d: Dice, target: (kind: keyof Made) => string, fresh: (kind: keyof Made) => string) => Extract<QueuedAction, { type: Type }> };
const TYPES = Object.keys(CHANGES) as QueuedAction["type"][];

function receipt(d: Dice, target: (kind: keyof Made) => string, fresh: (kind: keyof Made) => string) {
  return d.chance(25) ? { operationId: fresh("token") } : d.chance(25) ? { undoOf: target("token") } : {};
}

function randomCase(seed: number): { snapshot: KitchenSync; outbox: OutboxItem[] } {
  const d = dice(seed);
  const kitchens = [d.pick(DAMAGE)(kitchen(10_000, 8, 5, 6)), d.pick(DAMAGE)(kitchen(20_000, 4, 2, 3))];
  const made = kitchens.map((one): Made => ({
    ingredient: one.ingredients.map((row) => row.id), recipe: one.recipes.map((row) => row.id), plan: one.plan.map((row) => row.id),
    leftover: one.leftovers.map((row) => row.id), extra: one.extras.map((row) => row.id), token: [id(5)],
  }));
  let next = 50_000;
  let cook: QueuedAction | undefined;
  const outbox = Array.from({ length: 30 }, (_, seq): OutboxItem => {
    const index = d.chance(80) ? 0 : 1;
    const target = (kind: keyof Made) => d.chance(4) ? id(999) : d.pick(made[index]![kind]);
    const fresh = (kind: keyof Made) => {
      if (d.chance(4)) return d.pick(made[index]![kind]);
      made[index]![kind].push(id(++next));
      return id(next);
    };
    // Undoing a cook needs the meal and the batch of one earlier change, which chance alone almost never picks.
    const undo = cook?.type === "plan.cook" && cook.leftover?.createId && d.chance(30) && { type: "plan.uncook" as const, id: cook.id, batchId: cook.leftover.createId };
    const action = undo || (d.chance(3) ? d.pick([{ type: "recipe.copy", id: target("recipe"), toKitchenId: id(1) }, { type: "stock.add" }, { type: "unknown" }]) as unknown as QueuedAction
      : CHANGES[d.pick(TYPES)](d, target, fresh));
    if (action.type === "plan.cook") cook = action;
    return { seq, clientActionId: id(++next), kitchenId: d.chance(2) ? id(1) : kitchens[index]!.kitchen.id, queuedAt: "2026-11-05T09:00:00.000Z", action };
  });
  // The vault can hand the changes over in any order.
  return { snapshot: { today: TODAY, planFrom: "2026-10-05", kitchens }, outbox: outbox.map((item) => ({ item, key: d.below(1000) })).sort((a, b) => a.key - b.key).map(({ item }) => item) };
}

describe("replaying queued changes", () => {
  it("matches a full rebuild after every change, for every type of change and also for refused ones", () => {
    const outcomes = new Map<string, Set<Outcome>>(TYPES.map((type) => [type, new Set()]));
    for (let seed = 1; seed <= 150; seed++) {
      const { snapshot, outbox } = randomCase(seed);
      for (const local of [false, true]) {
        const expected = reference(snapshot, outbox, local, (type, outcome) => outcomes.get(type)!.add(outcome));
        const actual = project(snapshot, outbox, local);
        // The text also pins the order of rows and keys, because the phone stores it.
        if (JSON.stringify(actual) !== JSON.stringify(expected)) expect(actual, `seed ${seed}, local ${local}`).toStrictEqual(expected);
        expect(JSON.stringify(actual) === JSON.stringify(expected), `seed ${seed}, local ${local}`).toBe(true);
      }
    }
    // The comparison proves little unless each type both changed a kitchen and was refused.
    const missing = (outcome: Outcome) => TYPES.filter((type) => !outcomes.get(type)!.has(outcome));
    expect(missing("applied")).toEqual([]);
    expect(missing("refused")).toEqual(["leftover.remove", "leftover.restore", "extra.remove"]);
    // Undoing a cook needs a cook that already worked, so by then the kitchen has no missing rows.
    expect(missing("refused while deriving")).toEqual(["plan.uncook"]);
    // About 2 s of work alone, so the default 5 s is too short on a busy machine.
  }, 30_000);

  it("refuses a stock change on a snapshot that points at a missing recipe, until a change repairs it", () => {
    const home = kitchen(10_000, 4, 2, 2);
    const broken = { today: TODAY, planFrom: "2026-10-05", kitchens: [{ ...home, plan: home.plan.map((row, i) => i ? row : { ...row, recipeId: id(777) }) }] };
    const stock: QueuedAction = { type: "stock.set", ingredientId: home.ingredients[0]!.id, amount: 7 };
    const queue = (actions: QueuedAction[]) => actions.map((action, seq): OutboxItem => ({ seq, clientActionId: id(seq + 1), kitchenId: home.kitchen.id, queuedAt: "2026-11-05T09:00:00.000Z", action }));
    const amount = (view: KitchenSync) => view.kitchens[0]!.stock.find((row) => row.ingredientId === home.ingredients[0]!.id)!.amount;
    expect(amount(project(broken, queue([stock, stock])))).toBe(150);
    expect(amount(project(broken, queue([stock, { type: "plan.remove", id: home.plan[0]!.id }, stock])))).toBe(7);
  });
});

describe("the work of a replay", () => {
  beforeEach(() => { vi.mocked(scaledLines).mockClear(); });

  const home = kitchen(10_000, 200, 60, 40);
  const recipeMeals = home.plan.filter((entry) => !entry.custom).length;
  const replay = (snapshot: KitchenSnapshot, actions: readonly QueuedAction[]) => project({ today: TODAY, planFrom: "2026-10-05", kitchens: [snapshot] },
    actions.map((action, seq) => ({ seq, clientActionId: id(seq + 1), kitchenId: home.kitchen.id, queuedAt: "2026-11-05T09:00:00.000Z", action })));
  const stock = (i: number): QueuedAction => ({ type: "stock.add", ingredientId: home.ingredients[i % 200]!.id, amount: 5 });

  it("rebuilds the kitchen once for a long queue of stock, extra and leftover changes", () => {
    const actions = Array.from({ length: 50 }, (_, i) => [stock(i), { type: "extra.mark", id: home.extras[0]!.id, week: TODAY, bought: i % 2 === 0 }, { type: "leftover.eat", id: home.leftovers[0]!.id, servings: 0.01 }] as const).flat();
    replay(home, actions);
    expect(scaledLines).toHaveBeenCalledTimes(recipeMeals);
  });

  it("rebuilds again only after a change to an ingredient, a recipe or the plan", () => {
    replay(home, [stock(0), stock(1), { type: "plan.remove", id: home.plan[3]!.id }, stock(2), { type: "recipe.delete", id: id(999) }, stock(3)]);
    // The first change and the removed custom meal. The refused delete changes nothing.
    expect(scaledLines).toHaveBeenCalledTimes(2 * recipeMeals);
  });

  it("reads each ingredient and recipe line a fixed number of times, whatever the size of the kitchen", () => {
    const reads = { ingredient: 0, line: 0 };
    const counted = <T extends object, Key extends keyof T>(row: T, key: Key, kind: keyof typeof reads): T => {
      const value = row[key];
      return Object.defineProperty({ ...row }, key, { enumerable: true, get: () => { reads[kind]++; return value; } });
    };
    replay({
      ...home, ingredients: home.ingredients.map((row) => counted(row, "id", "ingredient")),
      recipes: home.recipes.map((recipe) => ({ ...recipe, lines: recipe.lines.map((line) => counted(line, "ingredientId", "line")) })),
    }, [stock(0)]);
    const lines = home.recipes.reduce((sum, recipe) => sum + recipe.lines.length, 0);
    expect(reads.ingredient / home.ingredients.length).toBeLessThan(6);
    expect(reads.line / lines).toBeLessThan(6);
  });
});
