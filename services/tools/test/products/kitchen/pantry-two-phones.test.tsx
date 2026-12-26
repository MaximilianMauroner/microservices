// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Ingredient, Kitchen, StockItem } from "../../../products/kitchen/domain.js";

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
const { STOCK_CHANGED } = await import("../../../products/kitchen/domain.js");

const kitchen: Kitchen = { id: "kitchen", name: "Home", groups: [], members: [], hidden: false, mcpEnabled: false };
const ingredient: Ingredient = { id: "tomatoes", name: "Tomatoes", unit: "piece", section: "Gemüse", otherGroups: [], nutrition: { kcal: null, protein: null, carbs: null, fat: null }, notes: "", recipeCount: 0 };
const stock: StockItem = { ingredientId: ingredient.id, ingredient: ingredient.name, unit: ingredient.unit, section: ingredient.section, amount: 12 };
const input = () => document.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;

afterEach(() => vi.resetAllMocks());

async function show(check: (rerender: (amount: number) => void) => Promise<void>, language: "en" | "de" = "en") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mocks.run.mockResolvedValue({});
  mocks.invalidate.mockResolvedValue(undefined);
  try {
    const render = (amount: number) => root.render(<LanguageProvider value={language}><Toaster timeout={0}><KitchenPantryPage
      kitchen={kitchen} kitchens={[kitchen]} isAdmin today="2026-11-02" ingredients={[ingredient]}
      recipes={[]} stock={[{ ...stock, amount }]} leftovers={[]}
    /></Toaster></LanguageProvider>);
    await act(async () => render(stock.amount));
    await check(render);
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

const button = (name: string) => [...document.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const click = (name: string) => act(async () => button(name)!.click());

/** The server with one stock row, another phone that can change it, and answers that can get lost. */
function server() {
  const state = { amount: stock.amount, version: "", lose: 0 };
  const receipts = new Map<string, boolean>();
  mocks.run.mockImplementation(async ({ data: { action } }) => {
    if (!receipts.has(action.operationId)) {
      const fits = action.expected && action.expected.amount === state.amount && (!action.undoOf || action.undoOf === state.version);
      receipts.set(action.operationId, fits);
      if (fits) { state.amount = action.amount; state.version = action.operationId; }
    }
    if (state.lose) { state.lose -= 1; throw new Error("Failed to fetch"); }
    // The browser gets only the message of a server error, never its code.
    if (!receipts.get(action.operationId)) throw new Error(STOCK_CHANGED);
    return {};
  });
  return { state, buy: (amount: number) => { state.amount += amount; state.version = "other phone"; } };
}

it("marks an ingredient as used up and brings it back", () => show(async () => {
  const { state } = server();
  await click("Tomatoes is used up");
  expect(state.amount).toBe(0);
  await click("Undo");
  expect(state.amount).toBe(12);
}));

it.each([["en", "Someone changed the stock in the meantime"], ["de", "Der Vorrat wurde inzwischen geändert"]] as const)("does not clear stock that another phone topped up, and says so (%s)", (language, message) => show(async () => {
  const { state, buy } = server();
  buy(5);
  await click(language === "de" ? "Tomatoes ist aufgebraucht" : "Tomatoes is used up");
  expect(state.amount).toBe(17);
  expect(document.body.textContent).toContain(message);
  expect(mocks.invalidate).toHaveBeenCalled();
  expect(button("Try again") ?? button("Erneut versuchen") ?? button("Undo") ?? button("Rückgängig")).toBeUndefined();
}, language));

it("does not undo Used up over a purchase from another phone", () => show(async () => {
  const { state, buy } = server();
  await click("Tomatoes is used up");
  buy(5);
  await click("Undo");
  expect(state.amount).toBe(5);
  expect(document.body.textContent).toContain("Someone changed the stock in the meantime");
}));

it("repeats Used up and its Undo safely after lost answers", () => show(async () => {
  const { state, buy } = server();
  state.lose = 1;
  await click("Tomatoes is used up");
  buy(12);
  await click("Try again");
  expect(state.amount).toBe(12);
  state.version = mocks.run.mock.lastCall![0].data.action.operationId;
  state.amount = 0;
  state.lose = 1;
  await click("Undo");
  expect(state.amount).toBe(12);
  state.amount = 0;
  await click("Try again");
  expect(state.amount).toBe(0);
}));

it("shows the current amount after a refused edit, so leaving the field cannot overwrite it", () => show(async (rerender) => {
  const { state, buy } = server();
  buy(5);
  mocks.invalidate.mockImplementation(async () => rerender(state.amount));
  await edit("7");
  expect(input().value).toBe("17");
  const sent = mocks.run.mock.calls.length;
  await act(async () => { input().focus(); input().blur(); });
  expect(mocks.run.mock.calls.length).toBe(sent);
  expect(state.amount).toBe(17);
}));

it("can undo an amount that the server rounds", () => show(async () => {
  await edit("7.12345");
  await click("Undo");
  expect(mocks.run.mock.lastCall?.[0].data.action.expected).toEqual({ amount: 7.123, unit: "piece" });
}));
