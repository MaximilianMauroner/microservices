import { queryStatisticsForQuantity, requestAuthorization, type QuantityTypeIdentifier, type StatisticsOptions, type UnitForIdentifier } from "@kingstinct/react-native-healthkit";
import { healthAdapter, readRequestAnswered } from "./adapter.ios";
import type { DeviceMetric, DeviceMetricDay } from "./device-metrics";

const types = {
  activeCalories: ["HKQuantityTypeIdentifierActiveEnergyBurned"], exercise: ["HKQuantityTypeIdentifierAppleExerciseTime"],
  distance: ["HKQuantityTypeIdentifierDistanceWalkingRunning"], totalCalories: ["HKQuantityTypeIdentifierActiveEnergyBurned", "HKQuantityTypeIdentifierBasalEnergyBurned"],
  floors: ["HKQuantityTypeIdentifierFlightsClimbed"], speed: ["HKQuantityTypeIdentifierWalkingSpeed"], elevation: [],
  bodyFat: ["HKQuantityTypeIdentifierBodyFatPercentage"], heartRate: ["HKQuantityTypeIdentifierHeartRate"], restingHeartRate: ["HKQuantityTypeIdentifierRestingHeartRate"],
} as const satisfies Record<DeviceMetric, readonly QuantityTypeIdentifier[]>;
export const deviceMetricsAvailability = healthAdapter.availability;
export const openDeviceMetricsSettings = healthAdapter.openSettings;
export const deviceMetricGranted = async (metric: DeviceMetric) => types[metric].length > 0 && await readRequestAnswered(types[metric]);
export async function grantedDeviceMetrics() {
  const keys = Object.keys(types) as DeviceMetric[];
  const result = await Promise.all(keys.map(deviceMetricGranted));
  return keys.filter((_, i) => result[i]);
}
export async function requestDeviceMetrics(metrics: readonly DeviceMetric[]) {
  const all = new Set<QuantityTypeIdentifier>();
  for (const metric of metrics) for (const type of types[metric]) all.add(type);
  if (all.size) await requestAuthorization({ toRead: [...all] });
}

export async function readDeviceMetric(metric: DeviceMetric, day: DeviceMetricDay, active: () => boolean): Promise<number | null> {
  if (!active() || day.start >= day.end) return null;
  const filter = { date: { startDate: new Date(day.start), endDate: new Date(day.end), strictStartDate: true } };
  async function statistic<T extends QuantityTypeIdentifier>(type: T, unit: UnitForIdentifier<T>, kind: StatisticsOptions = "cumulativeSum") {
    const value = await queryStatisticsForQuantity(type, [kind], { unit, filter });
    return (kind === "mostRecent" ? value.mostRecentQuantity : kind === "discreteAverage" ? value.averageQuantity : value.sumQuantity)?.quantity ?? null;
  }
  switch (metric) {
    case "activeCalories": return statistic(types.activeCalories[0], "kcal");
    case "totalCalories": {
      const [active, basal] = await Promise.all(types.totalCalories.map(type => statistic(type, "kcal")));
      return active != null && basal != null ? active + basal : null;
    }
    case "distance": return statistic(types.distance[0], "km");
    case "exercise": return statistic(types.exercise[0], "min");
    case "floors": return statistic(types.floors[0], "count");
    case "speed": return statistic(types.speed[0], "km/hr", "discreteAverage");
    case "heartRate": return statistic(types.heartRate[0], "count/min", "discreteAverage");
    case "restingHeartRate": return statistic(types.restingHeartRate[0], "count/min", "discreteAverage");
    case "bodyFat": {
      const fraction = await statistic(types.bodyFat[0], "%", "mostRecent");
      return fraction === null ? null : fraction * 100;
    }
    case "elevation": return null;
  }
}
