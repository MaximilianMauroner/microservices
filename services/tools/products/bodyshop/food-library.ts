import { z } from "zod";
import { scannedProduct } from "../kitchen/actions.js";
import { INGREDIENT_UNITS, isCountedUnit, type Ingredient, type IngredientUnit, type Nutrition } from "../kitchen/domain.js";
import { MEALS, NUTRIENTS, sameName, type SavedFood } from "./domain.js";

const nutrient = z.number().min(0).nullable();
const line = z.object({
  name: z.string().min(1).max(200), unit: z.enum(INGREDIENT_UNITS), amount: z.number().positive(),
  nutrition: z.object({ kcal: nutrient, protein: nutrient, carbs: nutrient, fat: nutrient, fiber: nutrient }),
  ingredientId: z.string().optional(),
});
const request = { kitchenId: z.string().uuid(), requestId: z.string().uuid(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) };
export const foodLibraryAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("template.convert"), ...request, removeVersions: z.array(z.string()).min(1).optional(), template: z.string().max(200), name: z.string().min(1).max(200), lines: z.array(line).min(1).max(200) }),
  z.object({ type: z.literal("scan.log"), ...request, scan: scannedProduct, amount: z.number().positive().max(100_000), stock: z.number().min(0.001).max(1_000_000).optional(),
    meal: z.enum(MEALS), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), range: z.number().min(0).max(5).nullable(), notes: z.string().max(2000) }),
]);

export type FoodLibraryAction = z.infer<typeof foodLibraryAction>;
type PreviewLine = z.infer<typeof line>;
const empty = { kcal: null, protein: null, carbs: null, fat: null, fiber: null };

function kitchenUnit(unit: string): IngredientUnit {
  return INGREDIENT_UNITS.find((one) => sameName(one, unit)) ?? "piece";
}

export function templateRecipe(parts: readonly { part: string; amount: number; unit: string }[], foods: readonly SavedFood[], ingredients: readonly Ingredient[]): PreviewLine[] {
  const lines: PreviewLine[] = [];
  for (const part of parts) {
    const food = foods.find((one) => one.id === part.part || sameName(one.name, part.part));
    let { amount, unit } = part;
    if (food?.fullSize && [...food.container.split("/"), "full", "full size"].some((word) => sameName(word, unit))) {
      amount *= food.fullSize.amount;
      unit = food.fullSize.unit;
    }
    const targetUnit = kitchenUnit(unit);
    const baseName = food?.name ?? part.part;
    const label = sameName(unit, targetUnit) ? baseName : `${baseName} (${unit})`;
    const nutrition: PreviewLine["nutrition"] = { ...empty };
    if (food && food.amount > 0 && sameName(food.unit, unit)) {
      for (const key of NUTRIENTS) {
        const value = food.nutrients[key];
        nutrition[key] = value === null ? null : value * (isCountedUnit(targetUnit) ? 1 : 100) / food.amount;
      }
    }
    let name = label.slice(0, 120).trim();
    for (let suffix = 2; ; suffix++) {
      const existing = ingredients.find((one) => sameName(one.name, name));
      const prior = lines.find((one) => sameName(one.name, name));
      const candidate = existing ?? prior;
      if (!candidate || (candidate.unit === targetUnit && (!food || sameNutrition(candidate.nutrition, nutrition)))) {
        if (prior) prior.amount += amount;
        else lines.push({ name: existing?.name ?? name, unit: targetUnit, amount, nutrition: existing ? { ...empty, ...existing.nutrition } : nutrition, ...(existing && { ingredientId: existing.id }) });
        break;
      }
      name = `${label.slice(0, 110)} (${suffix})`;
    }
  }
  return lines;
}

function sameNutrition(a: Nutrition, b: Nutrition) {
  return NUTRIENTS.every((key) => (a[key] ?? null) === (b[key] ?? null));
}
