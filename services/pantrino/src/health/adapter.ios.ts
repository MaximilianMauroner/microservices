import {
  authorizationStatusFor, AuthorizationRequestStatus, AuthorizationStatus, CategoryValueSleepAnalysis,
  ComparisonPredicateOperator, deleteObjects, getRequestStatusForAuthorization, isHealthDataAvailable,
  queryCategorySamples, queryQuantitySamples, queryQuantitySamplesWithAnchor, queryStatisticsForQuantity,
  requestAuthorization, saveQuantitySample, type ObjectTypeIdentifier, type QuantitySampleTyped,
} from "@kingstinct/react-native-healthkit";
import type { WeightChange } from "@tools-platform/service/bodyshop-contract";
import { Linking } from "react-native";
import type { HealthAdapter, HealthFeature } from "./contract";
import { sleepNights } from "./sleep-nights";

const mass = "HKQuantityTypeIdentifierBodyMass";
const reads = { weight: mass, steps: "HKQuantityTypeIdentifierStepCount", sleep: "HKCategoryTypeIdentifierSleepAnalysis" } as const;
const dietary = {
  kcal: "HKQuantityTypeIdentifierDietaryEnergyConsumed", protein: "HKQuantityTypeIdentifierDietaryProtein",
  fat: "HKQuantityTypeIdentifierDietaryFatTotal", carbs: "HKQuantityTypeIdentifierDietaryCarbohydrates",
  fiber: "HKQuantityTypeIdentifierDietaryFiber",
} as const;

// HealthKit hides read denial. This only tells us that the permission sheet has already been answered.
export async function readRequestAnswered(toRead: readonly ObjectTypeIdentifier[]) {
  return await getRequestStatusForAuthorization({ toRead }) === AuthorizationRequestStatus.unnecessary;
}

function weight(sample: QuantitySampleTyped<typeof mass>): WeightChange {
  const measuredAt = sample.startDate.toISOString();
  return { type: "upsert", weight: {
    provider: "healthkit", kg: sample.quantity, externalId: sample.uuid,
    sourceApp: sample.sourceRevision.source.bundleIdentifier, measuredAt, modifiedAt: measuredAt, offsetSeconds: null,
  } };
}

function deleteNutrient(type: (typeof dietary)[keyof typeof dietary], id: string) {
  return deleteObjects(type, { metadata: { withMetadataKey: "HKSyncIdentifier", operatorType: ComparisonPredicateOperator.equalTo, value: id } });
}

const asleep: ReadonlySet<number> = new Set([CategoryValueSleepAnalysis.asleepUnspecified, CategoryValueSleepAnalysis.asleepCore, CategoryValueSleepAnalysis.asleepDeep, CategoryValueSleepAnalysis.asleepREM]);
const nutritionAllowed = () => Object.values(dietary).every(type => authorizationStatusFor(type) === AuthorizationStatus.sharingAuthorized);

export const healthAdapter: HealthAdapter = {
  sleepProvider: "healthkit",
  async availability() { return isHealthDataAvailable() ? "available" : "unavailable"; },
  async permissions() {
    const permissions: HealthFeature[] = [];
    for (const [feature, type] of Object.entries(reads)) {
      if (await readRequestAnswered([type])) permissions.push(feature as keyof typeof reads);
    }
    if (nutritionAllowed()) permissions.push("nutrition");
    return permissions;
  },
  async request(feature) {
    if (feature === "nutrition") {
      await requestAuthorization({ toShare: Object.values(dietary) });
      return nutritionAllowed();
    }
    await requestAuthorization({ toRead: [reads[feature]] });
    return readRequestAnswered([reads[feature]]);
  },
  async weights(since) {
    const samples = await queryQuantitySamples(mass, { limit: 0, unit: "kg", filter: { date: { startDate: new Date(since) } } });
    return { changes: samples.map(weight) };
  },
  async weightChanges(anchor, since) {
    const page = await queryQuantitySamplesWithAnchor(mass, { limit: 100, anchor, unit: "kg",
      filter: { date: { startDate: since ? new Date(since) : undefined } } });
    const changes: WeightChange[] = [...page.samples.map(weight), ...page.deletedSamples.map(sample => ({
      type: "delete" as const, externalId: sample.uuid, provider: "healthkit" as const,
    }))];
    return { changes, token: page.newAnchor, more: changes.length >= 100, expired: false };
  },
  async stepCount(start, end) {
    const result = await queryStatisticsForQuantity(reads.steps, ["cumulativeSum"], {
      unit: "count", filter: { date: { startDate: new Date(start), endDate: new Date(end), strictStartDate: true } },
    });
    return result.sumQuantity ? Math.round(result.sumQuantity.quantity) : undefined;
  },
  async sleepSessions(start, end) {
    const samples = await queryCategorySamples(reads.sleep, { limit: 0, filter: { date: { startDate: new Date(start), endDate: new Date(end) } } });
    return { sessions: sleepNights(samples.filter(sample => asleep.has(sample.value)).map(sample => ({
      startTime: sample.startDate.toISOString(), endTime: sample.endDate.toISOString(),
    }))) };
  },
  async upsertNutrition(record) {
    for (const key of Object.keys(dietary) as (keyof typeof dietary)[]) {
      const type = dietary[key], value = record.nutrients[key], id = record.id + "/" + key;
      if (value === null) { await deleteNutrient(type, id); continue; }
      const saved = await saveQuantitySample(type, key === "kcal" ? "kcal" : "g", value, new Date(record.start), new Date(record.end), {
        HKSyncIdentifier: id, HKSyncVersion: record.revision, HKFoodType: record.name, PantrinoMeal: record.meal,
      });
      if (!saved) throw new Error("Apple Health did not save this nutrient.");
    }
  },
  async deleteNutrition(id) {
    for (const [key, type] of Object.entries(dietary)) await deleteNutrient(type, id + "/" + key);
  },
  openSettings() { void Linking.openURL("x-apple-health://").catch(() => Linking.openSettings()); },
};
