import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PlatformPrincipal } from "#security";
import type { KitchenStore } from "../kitchen/repository.js";
import { BodyshopError, NUTRIENTS, parseDay, sameName, templateOn } from "./domain.js";
import { templateRecipe, type FoodLibraryAction } from "./food-library.js";
import type { BodyshopStore } from "./repository.js";
import { logFood } from "./service.js";

export async function applyFoodLibraryAction(bodyshop: BodyshopStore, kitchens: KitchenStore, who: PlatformPrincipal, action: FoodLibraryAction) {
  const day = parseDay(action.day);
  const outcome = await kitchens.applyOnce(who, action.requestId, action.kitchenId, async (kitchen, tx) =>
    bodyshop.owner(who.subject, tx).exclusive(async (body) => {
      if (action.type === "scan.log") {
        const ingredient = await kitchen.scanIngredient(action.scan, action.requestId, action.stock);
        const nutrients = Object.fromEntries(NUTRIENTS.map((key) => {
          const value = ingredient.nutrition[key];
          return [key, value == null ? null : Math.round(value * action.amount / 100 * 10) / 10];
        }));
        const { entries } = await logFood(body, { day, time: action.time, repeat: true, items: [{
          meal: action.meal, amount: action.amount, unit: ingredient.unit, food: ingredient.name, foodKey: `ingredient:${ingredient.id}`,
          nutrients, range: action.range, fiberRange: action.range, notes: action.notes, source: "Label",
        }] });
        return { id: entries[0]!.id };
      }
      const components = (await body.list("template")).filter((part) => sameName(part.template, action.template));
      if (action.removeVersions) {
        const versions = [...new Set(components.map(part => part.effectiveFrom))].sort();
        if (!isDeepStrictEqual(versions, action.removeVersions)) throw new BodyshopError("Template versions changed. Review them again.", "conflict");
      }
      const parts = templateOn(components, action.template, day).map((part) => ({ part: part.food, amount: part.amount, unit: part.unit }));
      const preview = templateRecipe(parts, await body.list("food"), await kitchen.ingredients());
      if (!isDeepStrictEqual(preview, action.lines)) throw new BodyshopError("The ingredients changed. Open the template again to review it.", "conflict");
      const lines = [];
      for (const item of preview) {
        const ingredientId = item.ingredientId ?? (await kitchen.saveIngredient(undefined, { ...item, section: "", notes: "" })).id;
        lines.push({ ingredientId, amount: item.amount, note: "" });
      }
      const recipe = await kitchen.saveRecipe(undefined, { name: action.name, servings: 1, minutes: null, instructions: "", lines });
      if (action.removeVersions) await body.save(components.map((part) => ({ kind: "template", remove: part.id })));
      return { id: recipe.id };
    }), createHash("sha256").update(JSON.stringify(action)).digest("hex"));
  if (outcome.status === "rejected") throw new BodyshopError(outcome.message, "conflict");
  return { id: outcome.id };
}
