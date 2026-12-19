import { addDays, dailyMeanWeights, type DailyWeight, type WeightReading } from "@tools-platform/service/bodyshop-contract";

export const CHANGE_DAYS = 30;

export type WeightSummary = Readonly<{
  days: readonly DailyWeight[];
  latest: DailyWeight | null;
  /** The latest weight against the first weigh-in day of the 30 days before it. */
  change: Readonly<{ kg: number; since: string }> | null;
}>;

/** A snapshot cached by an app version before the weight page has no history yet. */
export function weightSummary(history: readonly WeightReading[] | undefined): WeightSummary {
  const days = dailyMeanWeights(history ?? []);
  const latest = days.at(-1) ?? null;
  const start = latest ? days.find((one) => one.day >= addDays(latest.day, -CHANGE_DAYS)) : undefined;
  return { days, latest, change: latest && start && start.day !== latest.day ? { kg: latest.kg - start.kg, since: start.day } : null };
}

export function rollingWeightAverages(days: readonly DailyWeight[]): readonly DailyWeight[] {
  return days.map(({ day }, index) => {
    const start = addDays(day, -6);
    const week = days.slice(0, index + 1).filter((one) => one.day >= start);
    return { day, kg: week.reduce((sum, one) => sum + one.kg, 0) / week.length };
  });
}

/** Match the service's exclusive bounds and accept either decimal separator. */
export function parseWeight(input: string): number | undefined {
  const value = input.trim().replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(value)) return undefined;
  const kg = Number(value);
  return kg > 20 && kg < 400 ? kg : undefined;
}

function measuredAt(reading: WeightReading): number {
  const timestamp = reading.external?.measuredAt ?? reading.loggedAt;
  return timestamp ? Date.parse(timestamp) : 0;
}

/** Older imports may have only a day. Keep reverse snapshot order for ties. */
export function newestFirst(history: readonly WeightReading[]): WeightReading[] {
  return [...history].reverse().sort((a, b) =>
    b.day.localeCompare(a.day) || measuredAt(b) - measuredAt(a) || (b.time ?? "").localeCompare(a.time ?? ""));
}

export function isMeasurement(one: WeightReading): boolean {
  return one.kg > 0 && one.source !== "Estimated";
}

export function readingKg(value: number, language: "en" | "de"): string {
  return value.toLocaleString(language === "de" ? "de-AT" : "en-US", { minimumFractionDigits: 1, maximumFractionDigits: 15 });
}
