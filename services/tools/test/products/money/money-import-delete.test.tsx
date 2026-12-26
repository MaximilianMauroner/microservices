// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { MoneyTrackerPageData } from "../../../platform/protected-data.js";
import { MoneyImportHistory } from "../../../products/money/money-ledger-views.js";

vi.mock("@tanstack/react-router", async (importOriginal) => ({ ...(await importOriginal<object>()), useRouter: () => ({ invalidate: async () => undefined }) }));

afterEach(() => vi.unstubAllGlobals());

it("closes the question when a deletion is refused, so the reason is readable", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Nothing was deleted. Sample reason." }, { status: 400 })));
  const item = { id: "one", filename: "sample.csv", format: "revolut_savings_statement_v1", bytes: 10, rowCount: 1, insertedCount: 1, duplicateCount: 0, committedAt: "2026-01-31T12:00:00.000Z", createdBy: "sample", replay: false } as unknown as MoneyTrackerPageData["imports"][number];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const dialog = () => document.querySelector('[role="alertdialog"]');
  try {
    await act(async () => root.render(<MoneyImportHistory imports={[item]} />));
    await act(async () => host.querySelector<HTMLElement>('[aria-label="Delete sample.csv"]')!.click());
    expect(dialog()).not.toBeNull();
    await act(async () => [...dialog()!.querySelectorAll("button")].find((button) => button.textContent === "Delete import data")!.click());
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(host.textContent).toContain("Nothing was deleted. Sample reason.");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
