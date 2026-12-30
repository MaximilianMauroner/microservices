// @vitest-environment jsdom
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import * as Router from "@tanstack/react-router";

import { describe, expect, it, vi } from "vitest";
import type { MoneyTrackerPageData } from "../../../platform/protected-data.js";
import { MoneyTrackerPage } from "../../../products/money/money-tracker-page.js";
import { MoneyInvestmentsView } from "../../../products/money/money-ledger-views.js";
import { MoneySpendingView } from "../../../products/money/money-spending-view.js";
import { MoneyReviewView } from "../../../products/money/money-review-view.js";
import { MoneyRulesView } from "../../../products/money/money-rules-view.js";
import { formatMonth } from "../../../products/money/money-ui.js";

vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));

const currentMonth = "2026-12-01";

function pageData(overrides: Partial<MoneyTrackerPageData> = {}): MoneyTrackerPageData {
  return {
    actor: "operator@example.test",
    accounts: ["cash", "savings", "broker"],
    accountLabels: { cash: "Girokonto", savings: "Tagesgeld", broker: "Depot" },
    accountRoles: { cash: "cash", savings: "cash", broker: "investment" },
    accountLastObserved: { cash: currentMonth, savings: "2026-01-01", broker: currentMonth },
    deprecatedAccountIds: [],
    months: [
      { date: "2026-01-01", total: 1_500, values: { cash: 1_000, savings: 500 }, observedAccounts: ["cash", "savings"] },
      { date: currentMonth, total: 3_700, values: { cash: 1_200, savings: 500, broker: 2_000 }, observedAccounts: ["cash", "broker"] },
    ],
    imports: [],
    activity: [],
    transactionCount: 0,
    revertedCount: 0,
    currentMonthTransactionAccounts: [],
    transferReview: { linkedPairs: 0, unlinkedCount: 0, unresolvedPositiveCount: 0, unresolvedNegativeCount: 0 },
    transferReviewGroups: [],
    categoryRules: [],
    transferRules: [],
    transferPairRules: [],
    transferRuleOptions: [],
    spending: { months: [], categories: [], categoryMonths: [], merchantMonths: [], categoryActivity: [], uncategorizedCount: 0 },
    investments: { positions: [], trades: [], totals: { eventCount: 0, boughtMinor: 0, soldMinor: 0, incomeMinor: 0, feesMinor: 0, taxesMinor: 0 }, realized: { positions: [], totals: { saleCount: 0, proceedsMinor: 0, costBasisMinor: 0, gainMinor: 0, unmatchedSaleCount: 0 } } },
    planning: { ready: false, unresolvedTransferCount: 0, medianMonthlyNetMinor: 0, observedMonthCount: 0, projections: [] },
    reviewCounts: { uncategorized: 0, transfers: 0 },
    reviewQueue: { items: [], commonCategories: [] },
    duplicatePairs: [],
    marketData: { asOf: "2026-08-10T12:00:00.000Z", positions: [], history: [], totals: { costBasisMinor: 0, knownMarketValueMinor: 0, knownUnrealizedGainMinor: 0, complete: true } },
    ...overrides,
  };
}

const spending: MoneyTrackerPageData["spending"] = {
  months: [
    { month: "2026-06", observed: true, spendMinor: 200_000, refundsMinor: 0, incomeMinor: 400_000, feesMinor: 500, taxesMinor: 0, netCashFlowMinor: 199_500 },
    { month: "2026-07", observed: true, spendMinor: 295_000, refundsMinor: 5_000, incomeMinor: 400_000, feesMinor: 0, taxesMinor: 0, netCashFlowMinor: 105_000 },
  ],
  categories: [],
  categoryMonths: [
    { month: "2026-06", category: "groceries", amountMinor: 40_000, count: 8 },
    { month: "2026-07", category: "groceries", amountMinor: 50_000, count: 9 },
    { month: "2026-07", category: "travel", amountMinor: 120_000, count: 2 },
    { month: "2026-07", category: "uncategorized", amountMinor: 3_000, count: 1 },
  ],
  merchantMonths: [
    { month: "2026-07", category: "groceries", description: "BILLA", amountMinor: 30_000, count: 6 },
    { month: "2026-07", category: "groceries", description: "SPAR", amountMinor: 20_000, count: 3 },
  ],
  categoryActivity: [],
  uncategorizedCount: 1,
};

