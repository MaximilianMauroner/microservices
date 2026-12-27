import type { QueuedAction } from "../../sync/model";
import {
  addDays, ingredientGroups, type KitchenSnapshot, MEALS,
  nutritionPerServing, type PlanEntry, UNSORTED_SECTION, weekDays, weekStart,
} from "@tools-platform/service/kitchen-contract";

export function buildWeek(snapshot: KitchenSnapshot, requested: string, planFrom: string) {
  const start = weekStart(requested < planFrom ? planFrom : requested);
  const end = addDays(start, 7);
  const entries = snapshot.plan.filter((entry) => entry.day >= start && entry.day < end);
  const days = weekDays(start).map((day) => ({
    day,
    entries: entries.filter((entry) => entry.day === day).sort((a, b) => MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal)),
  }));
  const ingredients = new Map(snapshot.ingredients.map((one) => [one.id, one]));
  const recipes = snapshot.recipes.map((recipe) => ({
    ...recipe,
    kcal: nutritionPerServing(recipe, ingredients).kcal,
    sections: recipe.lines.flatMap((line) => {
      const ingredient = ingredients.get(line.ingredientId);
      return ingredient ? ingredientGroups(ingredient) : [UNSORTED_SECTION];
    }),
  }));
  return {
    start, entries, days, recipes,
    canGoBack: addDays(start, -7) >= planFrom,
    cooked: entries.filter((entry) => entry.cooked).length,

  };
}

export type WeekView = ReturnType<typeof buildWeek>;

export { defaultMeal } from "@tools-platform/service/kitchen-contract";

/** How many days a day strip offers. Seven show at once and the rest scroll in, so a meal can go weeks ahead. */
export const STRIP_DAYS = 28;

/**
 * The days the Plan sheet offers and the day it selects. It offers four weeks from today, or from the shown week when that
 * starts later. It selects the day the person picked, or else the first day without a meal.
 */
export function planStrip({ weekStart, today, plan, day }: { weekStart: string; today: string; plan: readonly Pick<PlanEntry, "day">[]; day?: string }) {
  const soonest = weekStart > today ? weekStart : today;
  const from = day && day < soonest ? day : soonest;
  const days = Array.from({ length: STRIP_DAYS }, (_, index) => addDays(from, index));
  const planned = new Set(plan.map((entry) => entry.day));
  return { days, selected: day ?? days.find((one) => !planned.has(one)) ?? from };
}

/**
 * The days a planned meal can move to: its own week and the weeks after it. Past days of its week stay, so a person can
 * record a meal on the day it was really eaten.
 */
export function moveStrip(day: string): string[] {
  const start = weekStart(day);
  return Array.from({ length: STRIP_DAYS }, (_, index) => addDays(start, index));
}

export function restoreMeal(entry: PlanEntry): QueuedAction {
  const basis = entry.customBasis ?? entry;
  return { type: "plan.add", createId: entry.id, day: entry.day, meal: entry.meal, recipeId: entry.recipeId, servings: entry.servings,
    restore: {
      cookedAt: entry.cooked ? entry.cookedAt ?? new Date().toISOString() : null,
      ...(entry.custom && { basisServings: basis.servings, lines: basis.lines.map(({ ingredientId, amount, note }) => ({ ingredientId, amount, note })) }),
    },
  };
}

export function parseBatchWeight(weight: string) {
  const grams = weight.trim() ? Number(weight.replace(",", ".")) : undefined;
  return grams === undefined || (Number.isFinite(grams) && grams > 0)
    ? { grams }
    : { error: "invalidWeight" as const };
}
