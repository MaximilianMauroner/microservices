// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MoneyDuplicatePair } from "../../../products/money/money-repository.js";
import { DuplicateQueue } from "../../../products/money/money-review-view.js";
import { MoneyLedger } from "../../../products/money/money-import-service.js";
import { decideMoneyDuplicates } from "../../../products/money/money-route-handlers.js";
import type { PlatformRouteInput } from "../../../platform/route-handlers.js";

const invalidate = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tanstack/react-router", async (importOriginal) => ({ ...(await importOriginal<object>()), useRouter: () => ({ invalidate }) }));

const item = (id: string, occurredAt: string): MoneyDuplicatePair["copy"] => ({
  id, occurredAt, accountName: "Sample account", description: "Sample shop", amountMinor: -1250, feeMinor: 0, taxMinor: 0, currency: "EUR",
  status: "completed", sourceType: "Card Payment", flowKind: "spend", category: "uncategorized", categoryOrigin: "source", needsTransferReview: false
});
const pair = (id: string, decision?: MoneyDuplicatePair["decision"]): MoneyDuplicatePair => ({ id, copy: item(`${id}-copy`, "2031-05-06T11:20:00Z"), original: item(`${id}-original`, "2031-05-06T10:20:00Z"), ...(decision ? { decision } : {}) });

afterEach(() => { vi.unstubAllGlobals(); invalidate.mockClear(); });

async function show(pairs: readonly MoneyDuplicatePair[], use: (host: HTMLElement, press: (name: string) => Promise<void>) => Promise<void>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<DuplicateQueue pairs={pairs} />));
    await use(host, (name) => act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === name)!.click()));
  } finally {
    await act(async () => root.unmount()); host.remove();
  }
}

describe("possible duplicates", () => {
  it("says that both rows count and saves the answer for one pair", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true, affectedCount: 1, skippedCount: 0 }));
    vi.stubGlobal("fetch", fetch);
    await show([pair("a"), pair("b")], async (host, press) => {
      expect(host.textContent).toContain("Both rows count until you decide");
      expect(host.querySelectorAll("li")).toHaveLength(2);
      await press("Same payment");
      await press("Different payments");
      await press("All 2 are the same");
      expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))])).toEqual([
        ["/api/money/duplicates", { pairIds: ["a"], decision: "same" }],
        ["/api/money/duplicates", { pairIds: ["a"], decision: "different" }],
        ["/api/money/duplicates", { pairIds: ["a", "b"], decision: "same" }]
      ]);
      expect(invalidate).toHaveBeenCalledTimes(3);
    });
  });

  it("confirms more pairs than one request can hold", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true, affectedCount: 1, skippedCount: 1 }));
    vi.stubGlobal("fetch", fetch);
    await show(Array.from({ length: 900 }, () => pair(crypto.randomUUID())), async (host, press) => {
      await press("All 900 are the same");
      expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).pairIds.length)).toEqual([400, 400, 100]);
      expect(Math.max(...fetch.mock.calls.map(([, init]) => String(init.body).length))).toBeLessThan(16_384);
      expect(host.textContent).toContain("3 pairs not joined");
    });
  });

  it("offers an undo for a decision", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true, affectedCount: 1, skippedCount: 0 }));
    vi.stubGlobal("fetch", fetch);
    await show([pair("a", "same")], async (host, press) => {
      expect(host.textContent).toContain("Same payment, counted once");
      expect(host.textContent).not.toContain("Both rows count");
      await press("Undo");
      expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ pairIds: ["a"], decision: "open" });
    });
  });

  it("shows both payments of a decision", async () => {
    await show([{ ...pair("a", "different"), original: { ...item("b", "2031-05-06T10:20:00Z"), description: "Bakery" } }], async (host) => {
      const text = document.getElementById(host.querySelector("details button")!.getAttribute("aria-describedby")!)!.textContent;
      expect(text).toContain("Bakery");
      expect(text).toContain("Sample shop");
    });
  });

  it("shows why a decision was not saved", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Sample reason." }, { status: 400 })));
    await show([pair("a")], async (host, press) => {
      await press("Same payment");
      expect(host.querySelector('[role="alert"]')!.textContent).toBe("Sample reason.");
    });
  });

  it.each([
    ["same", "same", 200], ["different", "different", 200], ["open", undefined, 200], ["delete", undefined, 400]
  ])("handles the decision '%s' in the API", async (decision, stored, status) => {
    const decideDuplicates = vi.fn().mockResolvedValue({ affectedCount: 1, skippedCount: 0 });
    const pairIds = ["11111111-1111-4111-8111-111111111111"];
    const request = new Request("https://tools.example.test/api/money/duplicates", { method: "POST", headers: { origin: "https://tools.example.test", "content-type": "application/json" }, body: JSON.stringify({ pairIds, decision }) });
    const response = await decideMoneyDuplicates({ request, params: {}, context: { principal: { subject: "subject", email: "operator@example.test" }, runtime: { publicOrigin: "https://tools.example.test", moneyImports: { owner: () => new MoneyLedger({ decideDuplicates } as never) } } } } as unknown as PlatformRouteInput);
    expect(response.status).toBe(status);
    if (status === 200) expect(decideDuplicates).toHaveBeenCalledWith({ pairIds, decision: stored });
    else expect(decideDuplicates).not.toHaveBeenCalled();
  });
});
