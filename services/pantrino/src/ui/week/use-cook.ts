import { addDays, type PlanEntry } from "@tools-platform/service/kitchen-contract";
import { bodyMeal } from "../../body/model";
import { type OpenKitchen, useBodyshop } from "../../state";
import type { Notice } from "../kit";
import { useText } from "../language";
import { BATCH_TEXT } from "../home/batch-text";

export function useCook(data: OpenKitchen, notify: (notice: Notice) => void) {
  const text = useText(BATCH_TEXT);
  const diary = useBodyshop().snapshot;
  return (entry: PlanEntry, cookedGrams?: number) => {
    data.change({ type: "plan.cook", id: entry.id, cookedGrams, leftover: { createId: entry.id, useBy: addDays(data.today, 3) } });
    notify({ message: text.cooked(entry.servings), undo: [{ type: "plan.uncook", id: entry.id, batchId: entry.id }],
      action: diary ? { label: text.logOne, run: () => {
        data.change({ type: "batch.log", revision: 1, id: entry.id, amount: 1, unit: "portion", day: diary.today, time: null, meal: bodyMeal(entry.meal) });
      } } : undefined });
  };
}
