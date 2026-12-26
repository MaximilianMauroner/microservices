// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Ingredient, Kitchen, Leftover, StockItem } from "../../../products/kitchen/domain.js";

const mocks = vi.hoisted(() => ({ run: vi.fn(), invalidate: vi.fn() }));
vi.mock("../../../products/kitchen/server-functions.js", () => ({ runKitchenAction: mocks.run }));
vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ invalidate: mocks.invalidate, preloadRoute: async () => undefined }),
  Link: ({ children }: { children: unknown }) => children
}));

const { KitchenPantryPage } = await import("../../../products/kitchen/ui/pantry.js");
const { Toaster } = await import("../../../platform/ui/components/ui/toast.js");
const { LanguageProvider } = await import("../../../products/kitchen/ui/language.js");
const { KitchenError } = await import("../../../products/kitchen/domain.js");

const kitchen: Kitchen = { id: "kitchen", name: "Home", groups: [], members: [], hidden: false, mcpEnabled: false };
const ingredient: Ingredient = { id: "tomatoes", name: "Tomatoes", unit: "piece", section: "Gemüse", otherGroups: [], nutrition: { kcal: null, protein: null, carbs: null, fat: null }, notes: "", recipeCount: 0 };
const stock: StockItem = { ingredientId: ingredient.id, ingredient: ingredient.name, unit: ingredient.unit, section: ingredient.section, amount: 12 };
const input = () => document.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;

afterEach(() => vi.resetAllMocks());

