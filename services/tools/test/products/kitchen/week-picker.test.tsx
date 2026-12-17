// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Kitchen } from "../../../products/kitchen/domain.js";
import type { RecipeSummary } from "../../../products/kitchen/server-functions.js";

const runKitchenAction = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("../../../products/kitchen/server-functions.js", () => ({ runKitchenAction }));
vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: async () => undefined, preloadRoute: async () => undefined }),
  Link: ({ children }: { children: unknown }) => children
}));

const { KitchenWeekPage } = await import("../../../products/kitchen/ui/week.js");
const { Toaster } = await import("../../../platform/ui/components/ui/toast.js");
const kitchen: Kitchen = { id: "kitchen", name: "Home", groups: [], members: [], mcpEnabled: false, hidden: false };
const recipe = (id: string, name: string, servings: number): RecipeSummary => ({ id, name, servings, minutes: null, kcal: null, protein: null, ingredientCount: 0, ingredientIds: [], sections: [] });
const recipes = [recipe("a", "Curry", 4), recipe("b", "Pasta", 2), recipe("c", "Soup", 3)];

const options = () => [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
const option = (name: string) => options().find((one) => one.textContent?.includes(name))!;
const press = (key: string) => act(async () => {
  (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});

it("moves through the recipe picker with the arrow keys, Home, and End, and keeps one option in the tab order", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Toaster timeout={0}><KitchenWeekPage
      kitchen={kitchen} kitchens={[kitchen]} isAdmin today="2026-11-02" ingredients={[]} recipes={recipes} leftovers={[]} toBuy={0} buySections={[]}
      week={{ start: "2026-11-02", entries: [] }}
    /></Toaster>));
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label^="Plan a meal on"]')!.click());

    const listbox = document.querySelector('[role="listbox"]')!;
    expect(listbox.querySelectorAll(":scope > li[role=presentation] > [role=option]")).toHaveLength(3);
    expect(options().map((one) => one.tabIndex)).toEqual([0, -1, -1]);

    await act(async () => option("Curry").focus());
    await press("ArrowDown");
    expect(document.activeElement).toBe(option("Pasta"));
    expect(options().map((one) => one.tabIndex)).toEqual([-1, 0, -1]);
    await press("End");
    expect(document.activeElement).toBe(option("Soup"));
    await press("ArrowDown");
    expect(document.activeElement).toBe(option("Soup"));
    await press("Home");
    expect(document.activeElement).toBe(option("Curry"));
    await press("ArrowUp");
    expect(document.activeElement).toBe(option("Curry"));
    await press("ArrowDown");
    expect(option("Pasta").getAttribute("aria-selected")).toBe("false");

    // Enter and Space activate the focused native button, which chooses the recipe.
    await act(async () => option("Pasta").click());
    expect(option("Pasta").getAttribute("aria-selected")).toBe("true");
    expect(options().filter((one) => one.getAttribute("aria-selected") === "true")).toHaveLength(1);

    // After focus leaves the list, the chosen recipe is the tab stop.
    await press("End");
    await act(async () => (document.activeElement as HTMLElement).blur());
    expect(options().find((one) => one.tabIndex === 0)).toBe(option("Pasta"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
