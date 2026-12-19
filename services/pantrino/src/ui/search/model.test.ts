import type { BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import type { KitchenSnapshot } from "@tools-platform/service/kitchen-contract";
import { describe, expect, it } from "vitest";
import { search, searchIndex, usualFoods } from "./model";

const kitchen = {
  kitchen: { id: "home", name: "Home", groups: [], members: [], mcpEnabled: false, hidden: false },
  ingredients: [{ id: "oats", name: "Oats", unit: "g", section: "Grains", otherGroups: [], nutrition: { kcal: 370, protein: 13, carbs: 59, fat: 7 }, notes: "", recipeCount: 1 }],
  recipes: [{ id: "porridge", name: "Porridge with oats", servings: 1, minutes: 5, instructions: "", updatedAt: "", lines: [{ ingredientId: "oats", ingredient: "Oats", unit: "g", amount: 60, note: "" }] }],
  plan: [], stock: [], leftovers: [], extras: [],
} as unknown as KitchenSnapshot;
const body = {
  foods: [{ id: "drink", name: "Oat drink", brand: "Oatly", amount: 100, unit: "ml", nutrients: { kcal: 46, protein: 1, carbs: 6.7, fat: 1.5, fiber: 0.8 } }],
  templates: [{ name: "Oat breakfast", meal: "Breakfast", parts: [] }],
} as unknown as BodyshopAppSnapshot;

describe("search across Kitchen and Bodyshop", () => {
  it("finds matches in both products in one list, whichever product is open", () => {
    const hits = search(searchIndex(kitchen, body), "oat");
    expect(hits.map((hit) => `${hit.product} ${hit.kind} ${hit.label}`)).toEqual([
      "bodyshop meal Oat breakfast", "bodyshop food Oat drink", "kitchen ingredient Oats", "kitchen recipe Porridge with oats",
    ]);
  });

  it("puts the exact name first, matches the brand, and needs every word", () => {
    expect(search(searchIndex(kitchen, body), "oats")[0]!.label).toBe("Oats");
    expect(search(searchIndex(kitchen, body), "oatly").map((hit) => hit.label)).toEqual(["Oat drink"]);
    expect(search(searchIndex(kitchen, body), "oat porridge").map((hit) => hit.label)).toEqual(["Porridge with oats"]);
    expect(search(searchIndex(kitchen, body), "  ")).toEqual([]);
  });

  it("offers only foods the person has logged for the selected meal, including old entries without a food ID", () => {
    const personal = { ...body, mealFrequency: { Breakfast: [{ key: "name:oat drink", score: 3 }, { key: "ingredient:oats", score: 4 }], Lunch: [{ key: "recipe:porridge", score: 8 }] } };
    expect(usualFoods(searchIndex(kitchen, personal), personal, "Breakfast").map((hit) => hit.label)).toEqual(["Oats", "Oat drink"]);
    expect(usualFoods(searchIndex(kitchen, personal), personal, "Snack")).toEqual([]);
  });

  it("offers a linked food once using the current Kitchen facts and keeps its saved fallback", () => {
    const old = { ...body.foods[0]!, id: "saved-oats", name: "Oats", kitchenFoodKey: "ingredient:oats", nutrients: { ...body.foods[0]!.nutrients, kcal: 300 } };
    const personal = { ...body, foods: [old, ...body.foods], mealFrequency: { Breakfast: [{ key: "ingredient:oats", score: 4 }] } };
    const index = searchIndex(kitchen, personal);
    expect(search(index, "oats").filter((hit) => hit.loggable?.foodKey === old.kitchenFoodKey).map((hit) => hit.loggable?.nutrients.kcal)).toEqual([370]);
    expect(usualFoods(index, personal, "Breakfast").map((hit) => hit.loggable?.nutrients.kcal)).toEqual([370]);
    expect(search(searchIndex(null, personal), "oats")[0]?.loggable?.nutrients.kcal).toBe(300);
  });

  it("still searches the other product when one is not on the phone", () => {
    expect(search(searchIndex(null, body), "oat").map((hit) => hit.label)).toEqual(["Oat breakfast", "Oat drink"]);
    expect(search(searchIndex(kitchen, null), "oat")).toHaveLength(2);
  });

  it("lets Bodyshop log a Kitchen recipe, but a recurring meal goes through its own log", () => {
    const hits = searchIndex(kitchen, body);
    expect(hits.find((hit) => hit.kind === "recipe")?.loggable?.nutrients.kcal).toBe(222);
    expect(hits.find((hit) => hit.kind === "meal")?.loggable).toBeUndefined();
  });
});

it("keeps matches after the first forty", () => {
  const [hit] = searchIndex(kitchen, null);
  const all = Array.from({ length: 45 }, (_, i) => ({ ...hit!, label: "Rice " + i }));
  expect(search(all, "Rice")).toHaveLength(45);
});
