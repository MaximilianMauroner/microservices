import { type BodyshopAction, effectiveFiberRange, type Meal, type Nutrients, type SavedFood } from "@tools-platform/service/bodyshop-contract";
import { type Ingredient, type Leftover, manualBatch, isCountedUnit, type Meal as KitchenMeal, exactNutritionPerServing, type Recipe, type ScannedIngredient } from "@tools-platform/service/kitchen-contract";
import type { ScanResult } from "../ui/scan/scanner";

/**
 * Something Bodyshop can log: a saved Bodyshop food, a Kitchen recipe or ingredient, or a scan. `nutrients` are for `per`
 * of `unit`. A saved food goes by its id, so Bodyshop keeps its own reference. Everything else goes as an estimate with its values.
 */
export type Loggable = Readonly<{
  name: string;
  per: number;
  unit: string;
  nutrients: Nutrients;
  usual: number;
  origin: "bodyshop" | "recipe" | "ingredient" | "scan" | "batch" | "estimate";
  batch?: { kitchenId: string; id: string; revision: number };
  savedId?: string;
  foodKey?: string;
  range?: number | null;
  fiberRange?: number | null;
  notes?: string;
  recipe?: Pick<Recipe, "name" | "servings" | "lines">;
  ingredients?: ReadonlyMap<string, Pick<Ingredient, "unit" | "nutrition">>;
  scan?: ScannedIngredient;
}>;

const NONE = { kcal: null, protein: null, carbs: null, fat: null, fiber: null } as const;
export const privateEstimate: Loggable = { origin: "estimate", name: "", unit: "portion", per: 1, usual: 1, nutrients: NONE };

export function fromBatch(kitchenId: string, item: Leftover): Loggable {
  return { name: item.name, origin: "batch", batch: { kitchenId, id: item.id, revision: item.batch?.revision ?? 1 }, per: 1, unit: "portion",
    usual: Math.min(1, item.servings), nutrients: (item.batch ?? manualBatch(item.servings)).perServing };
}

export function fromSaved(food: SavedFood): Loggable {
  return { name: food.name, per: food.amount, unit: food.unit, nutrients: food.nutrients, usual: food.amount, origin: "bodyshop", savedId: food.id, foodKey: food.kitchenFoodKey ?? `food:${food.id}`, range: food.range, fiberRange: food.fiberRange, notes: food.notes };
}

/** One serving of a recipe, with the values of its ingredients. Missing nutrients stay unknown. */
export function fromRecipe(recipe: Pick<Recipe, "name" | "servings" | "lines"> & Partial<Pick<Recipe, "id">>, ingredients: ReadonlyMap<string, Pick<Ingredient, "unit" | "nutrition">>): Loggable {
  return { recipe, ingredients, foodKey: recipe.id && `recipe:${recipe.id}`, name: recipe.name, per: 1, unit: "portion", nutrients: { ...NONE, ...exactNutritionPerServing(recipe, ingredients) }, usual: 1, origin: "recipe" };
}

export function fromIngredient(ingredient: Pick<Ingredient, "name" | "unit" | "nutrition"> & Partial<Pick<Ingredient, "id">>): Loggable {
  const per = isCountedUnit(ingredient.unit) ? 1 : 100;
  return { foodKey: ingredient.id && `ingredient:${ingredient.id}`, name: ingredient.name, per, unit: ingredient.unit, nutrients: { ...NONE, ...ingredient.nutrition }, usual: per, origin: "ingredient" };
}

/** A catalog product keeps its name. A photographed table has no name, so the person types one. */
export function fromScan(scan: ScanResult): Loggable & { scan: ScannedIngredient } {
  if (scan.kind === "product") {
    const { product } = scan;
    return { scan: { name: product.name, unit: product.unit, nutrition: product.nutrition, product: { code: product.code, brand: product.brand, quantity: product.quantity } }, name: product.name, per: 100, unit: product.unit, nutrients: { ...NONE, ...product.nutrition }, usual: 100, origin: "scan" };
  }
  return { scan: { name: "", unit: scan.unit, nutrition: scan.values, ...(scan.code && { product: { code: scan.code, brand: "", quantity: "" } }) }, name: "", per: 100, unit: scan.unit, nutrients: scan.values, usual: 100, origin: "scan" };
}

/** Recipe totals retain full precision for the diary. Other labels use tenths. An unknown value stays unknown. */
export function scaled(food: Loggable, amount: number): Nutrients {
  const scale = (value: number | null) => {
    if (value === null) return null;
    const total = value * amount / food.per;
    return food.recipe ? total : Math.round(total * 10) / 10;
  };
  return { kcal: scale(food.nutrients.kcal), protein: scale(food.nutrients.protein), carbs: scale(food.nutrients.carbs), fat: scale(food.nutrients.fat), fiber: scale(food.nutrients.fiber) };
}

/**
 * The Bodyshop change that logs `amount` of a food. `kcal` is the person's own value when the food has none; without
 * either, Bodyshop refuses the log, so no calorie value is ever made up.
 * A scan is a label value; a Kitchen recipe or ingredient is an estimate, since its values come from other labels.
 */
export function logAction(food: Loggable, input: { name: string; amount: number; meal: Meal; day: string; kcal?: number; range?: number | null; notes?: string }): Extract<BodyshopAction, { type: "food.log" }> {
  const range = input.range === undefined ? food.range ?? null : input.range;
  const fiberRange = effectiveFiberRange(food.fiberRange ?? null, range);
  const personal = { ...(input.range !== undefined && { range: input.range }), ...(fiberRange !== null && { fiberRange }), ...(input.notes && { notes: input.notes }) };
  if (food.savedId) return { type: "food.log", day: input.day, items: [{ ...personal, food: food.savedId, meal: input.meal, amount: input.amount, unit: food.unit }] };
  const { kcal: known, ...rest } = scaled(food, input.amount);
  const kcal = known ?? input.kcal;
  const nutrients = kcal === undefined ? rest : { ...rest, kcal };
  return {
    type: "food.log", day: input.day,
    items: [{ ...personal, ...(food.foodKey && { foodKey: food.foodKey }), food: input.name.trim(), meal: input.meal, amount: input.amount, unit: food.unit, nutrients, source: food.origin === "scan" ? "Label" : "Estimated" }]
  };
}

/** The meal a log most likely belongs to at this hour. */
export function mealAt(now: Date): Meal {
  const hour = now.getHours() + now.getMinutes() / 60;
  if (hour < 10.5) return "Breakfast";
  if (hour < 15) return "Lunch";
  if (hour < 17.5) return "Snack";
  return "Dinner";
}

const MEAL_NAMES: Readonly<Record<KitchenMeal, Meal>> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };

/** The Bodyshop meal for a planned Kitchen meal. */
export function bodyMeal(meal: KitchenMeal): Meal {
  return MEAL_NAMES[meal];
}
