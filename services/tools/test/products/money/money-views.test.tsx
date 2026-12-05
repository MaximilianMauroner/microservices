// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import * as Router from "@tanstack/react-router";

import { describe, expect, it, vi } from "vitest";
import type { MoneyTrackerPageData } from "../../../platform/protected-data.js";
import { MoneyTrackerPage } from "../../../products/money/money-tracker-page.js";
import { MoneySpendingView } from "../../../products/money/money-spending-view.js";

vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));

const currentMonth = `${new Date().toISOString().slice(0, 7)}-01`;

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
      vi.unstubAllGlobals();
    }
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
});
