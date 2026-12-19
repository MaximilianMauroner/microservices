import type { WeightReading } from "@tools-platform/service/bodyshop-contract";
import { expect, it } from "vitest";
import { isMeasurement, newestFirst, parseWeight, readingKg, rollingWeightAverages, weightSummary } from "./weight";

const reading = (day: string, kg: number, source = "App"): WeightReading => ({ id: `${day}-${kg}`, day, kg, time: null, notes: "", source });

it("shows the latest day's mean and the change since the first weigh-in of the 30 days before it", () => {
  const summary = weightSummary([reading("2026-09-20", 99), reading("2026-10-15", 98), reading("2026-11-10", 97.2), reading("2026-11-10", 96.8)]);
  expect(summary.latest).toEqual({ day: "2026-11-10", kg: 97 });
  expect(summary.change).toEqual({ kg: -1, since: "2026-10-15" });
  expect(summary.days).toHaveLength(3);
});

it("has no change from one weigh-in day, and leaves estimated weights out", () => {
  const summary = weightSummary([reading("2026-11-01", 80, "Estimated"), reading("2026-11-10", 81)]);
  expect(summary.latest).toEqual({ day: "2026-11-10", kg: 81 });
  expect(summary.change).toBeNull();
});

it("reads a snapshot without history as no weigh-ins", () => {
  expect(weightSummary(undefined)).toEqual({ days: [], latest: null, change: null });
});

it("averages measured days in the last seven calendar days, including earlier readings outside the chart range", () => {
  const { days } = weightSummary([
    reading("2026-11-01", 90),
    reading("2026-11-02", 82),
    reading("2026-11-02", 78),
    reading("2026-11-04", 60, "Estimated"),
    reading("2026-11-08", 76),
  ]);
  expect(rollingWeightAverages(days).at(-1)).toEqual({ day: "2026-11-08", kg: 78 });
});

it("keeps the latest reading separate from the chart's daily average", () => {
  const day = "2026-12-19";
  const latest = { ...reading(day, 106.5), loggedAt: "2026-12-19T08:30:00Z" };
  const earlier = { ...reading(day, 107.1), external: {
    provider: "healthkit" as const, sourceApp: "Scale", externalId: "1", offsetSeconds: 3600,
    measuredAt: "2026-12-19T08:00:00Z", modifiedAt: "2026-12-19T09:00:00Z",
  } };
  const history = [latest, earlier, reading(day, 110, "Estimated")];
  expect(newestFirst(history).find(isMeasurement)?.kg).toBe(106.5);
  expect(weightSummary(history).latest?.kg).toBeCloseTo(106.8);
  expect(newestFirst(history)[0]).toBe(latest);
  expect(history[1]).toBe(earlier);
  expect(readingKg(latest.kg, "de")).toBe("106,5");
  expect(readingKg(106.55, "en")).toBe("106.55");
});

it("orders older imports by day and time and ignores estimates", () => {
  const day = "2026-12-19";
  const later = { ...reading(day, 76), time: "15:00" };
  expect(newestFirst([later, { ...reading(day, 75), time: "12:00" }, reading("2026-12-18", 79)]).find(isMeasurement)).toBe(later);
  expect(newestFirst([reading(day, 80, "Estimated")]).find(isMeasurement)).toBeUndefined();
});

it("accepts dot and comma decimals and checks the same limits as logWeight", () => {
  for (const input of ["106.5", " 106,5 "]) expect(parseWeight(input)).toBe(106.5);
  for (const input of ["", "20", "400", "106.", "1e2", "0x70", "106,5.2"]) expect(parseWeight(input)).toBeUndefined();
});

it("keeps extra decimal places when opening a reading", () => {
  for (const language of ["en", "de"] as const) {
    expect(parseWeight(readingKg(75.1234, language))).toBe(75.1234);
  }
});
