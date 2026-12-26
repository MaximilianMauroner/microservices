import { describe, expect, it, vi } from "vitest";
import { MoneyMarketDataService } from "../../../products/money/money-market-data-service.js";
import { MoneyMarketProviderError } from "../../../products/money/money-market-data-provider.js";
import type { MoneyMarketDataRepository } from "../../../products/money/money-market-data-repository.js";
import { projectMoneyTrajectory } from "../../../products/money/money-plan-domain.js";
import { moneyFinancialHistory } from "../../../products/money/money-tracker-domain.js";

describe("money market-data service", () => {
  it.each(["daily", "monthly"] as const)("clears %s history on an unquoted liquidation day until repurchase", async (history) => {
    const repository = fakeRepository();
    const events = [
      investmentEvent("2026-01-01", "buy", "1", -10_000),
      investmentEvent("2026-01-25", "sell", "1", 10_000),
      investmentEvent("2026-04-01", "buy", "1", -10_000)
    ];
    repository.readValuationInputs = vi.fn().mockResolvedValue({ events, prices: [] });
    repository.readHistoryInputs = vi.fn().mockResolvedValue({
      prices: ["2026-01-01", "2026-03-01", "2026-04-01"].map((date) => ({
        canonicalKey: "listing:XNAS:AAPL", date, close: "100", currency: "EUR"
      })),
      usdRates: [], inflationIndices: []
    });
    const snapshot = await new MoneyMarketDataService(repository).snapshot("owner", { history });
    const cash = ["2026-01-25", "2026-03-01", "2026-04-01"].map((date) => ({
      date, cashValue: 100, observedCashAccountCount: 1, cashAccountCount: 1
    }));
    expect(moneyFinancialHistory(cash, snapshot.history)).toMatchObject([
      { stocks: 0, total: 100, observed: true, portfolioDate: "2026-01-25" },
      { stocks: 0, total: 100, observed: true },
      { stocks: 100, total: 200, observed: true }
    ]);
  });

  it("keeps monthly balances and check-in moves equal when daily chart data is omitted", async () => {
    const repository = fakeRepository();
    const events = [investmentEvent("2026-01-01", "buy", "2", -20_000)];
    repository.readValuationInputs = vi.fn().mockResolvedValue({ events, prices: [{ canonicalKey: "listing:XNAS:AAPL", providerKey: "AAPL", close: "130", priceDate: "2026-02-28", currency: "EUR" }] });
    repository.readHistoryInputs = vi.fn().mockResolvedValue({
      prices: ["2026-01-01", "2026-01-15", "2026-01-31", "2026-02-01", "2026-02-28"].map((date, index) => ({ canonicalKey: "listing:XNAS:AAPL", date, close: String(100 + index * 10), currency: "EUR" })),
      usdRates: [], inflationIndices: [],
    });
    const service = new MoneyMarketDataService(repository);
    const daily = await service.snapshot("owner", { since: "2026-01-15" });
    const monthly = await service.snapshot("owner", { since: "2026-01-15", history: "monthly" });
    expect(monthly.history.map((point) => point.date)).toEqual(["2026-01-01", "2026-01-31", "2026-02-01", "2026-02-28"]);
    expect(monthly.positions).toEqual(daily.positions);
    expect(monthly.totals).toEqual(daily.totals);
    expect(monthly.movesSince).toEqual(daily.movesSince);
    const cash = [{ date: "2026-01-01", cashValue: 200, observedCashAccountCount: 1, cashAccountCount: 1 }, { date: "2026-02-01", cashValue: 300, observedCashAccountCount: 1, cashAccountCount: 1 }];
    expect(moneyFinancialHistory(cash, monthly.history)).toEqual(moneyFinancialHistory(cash, daily.history));
    const noHistory = await service.snapshot("owner", { since: "2026-01-15", history: "none" });
    expect(noHistory.history).toEqual([]);
    expect(noHistory.movesSince).toEqual(daily.movesSince);
  });

  it("values remaining FIFO lots in EUR and exposes stale data", async () => {
    const repository = fakeRepository();
    repository.readValuationInputs = vi.fn().mockResolvedValue({
      events: [
        investmentEvent("2026-01-01", "buy", "2", -20_000),
        investmentEvent("2026-02-01", "sell", "0.5", 8_000)
      ],
      prices: [{
        canonicalKey: "listing:XNAS:AAPL",
        providerKey: "AAPL",
        close: "250",
        priceDate: "2026-08-01",
        currency: "USD",
        quotePerEuro: "1.25"
      }]
    });
    repository.readHistoryInputs = vi.fn().mockResolvedValue({
      prices: [
        { canonicalKey: "listing:XNAS:AAPL", date: "2026-01-01", close: "100", currency: "USD" },
        { canonicalKey: "listing:XNAS:AAPL", date: "2026-02-01", close: "200", currency: "USD" }
      ],
      usdRates: [{ date: "2026-01-01", quoteCurrency: "USD", quotePerEuro: "1.25" }],
      inflationIndices: [{ date: "2025-12-31", value: "125" }, { date: "2026-01-31", value: "126" }]
    });
    const service = new MoneyMarketDataService(repository, undefined, undefined, () => new Date("2026-08-10T12:00:00Z"));

    expect(await service.snapshot("owner")).toMatchObject({
      positions: [{
        canonicalKey: "listing:XNAS:AAPL",
        quantity: "1.5",
        costBasisMinor: 15_000,
        marketValueMinor: 30_000,
        unrealizedGainMinor: 15_000,
        state: "stale"
      }],
      totals: {
        costBasisMinor: 15_000,
        knownMarketValueMinor: 30_000,
        knownUnrealizedGainMinor: 15_000,
        complete: true
      },
      history: [
        { date: "2026-01-01", costBasisMinor: 20_000, knownMarketValueMinor: 16_000, knownUnrealizedGainMinor: -4_000, inflationBenchmarkMinor: 20_000, target7PercentMinor: 20_000, complete: true },
        { date: "2026-02-01", costBasisMinor: 15_000, knownMarketValueMinor: 24_000, knownUnrealizedGainMinor: 9_000, inflationBenchmarkMinor: 15_160, target7PercentMinor: 15_115, complete: true }
      ]
    });
  });

  it.each([10_000, 30_000])("keeps returns flat after a partial sale from a %i-cent lot", async (cost) => {
    const repository = fakeRepository();
    const months = Array.from({ length: 6 }, (_, index) => ({ date: `2026-0${index + 1}-28`, total: 200 }));
    repository.readValuationInputs = vi.fn().mockResolvedValue({
      events: [investmentEvent("2026-01-01", "buy", "2", -cost), investmentEvent("2026-06-05", "sell", "1", 10_000)],
      prices: []
    });
    repository.readHistoryInputs = vi.fn().mockResolvedValue({
      prices: months.map(({ date }) => ({ canonicalKey: "listing:XNAS:AAPL", date, close: "100", currency: "EUR" })),
      usdRates: [], inflationIndices: [{ date: "2026-01-01", value: "100" }]
    });
    const { history } = await new MoneyMarketDataService(repository).snapshot("owner", { history: "monthly" });
    const plan = projectMoneyTrajectory(months, 12, history);
    expect(plan?.annualGrowthRate).toBeCloseTo(0);
    expect(plan?.monthlyContribution).toBe(-20);
    expect(plan?.annualInflationRate).toBeCloseTo(0);
  });

  it("reports each position's market move since a check-in", async () => {
    const repository = fakeRepository();
    const events = [
      investmentEvent("2026-01-01", "buy", "2", -20_000),
      investmentEvent("2026-02-01", "sell", "0.5", 8_000)
    ];
    repository.readValuationInputs = vi.fn().mockResolvedValue({
      events,
      prices: [{ canonicalKey: "listing:XNAS:AAPL", providerKey: "AAPL", close: "250", priceDate: "2026-08-07", currency: "USD", quotePerEuro: "1.25" }]
    });
    repository.readHistoryInputs = vi.fn().mockResolvedValue({
      prices: [{ canonicalKey: "listing:XNAS:AAPL", date: "2026-01-01", close: "100", currency: "USD" }],
      usdRates: [{ date: "2026-01-01", quoteCurrency: "USD", quotePerEuro: "1.25" }],
      inflationIndices: []
    });
    const service = new MoneyMarketDataService(repository, undefined, undefined, () => new Date("2026-08-10T12:00:00Z"));

    expect((await service.snapshot("owner")).movesSince).toBeUndefined();
    expect((await service.snapshot("owner", { since: "2026-01-15" })).movesSince).toMatchObject({
      baseline: "2026-01-15",
      moves: [{ canonicalKey: "listing:XNAS:AAPL", baselineValueMinor: 16_000, soldMinor: 8_000, currentValueMinor: 30_000, moveMinor: 22_000, returnPercent: 137.5, closed: false }],
      unpricedNames: []
    });
  });

  it("replays missing prices older than the rolling window during scheduled reconciliation", async () => {
    const repository = fakeRepository();
    repository.syncTargets = vi.fn().mockResolvedValue([{ seriesId: "a", providerKey: "TEST", currency: "EUR",
      firstRequiredDate: "2025-01-01", lastPriceDate: "2026-08-08" }]);
    const missing = { date: "2025-03-10", close: "200", currency: "EUR" };
    const yahoo = { dailySeries: vi.fn().mockResolvedValue({ bars: [missing] }) };
    const service = new MoneyMarketDataService(repository, yahoo, undefined, () => new Date("2026-08-10T12:00:00Z"),
      { euroAreaHicp: vi.fn().mockResolvedValue([]) });
    await service.sync({ reconcile: true });
    expect(yahoo.dailySeries).toHaveBeenCalledWith({ providerKey: "TEST", currency: "EUR" }, "2025-01-01", "2026-08-10");
    expect(repository.saveSeriesSuccess).toHaveBeenCalledWith(expect.objectContaining({ bars: [missing] }));
  });

  it("continues other series after a provider failure and refreshes ECB rates", async () => {
    const repository = fakeRepository();
    repository.syncTargets = vi.fn().mockResolvedValue([
      { seriesId: "a", canonicalKey: "listing:XNAS:AAPL", providerKey: "AAPL", currency: "USD", timezone: "America/New_York", firstRequiredDate: "2026-01-01" },
      { seriesId: "b", canonicalKey: "listing:XNAS:MSFT", providerKey: "MSFT", currency: "USD", timezone: "America/New_York", firstRequiredDate: "2026-02-01", lastPriceDate: "2026-08-08" }
    ]);
    const yahoo = {
      dailySeries: vi.fn()
        .mockResolvedValueOnce({ providerKey: "AAPL", name: "Apple", currency: "USD", splits: [], bars: [{ date: "2026-08-10", close: "200", currency: "USD" }] })
        .mockRejectedValueOnce(new MoneyMarketProviderError("rate_limited", "limited"))
    };
    const ecb = {
      usdRates: vi.fn().mockResolvedValue([{ date: "2026-08-10", quoteCurrency: "USD", quotePerEuro: "1.2" }])
    };
    const inflation = {
      euroAreaHicp: vi.fn().mockResolvedValue([{ date: "2026-07-31", value: "129.1" }])
    };
    const service = new MoneyMarketDataService(repository, yahoo, ecb, () => new Date("2026-08-10T12:00:00Z"), inflation);

    await expect(service.sync()).resolves.toEqual({ series: 2, succeeded: 1, failed: 1, pricesSaved: 1, ratesSaved: 1, inflationIndicesSaved: 1 });
    expect(yahoo.dailySeries).toHaveBeenNthCalledWith(2, { providerKey: "MSFT", currency: "USD" }, "2026-08-01", "2026-08-10");
    expect(repository.saveSeriesFailure).toHaveBeenCalledWith(expect.objectContaining({ seriesId: "b", errorCode: "rate_limited" }));
  });
});

function fakeRepository(): MoneyMarketDataRepository {
  return {
    syncCatalog: vi.fn().mockResolvedValue(undefined),
    syncTargets: vi.fn().mockResolvedValue([]),
    saveSeriesSuccess: vi.fn().mockResolvedValue(undefined),
    saveSeriesFailure: vi.fn().mockResolvedValue(undefined),
    saveUsdRates: vi.fn().mockResolvedValue(undefined),
    saveInflationIndices: vi.fn().mockResolvedValue(undefined),
    readValuationInputs: vi.fn().mockResolvedValue({ events: [], prices: [] }),
    readHistoryInputs: vi.fn().mockResolvedValue({ prices: [], usdRates: [], inflationIndices: [] }),
    readiness: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined)
  };
}

function investmentEvent(occurredAt: string, eventKind: "buy" | "sell", quantity: string, baseAmountMinor: number) {
  return {
    accountKey: "broker",
    canonicalKey: "listing:XNAS:AAPL",
    name: "Apple Inc.",
    assetClass: "equity",
    occurredAt: `${occurredAt}T12:00:00Z`,
    localDate: occurredAt,
    sourceOrder: "0001",
    eventKind,
    quantity,
    baseAmountMinor,
    baseFeeMinor: 0
  } as const;
}
