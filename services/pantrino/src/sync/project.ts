import {
  editedFiber, matchScannedIngredient, scannedInput, KitchenError, MEALS, UNSORTED_SECTION, addDays, cookedBatch, correctedLeftover, eatenPortion, manualBatch, takenPortion, remainingServings, ingredientGroups, nativeKitchenAction, parseDay, parseGroups,
  parseIngredientInput, cookedRemaining, parseLeftoverServings, parseLines, parseMeal, parseRecipeInput,
  parseRecipeUses, parseServings, parseStockAmount, requiredName, scaledLines, weekStart,
  type KitchenSnapshot, type KitchenSync, type RecipeLine, type RecipeLineInput,
} from "@tools-platform/service/kitchen-contract";
import type { OutboxItem, QueuedAction } from "./model";
import { compareText } from "../compare";

type Reducers = {
  [Type in QueuedAction["type"]]: (
    kitchen: KitchenSnapshot, action: Extract<QueuedAction, { type: Type }>,
  ) => KitchenSnapshot;
};

function existing<T>(item: T | undefined): T {
  if (!item) throw new KitchenError("This item does not exist.", "not_found");
  return item;
}

function find<T extends { id: string }>(items: readonly T[], id: string): T {
  return existing(items.find((candidate) => candidate.id === id));
}

/** The same answers as find(), for many lookups in one list. */
function finder<T extends { id: string }>(items: readonly T[]): (id: string) => T {
  const byId = new Map<string, T>();
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);
  return (id) => existing(byId.get(id));
}

function unusedId(items: readonly { id: string }[], id: string | undefined): string {
  if (!id || items.some((item) => item.id === id)) throw new KitchenError("This ID is already in use.", "conflict");
  return id;
}