describe("Money redesign views", () => {
  it("saves deprecation and restoration, shows server errors, and blocks duplicate actions while busy", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${currentMonth}T12:00:00Z`) });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const invalidate = vi.fn(async () => {});
    const router = vi.spyOn(Router, "useRouter").mockReturnValue({ invalidate } as unknown as ReturnType<typeof Router.useRouter>);
    let finishRequest!: (response: Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);
    const data = pageData({
      deprecatedAccountIds: ["savings"],
      months: [{ date: currentMonth, total: 0, values: { cash: 0, savings: 0 }, observedAccounts: ["cash"] }],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<MoneyTrackerPage {...data} view="accounts" />));
      const update = [...host.querySelectorAll("button")].find((button) => button.textContent === "Update")!;
      await act(async () => update.click());
      expect(host.querySelector('form[aria-label="New balance for Girokonto"]')).not.toBeNull();
      expect(fetch).not.toHaveBeenCalled();
      await act(async () => update.click());
      const deprecate = host.querySelector<HTMLButtonElement>('[aria-label="Deprecate Girokonto"]')!;
      const restore = host.querySelector<HTMLButtonElement>('[aria-label="Restore Tagesgeld"]')!;
      fetch.mockImplementationOnce(() => new Promise((resolve) => { finishRequest = resolve; }));
      await act(async () => deprecate.click());
      expect(deprecate.disabled).toBe(true);
      expect(restore.disabled).toBe(true);
      expect(host.textContent).toContain("Saving…");
      expect(fetch).toHaveBeenCalledWith("/api/money/accounts", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: "cash", deprecated: true }),
      });
      expect(invalidate).not.toHaveBeenCalled();
      await act(async () => finishRequest(Response.json({ message: "The latest balance is no longer zero." }, { status: 409 })));
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("no longer zero");
      expect(deprecate.disabled).toBe(false);
      expect(invalidate).not.toHaveBeenCalled();
      fetch.mockResolvedValueOnce(Response.json({ ok: true }));
      await act(async () => deprecate.click());
      expect(invalidate).toHaveBeenCalledOnce();
      expect(host.querySelector('[role="alert"]')).toBeNull();
      await act(async () => root.render(<MoneyTrackerPage {...data} deprecatedAccountIds={["cash", "savings"]} view="accounts" />));
      expect(host.querySelector('table[aria-label="Account balances"]')?.textContent).not.toContain("Girokonto");
      fetch.mockResolvedValueOnce(Response.json({ ok: true }));
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Restore Tagesgeld"]')!.click());
      expect(fetch).toHaveBeenLastCalledWith("/api/money/accounts", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: "savings", deprecated: false }),
      });
      expect(invalidate).toHaveBeenCalledTimes(2);
      await act(async () => root.render(<MoneyTrackerPage {...data} deprecatedAccountIds={["cash"]} view="accounts" />));
      expect(host.querySelector('table[aria-label="Account balances"]')?.textContent).toContain("Tagesgeld");
      expect(host.querySelector('[aria-label="Restore Tagesgeld"]')).toBeNull();
      expect(host.textContent).toContain("1 balance is older");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      router.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("attributes fractional historical contributions to deposits over ten years", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const dates = Array.from({ length: 6 }, (_, index) => `2026-0${index + 1}-01`);
    const history = dates.map((date, index) => {
      const value = 10_000 + index * 40;
      return { date, costBasisMinor: value, knownMarketValueMinor: value, knownUnrealizedGainMinor: 0, target7PercentMinor: value, inflationBenchmarkMinor: value, complete: true };
    });
    const data = pageData({
      months: dates.map((date) => ({ date, total: 0, values: { cash: 0 }, observedAccounts: ["cash"] })),
      marketData: { ...pageData().marketData, history },
    });
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<MoneyTrackerPage {...data} view="plan" />));
      await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "10Y")!.click());
      const summary = host.querySelector('[aria-label="Projection summary"]')!;
      const values = [...summary.querySelectorAll(".money-stat__value")].map((node) => node.textContent?.replaceAll("\u00a0", " "));
      expect(values.slice(0, 3)).toEqual(["150 €", "48 €", "0 €"]);
    } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
  });

  it("keeps the Plan contribution editable and its slider range large enough", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const dates = Array.from({ length: 6 }, (_, index) => `2026-0${index + 1}-01`);
    const data = pageData({
      months: dates.map((date) => ({ date, total: 1000, values: { cash: 1000 }, observedAccounts: ["cash"] })),
      marketData: { ...pageData().marketData, history: dates.map((date, index) => ({ date, costBasisMinor: 100_000 + index * 10_000, knownMarketValueMinor: 110_000 + index * 11_000, knownUnrealizedGainMinor: 10_000 + index * 1_000, target7PercentMinor: 100_000, inflationBenchmarkMinor: 100_000 + index * 10_100, complete: true })) },
    });
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<MoneyTrackerPage {...data} view="plan" />));
      const input = host.querySelector<HTMLInputElement>('input[aria-label="Monthly contribution in euro"]')!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      await act(async () => { setValue.call(input, ""); input.dispatchEvent(new Event("input", { bubbles: true })); });
      expect(input.value).toBe("");
      await act(async () => { setValue.call(input, "9000"); input.dispatchEvent(new Event("input", { bubbles: true })); });
      expect(input.value).toBe("9000");
      expect(host.textContent?.replaceAll("\u00a0", " ")).toContain("9.000 €");
    } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
  });

  it("filters categories when a keyboard user activates a month in the table", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<MoneySpendingView spending={spending} transferReview={{ linkedPairs: 0, unlinkedCount: 0, unresolvedPositiveCount: 0, unresolvedNegativeCount: 0 }} reviewCounts={{ uncategorized: 1, transfers: 0 }} />));
      const details = [...host.querySelectorAll("details")].find((item) => item.textContent?.includes("View monthly cash flow as a table"))!;
      await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
      const month = [...host.querySelectorAll("button")].find((button) => button.textContent === "Jun 2026")!;
      expect(month.getAttribute("aria-pressed")).toBe("false");
      await act(async () => month.click());
      expect(month.getAttribute("aria-pressed")).toBe("true");
      expect(host.textContent?.replaceAll("\u00a0", " ")).toContain("400 €");
      expect(host.textContent?.replaceAll("\u00a0", " ")).not.toContain("1.200 €");
      await act(async () => month.click());
      expect(month.getAttribute("aria-pressed")).toBe("false");
      expect(host.textContent?.replaceAll("\u00a0", " ")).toContain("1.200 €");
    } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
  });

  it("lists one Review entry per merchant and categorizes the whole group by default", () => {
    const item = { id: "t-1", occurredAt: "2026-09-24T10:00:00.000Z", accountName: "Revolut", description: "SQ *MARKT STAND", amountMinor: -2_340, feeMinor: 0, taxMinor: 0, currency: "EUR", status: "completed" as const, sourceType: "Card Payment", flowKind: "spend" as const, category: "uncategorized" as const, categoryOrigin: "source" as const, needsTransferReview: false };
    const html = renderToStaticMarkup(<MoneyReviewView {...pageData({
      reviewCounts: { uncategorized: 41, transfers: 0, spendingRows: 2_000 },
      reviewQueue: { items: [{ ...item, similarCount: 3, groupTotalMinor: -9_360, firstOccurredAt: "2026-07-02T10:00:00.000Z", suggestions: ["groceries"] }], commonCategories: ["groceries", "dining", "shopping"] },
    })} tab="queue" />);
    expect(html).toContain("Revolut · 4 rows · 2 Jul – 24 Sep");
    expect(html).toMatch(/−93,60\s€[\s\S]*latest\s−23,40\s€/);
    expect(html).toContain("All 4 rows and future imports");
    expect(html).toContain("Only the latest, 24 Sep");
    const radioBefore = (labelFor: string) => html.slice(0, html.indexOf(`for="${labelFor}"`)).split('role="radio"').at(-1)!;
    expect(radioBefore("scope-t-1-merchant")).toContain('aria-checked="true"');
    expect(radioBefore("scope-t-1-transaction")).toContain('aria-checked="false"');
    expect(html).toContain("41 rows of 2,000 spending and refund rows. Grouped by merchant, largest first.");
    expect(html).toContain("These groups cover 4 of 41 rows.");
  });

  it("highlights only a category the merchant had before, not a common fallback", () => {
    const item = { id: "t-9", occurredAt: "2026-09-24T10:00:00.000Z", accountName: "Revolut", description: "OMV", amountMinor: -5_000, feeMinor: 0, taxMinor: 0, currency: "EUR", status: "completed" as const, sourceType: "Card Payment", flowKind: "spend" as const, category: "uncategorized" as const, categoryOrigin: "source" as const, needsTransferReview: false, similarCount: 9, groupTotalMinor: -50_000, firstOccurredAt: "2026-01-02T10:00:00.000Z" };
    const render = (suggestions: readonly ("dining" | "transport")[]) => renderToStaticMarkup(<MoneyReviewView {...pageData({
      reviewCounts: { uncategorized: 10, transfers: 0 },
      reviewQueue: { items: [{ ...item, suggestions }], commonCategories: ["dining"] },
    })} tab="queue" />);
    const buttonFor = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? "";
    expect(buttonFor(render([]), "Dining")).not.toMatch(/bg-secondary/);
    expect(buttonFor(render(["transport"]), "Transport")).toMatch(/bg-secondary/);
  });

  it("explains the first check-in instead of a bridge of zeros", () => {
    const overview = { cash: [], bridge: { baselineNetWorthMinor: 100, marketMinor: 0, incomeMinor: 0, spendingMinor: 0, otherMinor: 0, currentNetWorthMinor: 100 }, spending: { currentTotalMinor: 0, previousTotalMinor: 0, categories: [] } };
    const render = (days: readonly string[]) => renderToStaticMarkup(<MoneyTrackerPage {...pageData({ checkIn: { days, baseline: days.at(-2) ?? days[0]!, positions: [], unpricedNames: [], overview } })} view="overview" />);
    const first = render(["2026-09-17"]);
    expect(first).toContain("First check-in 17 Sep");
    expect(first).not.toContain("Net worth now");
    expect(render(["2026-08-17", "2026-09-17"])).toContain("Net worth now");
  });

  it("writes short months with an apostrophe year, so Dec 2026 does not read as 26 December", () => {
    expect(formatMonth("2026-12", true)).toBe("Dec ’26");
    expect(formatMonth("2026-12")).toBe("Dec 2026");
  });

  it("shows unpriced holdings with a No price badge and an incomplete-total banner", () => {
    const data = pageData({
      marketData: {
        asOf: "2026-08-10T12:00:00.000Z",
        positions: [{
          canonicalKey: "unmapped:revolut:AMZN",
          name: "AMZN",
          assetClass: "unknown",
          quantity: "1",
          costBasisMinor: 10_000,
          state: "unpriced"
        }],
        history: [],
        totals: { costBasisMinor: 10_000, knownMarketValueMinor: 0, knownUnrealizedGainMinor: 0, complete: false }
      }
    });
    const investmentsHtml = renderToStaticMarkup(<MoneyInvestmentsView marketData={data.marketData} investments={data.investments} />);
    expect(investmentsHtml).toContain("AMZN");
    expect(investmentsHtml).toContain("No price");
    expect(investmentsHtml).toContain("Portfolio total is incomplete");
    expect(investmentsHtml).toContain("1 position has no price, so market value leaves it out.");

    const overviewHtml = renderToStaticMarkup(<MoneyTrackerPage {...data} view="overview" />);
    expect(overviewHtml).toContain("some positions have no price");
    expect(overviewHtml).toContain("1 position without a price");
  });

  it("shows FX date badge when a USD position is stale due to an older exchange rate", () => {
    const data = pageData({
      marketData: {
        asOf: "2026-06-10T12:00:00.000Z",
        positions: [{
          canonicalKey: "listing:XNAS:AAPL",
          name: "Apple Inc.",
          assetClass: "equity",
          quantity: "1",
          costBasisMinor: 10_000,
          marketValueMinor: 12_000,
          unrealizedGainMinor: 2_000,
          close: "120",
          currency: "USD",
          quotePerEuro: "1",
          fxRateDate: "2026-01-15",
          priceDate: "2026-06-10",
          providerKey: "AAPL",
          state: "stale"
        }],
        history: [],
        totals: { costBasisMinor: 10_000, knownMarketValueMinor: 12_000, knownUnrealizedGainMinor: 2_000, complete: true }
      }
    });
    const investmentsHtml = renderToStaticMarkup(<MoneyInvestmentsView marketData={data.marketData} investments={data.investments} />);
    expect(investmentsHtml).toContain("FX from 15 Jan");
    expect(investmentsHtml).not.toContain("Price from 10 Jun");
  });

  it("clears a stale transfer-rule preview after a save conflict", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        matchCount: 1,
        previewToken: "a".repeat(64),
        examples: [{ id: "tx-1", date: "2026-06-01", accountName: "Revolut", description: "REVOLUT TOPUP", amountMinor: -1000, currency: "EUR" }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: "rule_preview_stale",
        message: "The unresolved transfers changed. Preview the rule again."
      }), { status: 400, headers: { "Content-Type": "application/json" } }));
    const data = pageData({
      transferRuleOptions: [{ provider: "revolut", sourceType: "Transfer", count: 1, unresolvedCount: 1 }],
      transferReview: { linkedPairs: 0, unlinkedCount: 1, unresolvedPositiveCount: 0, unresolvedNegativeCount: 1 }
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          <MoneyRulesView
            accounts={data.accounts}
            accountLabels={data.accountLabels}
            accountRoles={data.accountRoles}
            categoryRules={data.categoryRules}
            transferRules={data.transferRules}
            transferPairRules={data.transferPairRules}
            transferRuleOptions={data.transferRuleOptions}
            transferReview={data.transferReview}
          />
        );
      });
      const providerSelect = [...host.querySelectorAll("select")].find((select) => [...select.options].some((o) => o.value === "revolut"))!;
      await act(async () => {
        providerSelect.value = "revolut";
        providerSelect.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const previewButton = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Preview matches"))!;
      await act(async () => { previewButton.click(); });
      const saveButton = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Save rule and classify 1"))!;
      expect(saveButton).toBeDefined();
      await act(async () => { saveButton.click(); });
      expect(host.textContent).toContain("The unresolved transfers changed. Preview the rule again.");
      expect(host.textContent).not.toContain("Save rule and classify 1");
    } finally {
      await act(async () => { root.unmount(); });
      host.remove();
      fetchMock.mockRestore();
    }
  });

  it("computes the portfolio unrealized percentage from priced positions only", () => {
    const data = pageData({
      marketData: {
        asOf: "2026-08-10T12:00:00.000Z",
        positions: [
          {
            canonicalKey: "listing:XNAS:AAPL",
            name: "Apple Inc.",
            assetClass: "equity",
            quantity: "1",
            costBasisMinor: 10_000,
            marketValueMinor: 13_000,
            unrealizedGainMinor: 3_000,
            close: "130",
            currency: "EUR",
            priceDate: "2026-08-10",
            providerKey: "AAPL",
            state: "fresh"
          },
          {
            canonicalKey: "unmapped:revolut:AMZN",
            name: "AMZN",
            assetClass: "unknown",
            quantity: "1",
            costBasisMinor: 90_000,
            state: "unpriced"
          }
        ],
        history: [],
        totals: { costBasisMinor: 100_000, knownMarketValueMinor: 13_000, knownUnrealizedGainMinor: 3_000, complete: false }
      }
    });
    const html = renderToStaticMarkup(<MoneyInvestmentsView marketData={data.marketData} investments={data.investments} />);
    expect(html).toContain("+30.0%");
    expect(html).not.toContain("+3.0%");
  });

  it("labels stale price vs stale FX accurately on Investments and Review", () => {
    const data = pageData({
      marketData: {
        asOf: "2026-05-06T10:00:00.000Z",
        positions: [
          {
            canonicalKey: "listing:XNAS:AAPL",
            name: "Apple Inc.",
            assetClass: "equity",
            quantity: "1",
            costBasisMinor: 10_000,
            marketValueMinor: 12_000,
            unrealizedGainMinor: 2_000,
            close: "120",
            currency: "USD",
            quotePerEuro: "1.2",
            fxRateDate: "2026-04-30",
            priceDate: "2026-05-01",
            providerKey: "AAPL",
            state: "stale",
            staleReason: "price"
          },
          {
            canonicalKey: "listing:XNAS:MSFT",
            name: "Microsoft Corporation",
            assetClass: "equity",
            quantity: "1",
            costBasisMinor: 10_000,
            marketValueMinor: 12_000,
            unrealizedGainMinor: 2_000,
            close: "120",
            currency: "USD",
            quotePerEuro: "1.2",
            fxRateDate: "2026-01-15",
            priceDate: "2026-05-06",
            providerKey: "MSFT",
            state: "stale",
            staleReason: "fx"
          }
        ],
        history: [],
        totals: { costBasisMinor: 20_000, knownMarketValueMinor: 24_000, knownUnrealizedGainMinor: 4_000, complete: true }
      }
    });
    const investmentsHtml = renderToStaticMarkup(<MoneyInvestmentsView marketData={data.marketData} investments={data.investments} />);
    expect(investmentsHtml).toContain("Price from 1 May");
    expect(investmentsHtml).not.toContain("FX from 30 Apr");
    expect(investmentsHtml).toContain("FX from 15 Jan");

    const reviewHtml = renderToStaticMarkup(<MoneyReviewView {...data} tab="queue" />);
    expect(reviewHtml).toContain("Price from 1 May");
    expect(reviewHtml).not.toContain("FX from 30 Apr");
    expect(reviewHtml).toContain("FX from 15 Jan");
  });

  it("uses accurate Overview/Review price wording and offers Other in the Investments asset filter", () => {
    const staleOnly = pageData({
      marketData: {
        asOf: "2026-06-10T12:00:00.000Z",
        positions: [{
          canonicalKey: "listing:XNAS:AAPL",
          name: "Apple Inc.",
          assetClass: "equity",
          quantity: "1",
          costBasisMinor: 10_000,
          marketValueMinor: 12_000,
          unrealizedGainMinor: 2_000,
          close: "120",
          currency: "USD",
          quotePerEuro: "1",
          fxRateDate: "2026-01-15",
          priceDate: "2026-06-10",
          providerKey: "AAPL",
          state: "stale",
          staleReason: "fx"
        }],
        history: [],
        totals: { costBasisMinor: 10_000, knownMarketValueMinor: 12_000, knownUnrealizedGainMinor: 2_000, complete: true }
      }
    });
    const staleOverview = renderToStaticMarkup(<MoneyTrackerPage {...staleOnly} view="overview" />);
    expect(staleOverview).not.toContain("totals leave");
    expect(staleOverview).toContain("1 old exchange rate");
    expect(staleOverview).not.toContain("1 old price");
    const staleInvestments = renderToStaticMarkup(<MoneyInvestmentsView marketData={staleOnly.marketData} investments={staleOnly.investments} />);
    expect(staleInvestments).toContain("1 needs review");
    expect(staleInvestments).not.toContain("without a current price");
    expect(staleOverview).toContain("review to keep totals up to date.");
    const staleReview = renderToStaticMarkup(<MoneyReviewView {...staleOnly} tab="queue" />);
    expect(staleReview).toContain("Portfolio value uses the last known price for these positions.");

    const unpricedOnly = pageData({
      marketData: {
        asOf: "2026-06-10T12:00:00.000Z",
        positions: [{
          canonicalKey: "unmapped:revolut:AMZN",
          name: "AMZN",
          assetClass: "unknown",
          quantity: "1",
          costBasisMinor: 10_000,
          state: "unpriced"
        }],
        history: [],
        totals: { costBasisMinor: 10_000, knownMarketValueMinor: 0, knownUnrealizedGainMinor: 0, complete: false }
      }
    });
    const unpricedOverview = renderToStaticMarkup(<MoneyTrackerPage {...unpricedOnly} view="overview" />);
    expect(unpricedOverview).toContain("totals leave unpriced positions out until you review them.");
    const unpricedReview = renderToStaticMarkup(<MoneyReviewView {...unpricedOnly} tab="queue" />);
    expect(unpricedReview).toContain("Positions without a price are left out of portfolio value.");
    expect(unpricedReview).not.toContain("last known price");

    const investmentsHtml = renderToStaticMarkup(<MoneyInvestmentsView marketData={unpricedOnly.marketData} investments={unpricedOnly.investments} />);
    expect(investmentsHtml).toMatch(/<option[^>]*value="unknown"[^>]*>Other<\/option>/);
  });
});
