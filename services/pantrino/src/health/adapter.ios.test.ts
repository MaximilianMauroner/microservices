import { expect, it, vi } from "vitest";
import { healthAdapter } from "./adapter.ios";
import { readHealthCheckIns } from "./check-ins";

const mocks = vi.hoisted(() => ({ sleep: vi.fn(), save: vi.fn(), delete: vi.fn(), weights: vi.fn() }));
vi.mock("react-native", () => ({ Linking: {} }));
vi.mock("@kingstinct/react-native-healthkit", () => ({
  CategoryValueSleepAnalysis: { asleepUnspecified: 1, asleepCore: 3, asleepDeep: 4, asleepREM: 5 },
  ComparisonPredicateOperator: { equalTo: 4 }, queryCategorySamples: mocks.sleep, saveQuantitySample: mocks.save,
  deleteObjects: mocks.delete, queryQuantitySamplesWithAnchor: mocks.weights,
}));

it("assigns overlapping overnight sleep stages to their wake date and excludes awake time", async () => {
  const stage = (value: number, start: string, end: string) => ({ value, startDate: new Date(start), endDate: new Date(end) });
  mocks.sleep.mockResolvedValue([
    stage(0, "2026-01-08T20:00Z", "2026-01-09T08:00Z"), stage(3, "2026-01-08T21:00Z", "2026-01-08T23:00Z"),
    stage(2, "2026-01-08T23:00Z", "2026-01-08T23:30Z"), stage(5, "2026-01-08T23:30Z", "2026-01-09T05:30Z"),
    stage(4, "2026-01-09T01:00Z", "2026-01-09T02:00Z"),
  ]);
  await expect(readHealthCheckIns("sleep", healthAdapter, Date.parse("2026-01-09T12:00Z"), () => {}))
    .resolves.toEqual([{ day: "2026-01-09", sleep: 8, sleepProvider: "healthkit" }]);
});

it("imports anchored weight deletions under Apple's source ID", async () => {
  mocks.weights.mockResolvedValue({ samples: [], deletedSamples: [{ uuid: "watch" }], newAnchor: "next" });
  await expect(healthAdapter.weightChanges("previous", "2026-01-01T00:00Z")).resolves.toMatchObject({
    changes: [{ type: "delete", provider: "healthkit", externalId: "watch" }], token: "next",
  });
});

it("uses the same nutrient identity on retry and removes values cleared by an edit", async () => {
  const record = { id: "meal", revision: 3, name: "Apple", meal: "Snack" as const, start: "2026-01-09T13:00Z", end: "2026-01-09T13:01Z",
    nutrients: { kcal: 50, fiber: null, fat: null, carbs: 12, protein: null } };
  mocks.save.mockResolvedValue({ uuid: "sample" });
  await healthAdapter.upsertNutrition(record);
  await healthAdapter.upsertNutrition(record);
  const twoAttempts = mocks.save.mock.calls.filter(call => call[1] === "kcal");
  expect(twoAttempts).toHaveLength(2);
  expect(twoAttempts[0]).toEqual(twoAttempts[1]);
  expect(twoAttempts[0]?.[5]).toMatchObject({ HKSyncIdentifier: "meal/kcal", HKSyncVersion: 3, HKFoodType: "Apple" });
  expect(mocks.delete).toHaveBeenCalledWith("HKQuantityTypeIdentifierDietaryFiber", { metadata: { withMetadataKey: "HKSyncIdentifier", operatorType: 4, value: "meal/fiber" } });
});
