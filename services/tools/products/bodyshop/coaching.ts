import { createHash } from "node:crypto";
import { z } from "zod";
import { addDays, daysBetween, type Setting } from "./domain.js";
import type { ModelSummary } from "./model/engine.js";
import { coachingTargets, type DailyTargets } from "./model/targets.js";
import type { WeeklyCheckIn } from "./snapshot.js";
import { coachingGoal } from "./actions.js";
import type { Settings } from "./settings.js";

const stateSchema = z.object({
  goal: coachingGoal,
  firstCheckIn: z.iso.date(),
  accepted: z.object({ week: z.iso.date(), proposalId: z.string(), kcal: z.number() }).nullable(),
});

export type CoachingPlan = z.infer<typeof stateSchema>;
type Goal = CoachingPlan["goal"];
const PLAN_ID = "b1cdda3b-0c55-417b-99d1-6b184a8d62a1";

export function readCoachingPlan(rows: readonly Setting[]): CoachingPlan | null {
  const row = rows.find((setting) => setting.id === PLAN_ID);
  return row ? stateSchema.parse(JSON.parse(String(row.value))) : null;
}

export function coachingSetting(plan: CoachingPlan): Setting {
  return { id: PLAN_ID, label: "Weekly coaching plan", value: JSON.stringify(plan), unit: "", notes: "", order: 990 };
}

export function startCoaching(goal: Goal, today: string): CoachingPlan {
  const weekday = new Date(today + "T00:00:00Z").getUTCDay();
  return { goal, firstCheckIn: addDays(today, (goal.weekday - weekday + 7) % 7), accepted: null };
}

export function weeklyCheckIn(plan: CoachingPlan | null, summary: ModelSummary, settings: Settings): WeeklyCheckIn {
  if (!plan) return { state: "setup" };
  const { firstCheckIn, goal } = plan;
  const today = summary.reviewDate;
  if (today < firstCheckIn) return { goal, state: "scheduled", next: firstCheckIn };
  const week = addDays(today, -(daysBetween(firstCheckIn, today) % 7));
  if (week === plan.accepted?.week) return { goal, state: "scheduled", next: addDays(week, 7) };

  const maintenance = summary.tdeeMid;
  const trend = summary.trend;
  const remaining = daysBetween(today, goal.date);
  if (summary.state !== "Updating" || summary.interpretation === "Window-sensitive" ||
      maintenance === null || trend === null || !(settings.energyDensity > 0) || !(settings.rapidTrendReview > 0)) return { goal, state: "blocked", reason: "evidence" };

  const dailyKg = remaining < 0 ? 0 : (goal.kg - trend) / Math.max(1, remaining);
  const weeklyKg = 7 * dailyKg;
  const rateLimit = weeklyKg < 0 ? settings.projectionMaxLossPercent : settings.projectionMaxGainPercent;
  const fast = Math.abs(weeklyKg) > trend * rateLimit / 100;
  const kcal = Math.round(maintenance + dailyKg * settings.energyDensity);
  const current = dailyTargets(settings);
  if (current.carbs < 0 || current.fat < 0 || current.carbs + current.fat <= 0 ||
      current.protein < 0 || current.fiber < 0) return { goal, state: "blocked", reason: "macros" };
  const maxAdjustment = trend * settings.rapidTrendReview * settings.energyDensity / 7;
  const range = { min: Math.max(1200, Math.ceil(maintenance - maxAdjustment)), max: Math.min(8000, Math.floor(maintenance + maxAdjustment)) };
  const targets = coachingTargets(current, kcal, range);
  if (!targets) return { goal, state: "blocked", reason: "target" };
  const proposal = { week, maintenance, trend, weeklyKg, fast, range, current, targets };
  const id = createHash("sha256").update(JSON.stringify([goal, today, proposal])).digest("hex");
  return { state: "proposal", goal, id, ...proposal };
}

export function dailyTargets(settings: Settings): DailyTargets {
  return { kcal: settings.calorieTarget, protein: settings.proteinTarget, carbs: settings.carbTarget, fat: settings.fatTarget, fiber: settings.fiberTarget };
}
