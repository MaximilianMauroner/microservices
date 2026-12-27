import * as Crypto from "expo-crypto";
import { loggingDay } from "@tools-platform/service/bodyshop-contract";
import { addDays, type PlanEntry } from "@tools-platform/service/kitchen-contract";
import { bodyMeal } from "../../body/model";
import { type OpenKitchen, useBodyshop } from "../../state";
import type { Notice } from "../kit";
import { useText } from "../language";
import { BATCH_TEXT } from "../home/batch-text";

export function useCook(data: OpenKitchen, notify: (notice: Notice) => void) {
  const text = useText(BATCH_TEXT);
  const diary = useBodyshop().snapshot;
  return (entry: PlanEntry, cookedGrams?: number, remaining = entry.servings) => {
    const batchId = Crypto.randomUUID();
    data.change({ type: "plan.cook", id: entry.id, cookedGrams, leftover: { createId: batchId, servings: remaining, useBy: addDays(data.today, 3) } });
    notify({ message: text.cooked(remaining), undo: remaining === entry.servings ? [{ type: "plan.uncook", id: entry.id, batchId }] : undefined,
      action: diary && remaining >= 1 ? { label: text.logOne, run: () => {
        data.change({ type: "batch.log", revision: 1, id: batchId, amount: 1, unit: "portion", day: loggingDay(new Date(), diary.dayStartHour), time: null, meal: bodyMeal(entry.meal) });
      } } : undefined });
  };
}
