export type DailyTargets = Readonly<{ kcal: number; protein: number; carbs: number; fat: number; fiber: number }>;

export type CalorieRange = Readonly<{ min: number; max: number }>;

export function coachingTargets(current: DailyTargets, kcal: number, range: CalorieRange): DailyTargets | null {
  const available = kcal - 4 * current.protein;
  const previous = 4 * current.carbs + 9 * current.fat;
  if (!Number.isInteger(kcal) || kcal < range.min || kcal > range.max || available <= 0 || previous <= 0 ||
      !Object.values(current).every((n) => Number.isFinite(n) && n >= 0)) return null;
  const scale = available / previous;
  return { ...current, kcal, carbs: current.carbs * scale, fat: current.fat * scale };
}
