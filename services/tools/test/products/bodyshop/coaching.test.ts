import { describe, expect, it } from "vitest";
import { startCoaching, weeklyCheckIn } from "../../../products/bodyshop/coaching.js";
import { runModel } from "../../../products/bodyshop/model/engine.js";
import { coachingTargets } from "../../../products/bodyshop/model/targets.js";
import { completeDays, dailyWeights, on, settings } from "./model-fixtures.js";

const { summary } = runModel({ days: completeDays(30), weights: dailyWeights(30, 100), checkIns: [], asOf: on(29), settings });
const friday = 5;
const today = summary.reviewDate;
const goal = { kg: 98, date: on(43), weekday: friday };
const plan = startCoaching(goal, today);

describe("weekly check-in", () => {
  it("uses the chosen weekday and leaves a missed check-in open until accepted", () => {
    const monday = startCoaching({ ...goal, date: on(60), weekday: 1 }, today);
    expect(weeklyCheckIn(monday, summary, settings)).toMatchObject({ state: "scheduled", next: on(32) });
    expect(weeklyCheckIn(monday, { ...summary, reviewDate: on(35) }, settings)).toMatchObject({ state: "proposal", week: on(32) });
    expect(weeklyCheckIn({ ...plan, accepted: { week: today, proposalId: "id", kcal: 2000 } }, summary, settings)).toMatchObject({ state: "scheduled", next: on(36) });
  });

  it("warns about a fast goal but uses the required rate for both loss and gain", () => {
    for (const sign of [-1, 1]) {
      const currentPlan = startCoaching({ ...goal, kg: 100 + 2.1 * sign }, today);
      const review = weeklyCheckIn(currentPlan, summary, settings);
      expect(review).toMatchObject({ state: "proposal", fast: true, targets: { kcal: 3000 + 1155 * sign, protein: 150, fiber: 30 } });
      if (review.state !== "proposal") throw new Error("Missing proposal");
      for (const kcal of [review.targets.kcal, 2100]) {
        const targets = coachingTargets(review.current, kcal, review.range)!;
        expect(targets.carbs / targets.fat).toBeCloseTo(review.current.carbs / review.current.fat);
        expect(targets.protein * 4 + targets.carbs * 4 + targets.fat * 9).toBeCloseTo(kcal);
      }
    }
  });

  it("proposes maintenance after the date and never divides by zero on the date", () => {
    const expired = { ...plan, goal: { ...goal, date: on(28) } };
    expect(weeklyCheckIn(expired, summary, settings)).toMatchObject({ state: "proposal", fast: false, weeklyKg: 0, targets: { kcal: 3000 } });
    expect(weeklyCheckIn({ ...plan, goal: { ...goal, date: today, kg: 100 } }, summary, settings)).toMatchObject({ state: "proposal", targets: { kcal: 3000 } });
  });

  it("withholds targets when evidence is stale, incomplete or sensitive to the model window", () => {
    for (const evidence of [{ state: "Holding" }, { state: "Stale" }, { trend: null }, { tdeeMid: null }, { interpretation: "Window-sensitive" }] as const) {
      expect(weeklyCheckIn(plan, { ...summary, ...evidence }, settings)).toMatchObject({ state: "blocked", reason: "evidence" });
    }
  });

  it("withholds implausible calories and a missing macro split instead of inventing a target", () => {
    expect(weeklyCheckIn({ ...plan, goal: { ...goal, kg: 50 } }, summary, settings)).toMatchObject({ state: "blocked", reason: "target" });
    expect(weeklyCheckIn(plan, summary, { ...settings, fatTarget: 0, carbTarget: 0 })).toMatchObject({ state: "blocked", reason: "macros" });
    expect(coachingTargets({ kcal: 2500, protein: 600, carbs: 200, fat: 10, fiber: 30 }, 2300, { min: 1200, max: 8000 })).toBeNull();
  });
});
