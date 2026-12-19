import type { Workout } from "./training.js";
import type { BodyshopAction } from "./actions.js";
import type { CalorieRange, DailyTargets } from "./model/targets.js";
import type { CheckIn, DayStatus, EngineState, DaySummary, FoodEntry, Meal, Nutrients, SavedFood, WeightReading } from "./domain.js";

/**
 * One day as the app shows it, with every saved food in full so the app can search and preview without a request.
 * `history` holds the weigh-ins of the 180 days up to today, whichever day is shown.
 */
export type BodyshopAppSnapshot = Readonly<{
  day: string;
  today: string;
  dayStartHour?: number;
  entries: readonly (FoodEntry & { nutrients: Nutrients; check: string })[];
  summary: DaySummary | null;
  targets: DailyTargets;
  coaching?: WeeklyCheckIn;
  weights: readonly WeightReading[];
  checkIn: CheckIn | null;
  templates: readonly Readonly<{ name: string; meal: Meal; versions?: readonly string[]; parts: readonly Readonly<{ part: string; amount: number; unit: string; saved: boolean; variable: boolean }>[] }>[];
  foods: readonly SavedFood[];
  mealFrequency?: Partial<Record<Meal, readonly { key: string; score: number }[]>>;
  energy?: BodyshopEnergyEstimate;
  trends?: readonly BodyshopTrendDay[];
  history: readonly WeightReading[];
  workouts?: readonly Workout[];
  olderWorkoutsThrough?: string;
}>;

export type BodyshopTrendDay = Readonly<{
  day: string;
  status?: DayStatus;
  kcal: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  fiber: number | null;
  steps: number | null;
  sleep: number | null;
}>;

export type BodyshopEnergyEstimate = Readonly<{
  state: EngineState;
  closedThrough: string;
  lastAccepted: string | null;
  tdeeLow: number | null;
  tdeeMid: number | null;
  tdeeHigh: number | null;
  recentIntake: number | null;
  recentCompleteDays: number;
  balanceMid: number | null;
}>;

type Proposal = {
  state: "proposal"; id: string; week: string; maintenance: number; trend: number;
  weeklyKg: number; fast: boolean; range: CalorieRange; current: DailyTargets; targets: DailyTargets;
};
export type WeeklyCheckIn = { state: "setup" } | ({ goal: Extract<BodyshopAction, { type: "coaching.goal" }>["goal"] } & (
  { state: "scheduled"; next: string } |
  { state: "blocked"; reason: "evidence" | "target" | "macros" } | Proposal
));
