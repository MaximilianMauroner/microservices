import { describe, expect, it } from "vitest";
import { portfolioChartPoints, portfolioMovingAverage } from "../../../products/money/money-ledger-views.js";

import { groupMonth } from "../../../products/money/money-history.js";

describe("Money investments", () => {
  it("bounds portfolio graph points while preserving trade markers and basis changes", () => {
    const history = Array.from({ length: 2_000 }, (_, index) => ({
      date: `2020-01-${String(index + 1).padStart(4, "0")}`,
      marketValue: index,
      costBasis: index < 1_000 ? 500 : 750
    }));
    const trades = [
      { date: history[700]!.date, eventKind: "buy" as const, symbol: "ETF", quantity: "1", amountMinor: 10_000, feeMinor: 0, currency: "EUR" },
      { date: "9999-12-31", eventKind: "sell" as const, symbol: "ETF", quantity: "1", amountMinor: 12_000, feeMinor: 0, currency: "EUR" }
    ];

    const points = portfolioChartPoints(history, trades);

    expect(points.length).toBeLessThanOrEqual(480);
    expect(points[0]?.date).toBe(history[0]!.date);
    expect(points.at(-1)?.date).toBe(history.at(-1)!.date);
    expect(points.find((point) => point.date === history[700]!.date)?.buyMarker).toBeDefined();
    expect(points.at(-1)?.sellMarker).toBeDefined();
    expect(points.some((point) => point.date === history[999]!.date)).toBe(true);
    expect(points.some((point) => point.date === history[1_000]!.date)).toBe(true);
  });

  it("uses the trailing 90 calendar days for the portfolio trendline", () => {
    const points = portfolioMovingAverage([
      { date: "2026-01-01", marketValue: 100, costBasis: 100, target7Percent: 100 },
      { date: "2026-03-31", marketValue: 200, costBasis: 100, target7Percent: 101 },
      { date: "2026-04-01", marketValue: 300, costBasis: 100, target7Percent: 102 }
    ]);
    expect(points.map((point) => point.movingAverage90)).toEqual([100, 150, 250]);
  });
});

describe("Money rules and imports", () => {
  it("uses persisted account roles instead of label suffixes for allocation", () => {
    const grouped = groupMonth({ date: "2026-08-01", values: { cash: 10, investment: 20 }, observedAccounts: ["cash", "investment"], total: 30 }, { cash: "cash", investment: "investment" });
    expect(grouped).toMatchObject({ money: 10, stocks: 20 });
  });
});
