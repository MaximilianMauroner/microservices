import type { SleepSession } from "./contract";

type Period = Pick<SleepSession, "startTime" | "endTime">;

// HealthKit stores each sleep stage separately. Keep near-contiguous stages on the final wake date.
export function sleepNights(stages: readonly Period[]): SleepSession[] {
  const nights: (Period & { asleep: Period[] })[] = [];
  for (const stage of [...stages].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime))) {
    const start = Date.parse(stage.startTime), end = Date.parse(stage.endTime);
    if (!(end > start)) continue;
    const night = nights.at(-1);
    if (night && start <= Date.parse(night.endTime) + 60 * 60_000) {
      if (end > Date.parse(night.endTime)) night.endTime = stage.endTime;
      night.asleep.push(stage);
    } else nights.push({ ...stage, asleep: [stage] });
  }
  return nights;
}
