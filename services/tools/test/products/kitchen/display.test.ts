import { expect, it } from "vitest";
import { mainGroup, useByLabel, weekLabel } from "../../../products/kitchen/contract.js";

it("uses the kitchen's order when two groups have the same number of ingredients", () => {
  expect(mainGroup(["Fruit", "Dairy"], ["Dairy", "Fruit"])).toBe("Fruit");
});

it("keeps Sunday and Monday in separate weeks across New Year", () => {
  expect(weekLabel("2023-12-25", "2023-12-31", "en")).toBe("This week");
  expect(weekLabel("2024-01-01", "2023-12-31", "de")).toBe("Nächste Woche");
  expect(useByLabel("2024-01-01", "2023-12-31", "de")).toEqual({ text: "Bis morgen verbrauchen", urgent: true });
  expect(useByLabel("2024-01-02", "2023-12-31", "en").urgent).toBe(false);
});
