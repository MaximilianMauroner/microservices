import type { SavedFood } from "@tools-platform/service/bodyshop-contract";
import type { Ingredient, Recipe } from "@tools-platform/service/kitchen-contract";
import { describe, expect, it } from "vitest";
import { fromIngredient, fromRecipe, fromSaved, fromScan, logAction, mealAt } from "./model";

const lentils: Ingredient = { id: "lentils", name: "Red lentils", unit: "g", section: "Proteins", otherGroups: [], nutrition: { kcal: 340, protein: 24, carbs: 50, fat: 2 }, notes: "", recipeCount: 1 };
const curry: Recipe = { id: "curry", name: "Lentil curry", servings: 2, minutes: 30, instructions: "", updatedAt: "", lines: [{ ingredientId: "lentils", ingredient: "Red lentils", unit: "g", amount: 200, note: "" }] };
const skyr: SavedFood = {
  id: "skyr", name: "Skyr", brand: "Milfina", amount: 100, unit: "g", nutrients: { kcal: 63, protein: 11, carbs: 4, fat: 0.2, fiber: 0 }, notes: "",
  fullSize: null, container: "", fullSizeNotes: "", source: "", sourceReference: "", verified: null, confidence: "", range: null, fiberRange: null, fiberNotes: ""
};

describe("logging Kitchen and scanned food in Bodyshop", () => {
  it("logs a saved Bodyshop food by its id, so Bodyshop keeps its own reference", () => {
    expect(logAction(fromSaved(skyr), { name: "Skyr", amount: 150, meal: "Breakfast", day: "2026-11-07" }))
      .toEqual({ type: "food.log", day: "2026-11-07", items: [{ food: "skyr", meal: "Breakfast", amount: 150, unit: "g" }] });
  });

  it("logs servings of a Kitchen recipe as an estimate with the values of its ingredients", () => {
    const action = logAction(fromRecipe(curry, new Map([["lentils", lentils]])), { name: "Lentil curry", amount: 1.5, meal: "Dinner", day: "2026-11-07" });
    expect(action).toMatchObject({ items: [{ food: "Lentil curry", amount: 1.5, unit: "portion", source: "Estimated", nutrients: { kcal: 510, protein: 36, carbs: 50 * 1.5, fat: 3, fiber: null } }] });
  });

  it("logs a Kitchen ingredient per gram, and a counted one per piece", () => {
    expect(logAction(fromIngredient(lentils), { name: "Red lentils", amount: 50, meal: "Lunch", day: "2026-11-07" })).toMatchObject({ items: [{ amount: 50, unit: "g", nutrients: { kcal: 170, protein: 12 } }] });
    const egg = fromIngredient({ name: "Egg", unit: "piece", nutrition: { kcal: 80, protein: 7, carbs: null, fat: 5 } });
    expect(logAction(egg, { name: "Egg", amount: 2, meal: "Breakfast", day: "2026-11-07" })).toMatchObject({ items: [{ unit: "piece", nutrients: { kcal: 160, carbs: null } }] });
  });

  it("uses the nutrition estimate for fiber and preserves a wider saved fiber range", () => {
    const input = { name: "Skyr", amount: 100, meal: "Breakfast", day: "2026-11-07", range: 0.1 } as const;
    expect(logAction(fromSaved(skyr), input).items[0]).toMatchObject({ range: 0.1, fiberRange: 0.1 });
    expect(logAction(fromSaved({ ...skyr, fiberRange: 0.2 }), input).items[0]).toMatchObject({ range: 0.1, fiberRange: 0.2 });
    expect(logAction(fromIngredient({ ...lentils, nutrition: { ...lentils.nutrition, fiber: 8 } }), input).items[0]).toMatchObject({ range: 0.1, fiberRange: 0.1 });
  });

  it("logs a scan as a label value, and never makes up calories that nobody gave", () => {
    const table = fromScan({ kind: "label", unit: "ml", values: { kcal: null, protein: 1, carbs: 6.7, fat: 1.5, fiber: 0.8 } });
    expect(table.name, "a table is not a product, so the person names it").toBe("");
    const typed = logAction(table, { name: "Oat drink", amount: 250, meal: "Snack", day: "2026-11-07", kcal: 115 });
    expect(typed).toMatchObject({ items: [{ food: "Oat drink", source: "Label", nutrients: { kcal: 115, carbs: 16.8 } }] });
    const blank = logAction(table, { name: "Oat drink", amount: 250, meal: "Snack", day: "2026-11-07" });
    expect(blank.type === "food.log" && blank.items[0]!.nutrients).not.toHaveProperty("kcal");
  });

  it("picks the meal from the hour", () => {
    for (const [hour, minute, meal] of [[0, 0, "Breakfast"], [10, 29, "Breakfast"], [10, 30, "Lunch"], [14, 59, "Lunch"],
      [15, 0, "Snack"], [17, 29, "Snack"], [17, 30, "Dinner"], [23, 59, "Dinner"]] as const) {
      expect(mealAt(new Date(2026, 10, 7, hour, minute))).toBe(meal);
    }
  });
});