function uniqueName(items: readonly { id: string; name: string }[], name: string, id?: string): void {
  if (items.some((item) => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) {
    throw new KitchenError("This name is already in use.", "conflict");
  }
}

function linesFor(kitchen: KitchenSnapshot, lines: readonly RecipeLineInput[], ingredientOf = (id: string) => find(kitchen.ingredients, id)): readonly RecipeLine[] {
  return lines.map((line) => {
    const ingredient = ingredientOf(line.ingredientId);
    return { ...line, ingredient: ingredient.name, unit: ingredient.unit };
  });
}

function round(amount: number): number {
  return Math.round(amount * 1000) / 1000;
}

function stockAmount(kitchen: KitchenSnapshot, ingredientId: string, amount: number): KitchenSnapshot {
  const ingredient = find(kitchen.ingredients, ingredientId);
  return {
    ...kitchen,
    stock: [...kitchen.stock.filter((item) => item.ingredientId !== ingredientId), {
      ingredientId, ingredient: ingredient.name, unit: ingredient.unit, section: ingredient.section, amount,
    }].filter((item) => item.amount > 0),
  };
}

/** Fills in what other rows decide: names, units, sections, recipe counts and planned amounts. Throws when a row points at a missing item. */
function derived(kitchen: KitchenSnapshot): KitchenSnapshot {
  const ingredientOf = finder(kitchen.ingredients);
  const recipes = kitchen.recipes.map((recipe) => ({ ...recipe, lines: linesFor(kitchen, recipe.lines, ingredientOf) }));
  const recipeOf = finder(recipes);
  const recipeCounts = new Map<string, number>();
  for (const recipe of recipes) {
    for (const id of new Set(recipe.lines.map((line) => line.ingredientId))) recipeCounts.set(id, (recipeCounts.get(id) ?? 0) + 1);
  }
  return {
    ...kitchen,
    ingredients: kitchen.ingredients.map((ingredient) => ({ ...ingredient, recipeCount: recipeCounts.get(ingredient.id) ?? 0 })),
    recipes,
    plan: kitchen.plan.map((entry) => {
      const recipe = recipeOf(entry.recipeId);
      return {
        ...entry, recipe: recipe.name,
        lines: entry.custom ? linesFor(kitchen, entry.lines, ingredientOf) : scaledLines(recipe, entry.servings),
      };
    }),
    stock: kitchen.stock.filter((item) => item.amount > 0).map((item) => {
      const ingredient = ingredientOf(item.ingredientId);
      return { ...item, ingredient: ingredient.name, unit: ingredient.unit, section: ingredient.section };
    }),
  };
}

function take(kitchen: KitchenSnapshot, id: string, amount: number, unit: "g" | "portion", revision?: number): KitchenSnapshot {
  const item = find(kitchen.leftovers, id);
  const batch = item.batch ?? manualBatch(item.servings);
  if (revision !== undefined && batch.revision !== revision) throw new KitchenError("This batch changed.");
  const taken = takenPortion({ servings: item.servings, batch }, amount, unit);
  return { ...kitchen, leftovers: kitchen.leftovers.map((one) => one.id === id ? { ...one, ...taken } : one).filter((one) => one.servings > 0) };
}

function correct(kitchen: KitchenSnapshot, action: Extract<QueuedAction, { type: "batch.correct" | "batch.correctDiary" }>): KitchenSnapshot {
  const item = find(kitchen.leftovers, action.id);
  const corrected = correctedLeftover({ servings: item.servings, batch: item.batch ?? manualBatch(item.servings) }, action);
  return { ...kitchen, leftovers: kitchen.leftovers.map((one) => one.id === item.id ? { ...one, ...corrected } : one).filter((one) => one.servings > 0) };
}

/** Whether a batch can weigh this much, so that the page can say so before it closes. Projecting and the server refuse the same weights. */
export function canWeigh(item: Pick<KitchenSnapshot["leftovers"][number], "servings" | "batch">, cookedGrams: number | null): boolean {
  const batch = item.batch ?? manualBatch(item.servings);
  try { correctedLeftover({ servings: item.servings, batch }, { revision: batch.revision, cookedGrams, perServing: batch.perServing }); return true; }
  catch (error) { if (error instanceof KitchenError) return false; throw error; }
}

/** Exported for replay.test.ts, which replays them against a plain rebuild after every change. */
export const reducers = {
  "ingredient.save": (kitchen, action) => {
    const input = parseIngredientInput({ ...action, nutrition: {
      kcal: action.kcal, protein: action.protein, carbs: action.carbs, fat: action.fat, fiber: action.fiber,
    } });
    const uses = parseRecipeUses(action.addToRecipes ?? []);
    uniqueName(kitchen.ingredients, input.name, action.id);
    const current = action.id ? find(kitchen.ingredients, action.id) : undefined;
    const id = current?.id ?? unusedId(kitchen.ingredients, action.createId);
    for (const use of uses) {
      if (find(kitchen.recipes, use.recipeId).lines.some((line) => line.ingredientId === id)) {
        throw new KitchenError("This recipe already has the ingredient.", "conflict");
      }
    }
    const convert = current && current.unit !== input.unit && (
      current.recipeCount > 0 || kitchen.stock.some((item) => item.ingredientId === id && item.amount > 0)
      || kitchen.plan.some((entry) => entry.custom && entry.lines.some((line) => line.ingredientId === id))
    );
    if (convert && action.oldPerNew === undefined) throw new KitchenError("A unit conversion is required.");
    const convertLine = (line: RecipeLine): RecipeLine => convert && line.ingredientId === id
      ? { ...line, amount: Math.max(0.001, round(line.amount / action.oldPerNew!)) } : line;
    const groups = [...kitchen.kitchen.groups];
    for (const group of ingredientGroups(input)) {
      if (group !== UNSORTED_SECTION && !groups.includes(group)) groups.push(group);
    }
    return {
      ...kitchen,
      kitchen: { ...kitchen.kitchen, groups },
      ingredients: [...kitchen.ingredients.filter((item) => item.id !== id), { ...current, ...input, nutrition: current ? { ...input.nutrition, fiber: editedFiber(input, current, action.oldPerNew) } : input.nutrition, id, recipeCount: 0 }],
      recipes: kitchen.recipes.map((recipe) => {
        const use = uses.find((item) => item.recipeId === recipe.id);
        const lines = recipe.lines.map(convertLine);
        return { ...recipe, lines: use ? [...lines, { ingredientId: id, ingredient: input.name, unit: input.unit, amount: use.amount, note: "" }] : lines };
      }),
      plan: kitchen.plan.map((entry) => entry.custom ? { ...entry, lines: entry.lines.map(convertLine), customBasis: entry.customBasis && { ...entry.customBasis, lines: entry.customBasis.lines.map(convertLine) } } : entry),
      stock: kitchen.stock.map((item) => convert && item.ingredientId === id
        ? { ...item, amount: round(item.amount / action.oldPerNew!) } : item),
    };
  },
  "ingredient.scan": (kitchen, action) => {
    const existing = matchScannedIngredient(kitchen.ingredients, action.scan);
    const input = scannedInput(existing, action.scan);
    const id = existing?.id ?? action.createId;
    const updated = { ...kitchen, ingredients: [...kitchen.ingredients.filter((one) => one.id !== id), { ...input, id, recipeCount: existing?.recipeCount ?? 0 }] };
    return action.stock === undefined ? updated : stockAmount(updated, id, parseStockAmount((kitchen.stock.find((one) => one.ingredientId === id)?.amount ?? 0) + action.stock));
  },
  "ingredient.delete": (kitchen, action) => {
    if (find(kitchen.ingredients, action.id).recipeCount) throw new KitchenError("Recipes still use this ingredient.", "conflict");
    return {
      ...kitchen,
      ingredients: kitchen.ingredients.filter((item) => item.id !== action.id),
      stock: kitchen.stock.filter((item) => item.ingredientId !== action.id),
      plan: kitchen.plan.map((entry) => ({ ...entry, lines: entry.lines.filter((line) => line.ingredientId !== action.id), customBasis: entry.customBasis && { ...entry.customBasis, lines: entry.customBasis.lines.filter(line => line.ingredientId !== action.id) } })),
    };
  },
  "recipe.save": (kitchen, action) => {
    const input = parseRecipeInput(action);
    uniqueName(kitchen.recipes, input.name, action.id);
    const current = action.id ? find(kitchen.recipes, action.id) : undefined;
    const id = current?.id ?? unusedId(kitchen.recipes, action.createId);
    const recipe = { ...input, id, lines: linesFor(kitchen, input.lines), updatedAt: current?.updatedAt ?? "" };
    return { ...kitchen, recipes: [...kitchen.recipes.filter((item) => item.id !== id), recipe] };
  },
  "recipe.delete": (kitchen, action) => {
    find(kitchen.recipes, action.id);
    return { ...kitchen, recipes: kitchen.recipes.filter((item) => item.id !== action.id), plan: kitchen.plan.filter((entry) => entry.recipeId !== action.id) };
  },
  "plan.add": (kitchen, action) => {
    const recipe = find(kitchen.recipes, action.recipeId);
    const basis = action.restore?.lines && {
      servings: action.restore.basisServings ?? action.servings, lines: linesFor(kitchen, parseLines(action.restore.lines)),
    };
    const entry = {
      id: unusedId(kitchen.plan, action.createId), day: parseDay(action.day), meal: parseMeal(action.meal),
      recipeId: recipe.id, recipe: recipe.name, servings: parseServings(action.servings),
      cooked: !!action.restore?.cookedAt, ...(action.restore && { cookedAt: action.restore.cookedAt }),
      custom: !!basis, ...(basis && { customBasis: basis }), lines: basis ? scaledLines(basis, action.servings) : [],
    };
    return { ...kitchen, plan: [...kitchen.plan, entry] };
  },
  "plan.update": (kitchen, action) => {
    const current = find(kitchen.plan, action.id);
    const day = parseDay(action.day);
    const meal = parseMeal(action.meal);
    const servings = parseServings(action.servings);
    return { ...kitchen, plan: kitchen.plan.map((entry) => entry.id === current.id ? {
      ...entry, day, meal, servings,
      ...(entry.custom && { customBasis: entry.customBasis ?? { servings: entry.servings, lines: entry.lines } }),
      lines: entry.custom ? scaledLines(entry.customBasis ?? entry, servings) : entry.lines,
    } : entry) };
  },
  "plan.remove": (kitchen, action) => {
    find(kitchen.plan, action.id);
    return { ...kitchen, plan: kitchen.plan.filter((entry) => entry.id !== action.id) };
  },
  "plan.customize": (kitchen, action) => {
    const lines = linesFor(kitchen, parseLines(action.lines));
    if (find(kitchen.plan, action.id).cooked) throw new KitchenError("A cooked meal cannot change its ingredients.");
    return { ...kitchen, plan: kitchen.plan.map((entry) => entry.id === action.id ? { ...entry, custom: true, lines, customBasis: { servings: entry.servings, lines } } : entry) };
  },
  "plan.reset": (kitchen, action) => {
    find(kitchen.plan, action.id);
    return { ...kitchen, plan: kitchen.plan.map((entry) => entry.id === action.id ? { ...entry, custom: false, customBasis: undefined } : entry) };
  },
  "plan.cook": (kitchen, action) => {
    const entry = find(kitchen.plan, action.id);
    if (entry.cooked) throw new KitchenError("This meal is already cooked.");
    const amounts = new Map(entry.lines.map((line) => [line.ingredientId, line.amount]));
    const stockTaken = kitchen.stock.map(({ ingredientId, unit, amount }) => ({ ingredientId, unit, amount: Math.min(amount, amounts.get(ingredientId) ?? 0) }))
      .filter((one) => one.amount > 0);
    const leftover = {
      id: unusedId(kitchen.leftovers, action.leftover?.createId ?? entry.id), name: requiredName(entry.recipe, "leftover"),
      servings: cookedRemaining(entry.servings, action.leftover?.servings), useBy: parseDay(action.leftover?.useBy ?? addDays(entry.day, 3)),
      batch: cookedBatch(entry, kitchen.ingredients, action.cookedGrams ?? null, stockTaken),
    };
    return {
      ...kitchen,
      plan: kitchen.plan.map((item) => item.id === entry.id ? { ...item, cooked: true } : item),
      stock: kitchen.stock.map((item) => ({ ...item, amount: Math.max(0, item.amount - (amounts.get(item.ingredientId) ?? 0)) })),
      leftovers: leftover.servings ? [...kitchen.leftovers, leftover] : kitchen.leftovers,
    };
  },
  "plan.uncook": (kitchen, action) => {
    const item = find(kitchen.leftovers, action.batchId);
    const batch = item.batch;
    if (!find(kitchen.plan, action.id).cooked || batch?.planId !== action.id || !batch.stockTaken || batch.revision !== 1 || item.servings !== batch.totalServings) {
      throw new KitchenError("This batch changed. Cooking cannot be undone.");
    }
    let next = kitchen;
    for (const taken of batch.stockTaken) {
      if (find(kitchen.ingredients, taken.ingredientId).unit !== taken.unit) throw new KitchenError("A stock ingredient changed.");
      next = stockAmount(next, taken.ingredientId, taken.amount + (next.stock.find((one) => one.ingredientId === taken.ingredientId)?.amount ?? 0));
    }
    return { ...next, leftovers: next.leftovers.filter((one) => one.id !== action.batchId),
      plan: next.plan.map((entry) => entry.id === action.id ? { ...entry, cooked: false, cookedAt: null } : entry) };
  },
  "stock.set": (kitchen, action) => {
    const expected = action.expected;
    if (expected && (find(kitchen.ingredients, action.ingredientId).unit !== expected.unit ||
      Math.abs((kitchen.stock.find(row => row.ingredientId === action.ingredientId)?.amount ?? 0) - expected.amount) >= 1e-7)) {
      throw new KitchenError("Stock changed.");
    }
    return stockAmount(kitchen, action.ingredientId, parseStockAmount(action.amount));
  },
  "stock.subtract": (kitchen, action) => {
    const item = kitchen.stock.find(one => one.ingredientId === action.ingredientId);
    if (!item || item.unit !== action.unit || item.amount < action.amount) throw new KitchenError("Stock changed.");
    return stockAmount(kitchen, action.ingredientId, Math.round((item.amount - action.amount) * 1000) / 1000);
  },
  "stock.add": (kitchen, action) => {
    if (action.unit && find(kitchen.ingredients, action.ingredientId).unit !== action.unit) throw new KitchenError("Stock unit changed.");
    return stockAmount(kitchen, action.ingredientId,
      (kitchen.stock.find(item => item.ingredientId === action.ingredientId)?.amount ?? 0) + parseStockAmount(action.amount));
  },
  "leftover.add": (kitchen, action) => {
    const id = unusedId(kitchen.leftovers, action.createId);
    const name = requiredName(action.name, "leftover");
    const servings = parseLeftoverServings(action.servings);
    const useBy = parseDay(action.useBy);
    return { ...kitchen, leftovers: [...kitchen.leftovers, { id, name, servings, useBy, batch: manualBatch(servings, action.kcal ?? null) }] };
  },
  "leftover.eat": (kitchen, action) => {
    const item = find(kitchen.leftovers, action.id);
    const eaten = eatenPortion({ servings: item.servings, batch: item.batch ?? manualBatch(item.servings) }, parseLeftoverServings(action.servings));
    return { ...kitchen, leftovers: kitchen.leftovers.map((one) => one.id === item.id ? { ...one, ...eaten } : one).filter((one) => one.servings > 0) };
  },
  "batch.log": (kitchen, action) => take(kitchen, action.id, action.amount, action.unit, action.revision),
  "batch.correct": correct,
  "batch.correctDiary": correct,
  "leftover.restore": (kitchen, action) => {
    const item = action.preview;
    if (!item || item.id !== action.id || !kitchen.portionUndo?.some(row => row.id === action.id && row.token === action.undoId)) return kitchen;
    const existing = kitchen.leftovers.find(one => one.id === action.id);
    if (existing) {
      if (existing.servings !== remainingServings(item.servings, 1) || existing.batch?.revision !== action.revision) return kitchen;
      return { ...kitchen, leftovers: kitchen.leftovers.map(one => one.id === action.id ? { ...one, servings: item.servings, batch: item.batch ?? one.batch } : one) };
    }
    return { ...kitchen, leftovers: [...kitchen.leftovers, item] };
  },
  "leftover.remove": (kitchen, action) => ({ ...kitchen, leftovers: kitchen.leftovers.filter((item) => item.id !== action.id) }),
  "extra.add": (kitchen, action) => ({
    ...kitchen, extras: [...kitchen.extras, {
      id: unusedId(kitchen.extras, action.createId), name: requiredName(action.name, "item"),
      everyWeek: action.everyWeek ?? false, boughtWeek: action.boughtWeek ?? null, boughtWeeks: action.boughtWeeks,
    }],
  }),
  "extra.mark": (kitchen, action) => {
    const extra = find(kitchen.extras, action.id);
    if (!extra.everyWeek) throw new KitchenError("This item is not an every-week item.");
    const week = weekStart(action.week);
    const weeks = new Set(extra.boughtWeeks ?? (extra.boughtWeek ? [extra.boughtWeek] : []));
    if (action.bought) weeks.add(week);
    else weeks.delete(week);
    return { ...kitchen, extras: kitchen.extras.map((item) => item.id === action.id ? {
      ...item, boughtWeeks: [...weeks], boughtWeek: action.bought ? week : item.boughtWeek === week ? null : item.boughtWeek,
    } : item) };
  },
  "extra.remove": (kitchen, action) => ({ ...kitchen, extras: kitchen.extras.filter((item) => item.id !== action.id) }),
  "groups.set": (kitchen, action) => ({ ...kitchen, kitchen: { ...kitchen.kitchen, groups: parseGroups(action.groups) } }),
} satisfies Reducers;

/**
 * `settled` says that derived() already ran on this kitchen. It then has nothing to do after a change that keeps the
 * same ingredients, recipes and plan: only stock is left, and stockAmount() writes complete rows. A reducer that
 * writes stock in another way must also change one of those three lists, as plan.cook does.
 */
function apply<Type extends QueuedAction["type"]>(kitchen: KitchenSnapshot, action: Extract<QueuedAction, { type: Type }>, settled: boolean): KitchenSnapshot {
  const table: Reducers = reducers;
  const next = table[action.type](kitchen, action);
  const event: QueuedAction = action;
  const finish = settled && next.ingredients === kitchen.ingredients && next.recipes === kitchen.recipes && next.plan === kitchen.plan
    ? (one: KitchenSnapshot) => one : derived;
  if (next !== kitchen && (event.type === "leftover.eat" || event.type === "leftover.remove" ||
      event.type === "leftover.restore" || event.type === "batch.log" || event.type === "batch.correct" || event.type === "batch.correctDiary")) {
    const portionUndo = (kitchen.portionUndo ?? []).filter(row => row.id !== event.id);
    if ("undoId" in event && event.type !== "leftover.restore" && event.undoId) portionUndo.push({ id: event.id, token: event.undoId });
    return finish({ ...next, portionUndo: portionUndo.slice(-20) });
  }
  return finish(next);
}

const byName = (a: { name: string }, b: { name: string }): number => compareText(a.name.toLowerCase(), b.name.toLowerCase());
const createdItems = {
  "ingredient.scan": (kitchen: KitchenSnapshot) => kitchen.ingredients,
  "ingredient.save": (kitchen: KitchenSnapshot) => kitchen.ingredients,
  "recipe.save": (kitchen: KitchenSnapshot) => kitchen.recipes,
  "plan.add": (kitchen: KitchenSnapshot) => kitchen.plan,
  "leftover.add": (kitchen: KitchenSnapshot) => kitchen.leftovers,
  "extra.add": (kitchen: KitchenSnapshot) => kitchen.extras,
};

export function project(snapshot: KitchenSync, outbox: readonly OutboxItem[], local = false): KitchenSync {
  let kitchens = snapshot.kitchens;
  // The first change to each kitchen always derives, because a stored snapshot can be out of step.
  const settled = new Set<number>();
  for (const item of [...outbox].sort((a, b) => a.seq - b.seq)) {
    const index = kitchens.findIndex((kitchen) => kitchen.kitchen.id === item.kitchenId);
    if (index === -1) continue;
    const parsed = nativeKitchenAction.safeParse(item.action);
    if (!parsed.success || parsed.data.type === "recipe.copy") continue;
    if ("createId" in parsed.data && parsed.data.createId && !("id" in parsed.data && parsed.data.id)) {
      const items = createdItems[parsed.data.type];
      const createId = parsed.data.createId;
      if (kitchens.some((kitchen) => items(kitchen).some((existing) => existing.id === createId))) continue;
    }
    const action = {
      ...parsed.data,
      ...(item.action.type === "leftover.restore" && { preview: item.action.preview }),
      createId: ("createId" in parsed.data ? parsed.data.createId : undefined) ?? `local:${item.clientActionId}`,
    };
    try {
      // A local vault has no server receipt. Record only actions that actually changed its snapshot.
      const receipts = kitchens[index]!.stockUndo ?? [];
      if (local && "undoOf" in action && action.undoOf && !receipts.includes(action.undoOf)) continue;
      let kitchen = apply(kitchens[index]!, action.type === "plan.cook" && !action.leftover
        ? { ...action, leftover: { useBy: addDays(item.queuedAt.slice(0, 10), 3) } } : action, settled.has(index));
      settled.add(index);
      if (local && "operationId" in action && action.operationId) {
        kitchen = { ...kitchen, stockUndo: [...receipts, action.operationId].slice(-20) };
      } else if (local && "undoOf" in action && action.undoOf) {
        kitchen = { ...kitchen, stockUndo: receipts.filter(id => id !== action.undoOf) };
      }
      if (action.type === "plan.cook") {
        kitchen = { ...kitchen, plan: kitchen.plan.map(entry => entry.id === action.id ? { ...entry, cookedAt: item.queuedAt } : entry) };
      }
      kitchens = kitchens.map((current, position) => position === index ? kitchen : current);
    } catch (error) {
      if (!(error instanceof KitchenError)) throw error;
    }
  }
  return {
    ...snapshot,
    kitchens: kitchens.map((kitchen) => ({
      ...kitchen,
      ingredients: [...kitchen.ingredients].sort(byName),
      // The outbox has no server timestamp. New recipes use the snapshot day until sync.
      recipes: kitchen.recipes.map((recipe) => ({
        ...recipe, updatedAt: recipe.updatedAt || `${snapshot.today}T00:00:00.000Z`,
      })).sort(byName),
      plan: kitchen.plan.filter((entry) => entry.day >= snapshot.planFrom).sort((a, b) =>
        compareText(a.day, b.day) || MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal)),
      stock: [...kitchen.stock].sort((a, b) => compareText(a.section, b.section) || compareText(a.ingredient.toLowerCase(), b.ingredient.toLowerCase())),
      leftovers: [...kitchen.leftovers].sort((a, b) => compareText(a.useBy, b.useBy)),
    })),
  };
}
