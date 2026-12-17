// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MoneyTrackerPageData } from "../../../platform/protected-data.js";
import { MoneyActivityView, partialSaveMessage } from "../../../products/money/money-activity-view.js";

const invalidate = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tanstack/react-router", async (importOriginal) => ({ ...(await importOriginal<object>()), useRouter: () => ({ invalidate }) }));
vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));
// The real picker is a cmdk popover; a plain button keeps this test about the save flow.
vi.mock("../../../products/money/money-category-picker.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  MoneyCategoryPicker: ({ ariaLabel, onValue, disabled }: { ariaLabel?: string; onValue: (value: "groceries") => void; disabled?: boolean }) => (
    <button type="button" aria-label={ariaLabel} disabled={disabled} onClick={() => onValue("groceries")}>Pick</button>
  ),
}));

const row = (id: string, description: string): MoneyTrackerPageData["activity"][number] => ({
  id, occurredAt: "2026-01-01T12:00:00Z", accountName: "Account", description, amountMinor: -300, feeMinor: 0, taxMinor: 0, currency: "EUR", status: "completed", sourceType: "Card Payment", flowKind: "spend", category: "uncategorized", categoryOrigin: "source", needsTransferReview: false,
});

afterEach(() => { vi.unstubAllGlobals(); invalidate.mockClear(); });

describe("bulk categorization", () => {
  it("keeps saved rows visible and reports what is left when a later save fails", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, affectedCount: 1 }))
      .mockResolvedValueOnce(Response.json({ message: "The ledger changed. Reload and try again." }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<MoneyActivityView activity={[row("a", "Bakery"), row("b", "Market")]} transactionCount={2} reviewCounts={{ uncategorized: 2, transfers: 0 }} />));
      for (const name of ["Bakery", "Market"]) await act(async () => host.querySelector<HTMLElement>(`[aria-label="Select ${name}"]`)!.click());
      expect(host.textContent).toContain("2 selected");
      await act(async () => host.querySelector<HTMLElement>('[aria-label="Set a category for the selected rows"]')!.click());
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(host.textContent).toContain("Some changes not saved");
      expect(host.textContent).toContain("1 row now uses Groceries. 1 row was not saved and stays selected: The ledger changed. Reload and try again.");
      expect(host.textContent).toContain("1 selected");
      expect(host.querySelector('[aria-label="Category for Bakery: Groceries"]')).not.toBeNull();
      expect(host.querySelector('[aria-label="Category for Market: Uncategorized"]')).not.toBeNull();
      expect(invalidate).toHaveBeenCalledOnce();
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("uses singular wording after a successful bulk save", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, affectedCount: 1 })));
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<MoneyActivityView activity={[row("a", "Bakery"), row("b", "Market")]} transactionCount={2} reviewCounts={{ uncategorized: 2, transfers: 0 }} />));
      for (const name of ["Bakery", "Market"]) await act(async () => host.querySelector<HTMLElement>(`[aria-label="Select ${name}"]`)!.click());
      await act(async () => host.querySelector<HTMLElement>('[aria-label="Set a category for the selected rows"]')!.click());
      expect(host.textContent).toContain("2 rows now use Groceries.");
      expect(host.textContent).not.toContain("selected");
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("words partial saves with the right agreement", () => {
    expect(partialSaveMessage(0, 3, "dining", "Offline")).toBe("Offline");
    expect(partialSaveMessage(1, 1, "dining", "Offline")).toBe("Offline");
    expect(partialSaveMessage(2, 5, "dining", "Offline")).toBe("2 rows now use Dining. 3 rows were not saved and stay selected: Offline");
  });
});
