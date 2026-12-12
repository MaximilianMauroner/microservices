import { describe, expect, it } from "vitest";
import { stepEnergy } from "../../../products/bodyshop/model/energy.js";
import { runModel } from "../../../products/bodyshop/model/engine.js";
import { checkIn, completeDays, dailyWeights, on, settings } from "./model-fixtures.js";

const days = completeDays(30);
const model = runModel({ days, weights: dailyWeights(30), checkIns: [], settings, asOf: on(29) });
const profile = { heightCm: 180, strideRatio: 0.4, walkingCost: 0.5, age: 40, sex: "Male" as const };

describe("step energy", () => {
  const reports = Array.from({ length: 29 }, (_, offset) => checkIn(on(offset), { steps: offset === 28 ? 20000 : 10000, reported: offset === 10 ? null : "Complete" }));

  it("splits maintenance into a non-walking base and each day's walking estimate", () => {
    const steps = stepEnergy(model, days, reports, settings, profile, 28);
    const meanWalking = (20 * 360 + 720) / 21;
    expect(steps.days).toHaveLength(90);
    expect(steps).toMatchObject({ stepDays: 21, status: "Scenario only", calibrationText: "21 / 21 usable calibration days", restingText: "1,930 kcal | equation only" });
    expect(steps.meanWalking).toBeCloseTo(meanWalking, 9);
    expect(steps.base).toBeCloseTo(3000 - meanWalking, 9);
    expect(steps.resting).toBeCloseTo(1930, 9);
    const last = steps.latest;
    expect(last?.day).toBe(on(28));
    expect(last?.distanceKm).toBeCloseTo(14.4, 9);
    expect(last?.walkingKcal).toBeCloseTo(720, 9);
    expect(last?.totalKcal).toBeCloseTo(3000 - meanWalking + 720, 9);
    expect(last?.balance).toBeCloseTo(meanWalking - 720, 9);
    expect(last?.remainingKcal).toBeCloseTo(3000 - meanWalking - 1930, 9);
  });

  it("uses the Check-ins reported status, so a day without a report has no balance", () => {
    const day = stepEnergy(model, days, reports, settings, profile, 28).days.find((one) => one.day === on(10));
    expect(day).toMatchObject({ status: "Unknown", balance: null, loggedKcal: 3000 });
  });

  it("withholds conflicting step counts and reports a sparse history", () => {
    const conflicting = [checkIn(on(20), { steps: 10000 }), checkIn(on(20), { steps: 12000 })];
    const steps = stepEnergy(model, days, conflicting, settings, { ...profile, age: null }, 28);
    expect(steps.days.find((one) => one.day === on(20))).toMatchObject({ steps: null, status: "Conflicting step reports" });
    expect(steps).toMatchObject({ base: null, status: "Usable step history sparse", resting: null, restingText: "Not estimated" });
  });
});
