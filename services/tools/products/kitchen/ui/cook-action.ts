import { addDays } from "../domain.js";

export function cookAction(id: string, today: string, remaining: number, cookedGrams?: number) {
  return { type: "plan.cook", id, cookedGrams, leftover: { servings: remaining, useBy: addDays(today, 3) } } as const;
}
