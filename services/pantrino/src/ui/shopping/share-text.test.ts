import type { ShoppingLine } from "@tools-platform/service/kitchen-contract";
import { describe, expect, it } from "vitest";
import { shoppingItems, shoppingText } from "./share-text";

const line = (ingredient: string, section: string, toBuy: number, unit: ShoppingLine["unit"] = "g"): ShoppingLine =>
  ({ ingredientId: ingredient, ingredient, unit, section, needed: toBuy, inStock: 0, toBuy, recipes: [] });

const list = {
  toBuy: [line("Rice", "Pantry", 1500), line("Onions", "Vegetables", 500)],
  once: [{ id: "1", name: "Toilet paper", everyWeek: false, bought: false }],
  weekly: [{ id: "2", name: "Coffee", everyWeek: true, bought: false }, { id: "3", name: "Milk", everyWeek: true, bought: true }],
};

describe("share text", () => {
  it("lists what to buy in the kitchen's group order and leaves out bought weekly items", () => {
    expect(shoppingText({
      title: "Shopping list · This week",
      list,
      groups: ["Vegetables", "Pantry"],
      language: "en",
      labels: { everyWeek: "Every week", alsoBuy: "Also buy", group: (group) => group },
    })).toBe([
      "Shopping list · This week",
      "Every week\n- Coffee",
      "Also buy\n- Toilet paper",
      "Vegetables\n- 500 g Onions",
      "Pantry\n- 1.5 kg Rice",
    ].join("\n\n"));
  });

  it("gives one entry per item, in the same order, for apps that keep each item as its own checkbox", () => {
    expect(shoppingItems({ list, groups: ["Vegetables", "Pantry"], language: "en" })).toEqual([
      { id: "extra:2", title: "Coffee" }, { id: "extra:1", title: "Toilet paper" },
      { id: "ingredient:Onions", title: "500 g Onions" }, { id: "ingredient:Rice", title: "1.5 kg Rice" },
    ]);
  });
});