async function show(check: () => Promise<void>, language: "en" | "de" = "en", leftovers: Leftover[] = []) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mocks.run.mockResolvedValue({});
  mocks.invalidate.mockResolvedValue(undefined);
  try {
    await act(async () => root.render(<LanguageProvider value={language}><Toaster timeout={0}><KitchenPantryPage
      kitchen={kitchen} kitchens={[kitchen]} isAdmin today="2026-11-02" ingredients={[ingredient]}
      recipes={[]} stock={[stock]} leftovers={leftovers}
    /></Toaster></LanguageProvider>));
    await check();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

async function edit(value: string) {
  await act(async () => {
    input().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input().blur());
}

const error = () => {
  const id = input().getAttribute("aria-describedby");
  return id ? document.getElementById(id) : null;
};

async function press(key: string) {
  await act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
}

it.each([
  ["", "Enter an amount, or press Escape to keep the old one."],
  ["  ", "Enter an amount, or press Escape to keep the old one."],
  ["abc", "Enter a number of 0 or more, such as 250 or 1.5."],
  ["-3", "Enter a number of 0 or more, such as 250 or 1.5."],
  ["1e3", "Enter a number of 0 or more, such as 250 or 1.5."],
  ["2000000", "Enter at most 1,000,000."]
])("keeps the typed amount %j, explains why it is not saved, and saves nothing", (value, message) => show(async () => {
  await edit(value);
  expect(mocks.run).not.toHaveBeenCalled();
  expect(input().value).toBe(value);
  expect(input().getAttribute("aria-invalid")).toBe("true");
  expect(error()?.textContent).toBe(message);
}));

it("shows the amount error in German", () => show(async () => {
  await edit("viel");
  expect(input().value).toBe("viel");
  expect(error()?.textContent).toBe("Gib eine Zahl ab 0 ein, zum Beispiel 250 oder 1,5.");
}, "de"));

it("restores the saved amount and clears the error on Escape", () => show(async () => {
  await edit("abc");
  await act(async () => input().focus());
  await press("Escape");
  expect(input().value).toBe("12");
  expect(input().hasAttribute("aria-invalid")).toBe(false);
  expect(input().hasAttribute("aria-describedby")).toBe(false);
  expect(mocks.run).not.toHaveBeenCalled();
}));

it("keeps focus on a wrong amount when Enter is pressed, so it can be fixed in place", () => show(async () => {
  await act(async () => {
    input().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), "-3");
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Enter");
  expect(document.activeElement).toBe(input());
  expect(input().getAttribute("aria-invalid")).toBe("true");
  expect(error()?.textContent).toBe("Enter a number of 0 or more, such as 250 or 1.5.");
  expect(mocks.run).not.toHaveBeenCalled();
}));

it("clears the error once the amount is corrected, then saves it", () => show(async () => {
  await edit("abc");
  await edit("7,5");
  expect(input().hasAttribute("aria-invalid")).toBe(false);
  expect(error()).toBeNull();
  expect(mocks.run).toHaveBeenCalledWith({ data: { kitchenId: "kitchen", action: { type: "stock.set", ingredientId: ingredient.id, operationId: expect.any(String), expected: { amount: 12, unit: "piece" }, amount: 7.5 } } });
}));

it("shows a German message for a kitchen error code from the server", () => show(async () => {
  mocks.run.mockRejectedValueOnce(new KitchenError("This ingredient does not exist.", "not_found"));
  await edit("24");
  expect(input().value).toBe("12");
  expect(document.body.textContent).toContain("Das gibt es in der Küche nicht mehr. Lade die Seite neu und versuche es dann erneut.");
  expect(document.body.textContent).not.toContain("This ingredient does not exist.");
}, "de"));

it("restores the saved amount after an edit fails", () => show(async () => {
  mocks.run.mockRejectedValueOnce(new Error("Enter an amount of 0 or more."));
  await edit("24");
  expect(mocks.run).toHaveBeenCalledWith({ data: { kitchenId: "kitchen", action: { type: "stock.set", ingredientId: ingredient.id, operationId: expect.any(String), expected: { amount: 12, unit: "piece" }, amount: 24 } } });
  expect(input().value).toBe("12");
  expect(document.body.textContent).toContain("Enter an amount of 0 or more.");
}));

it("disables amount editing while its change is pending", () => show(async () => {
  let finish!: (value: object) => void;
  mocks.run.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await edit("24");
  expect(input().disabled).toBe(true);
  await act(async () => finish({}));
  expect(input().disabled).toBe(false);
}));

it("still accepts an explicit zero amount", () => show(async () => {
  await edit("0");
  expect(mocks.run).toHaveBeenCalledWith({ data: { kitchenId: "kitchen", action: { type: "stock.set", ingredientId: ingredient.id, operationId: expect.any(String), expected: { amount: 12, unit: "piece" }, amount: 0 } } });
}));

it("cannot undo over a purchase from another device", () => show(async () => {
  let current = stock.amount;
  mocks.run.mockImplementation(async ({ data: { action } }) => {
    if (action.expected && (action.expected.amount !== current || action.expected.unit !== stock.unit)) {
      throw new KitchenError("Stock changed.", "conflict");
    }
    current = action.amount;
    return {};
  });
  await edit("8");
  expect(current).toBe(8);
  current += 5;
  const undo = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Undo")!;
  await act(async () => undo.click());
  expect(current).toBe(13);
  expect(mocks.run.mock.lastCall?.[0].data.action.expected).toEqual({ amount: 8, unit: "piece" });
}));

it.each([["Throw away", 2], ["Ate 1 serving", 1]] as const)("restores the original batch after %s", async (label, servings) => {
  const { manualBatch } = await import("../../../products/kitchen/domain.js");
  const batch = { ...manualBatch(2, 400), cookedGrams: 800, recipeId: "recipe", revision: 3 };
  const leftover = { id: "batch", name: "Rice", servings, useBy: "2026-11-04", batch };
  const button = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === text)!;
  await show(async () => {
    await act(async () => button(label).click());
    const { undoId } = mocks.run.mock.calls[0]![0].data.action;
    await act(async () => button("Undo").click());
    expect(mocks.run.mock.lastCall?.[0].data.action).toEqual({ type: "leftover.restore", id: "batch", undoId, revision: 3 });
    expect(undoId).toEqual(expect.any(String));
  }, "en", [leftover]);
});
