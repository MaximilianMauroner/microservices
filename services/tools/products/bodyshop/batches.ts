import { parseDay, type BatchFacts, type Leftover } from "../kitchen/domain.js";
import type { NativeKitchenAction } from "../kitchen/actions.js";
import type { FoodEntry, Reference } from "./domain.js";
import type { BodyshopScope } from "./repository.js";

type Batch = Leftover & { batch: BatchFacts };
type Log = Extract<NativeKitchenAction, { type: "batch.log" }>;

function reference(batch: Batch, unit: string): Reference {
  const facts = batch.batch;
  return { food: batch.name, unit, amount: unit === "g" ? facts.cookedGrams! / facts.totalServings : 1,
    nutrients: facts.perServing, range: null, fiberRange: null, notes: "" };
}

export async function saveBatchEntry(owner: BodyshopScope, kitchenId: string, batch: Batch, log: Log, now: Date) {
  const at = now.toISOString();
  const entry: FoodEntry = {
    id: crypto.randomUUID(), day: parseDay(log.day), time: log.time, meal: log.meal, food: batch.name,
    amount: log.amount, unit: log.unit, reference: reference(batch, log.unit), range: log.range ?? null, fiberRange: log.range ?? null,
    source: "Kitchen batch", notes: log.notes ?? "", createdAt: at, updatedAt: at,
    batch: { kitchenId, id: batch.id, revision: batch.batch.revision },
  };
  await owner.save([{ kind: "entry", record: entry }]);
}

export async function refreshBatchEntries(owner: BodyshopScope, kitchenId: string, batch: Batch, now: Date) {
  await owner.exclusive(async (locked) => {
    const entries = (await locked.native("entry")).filter((entry) => entry.batch?.kitchenId === kitchenId && entry.batch.id === batch.id);
    await locked.save(entries.filter(entry => entry.unit !== "g" || batch.batch.cookedGrams).map((entry) => {
      // Removing the scale weight cannot invalidate the serving conversion used at log time.
      const updated = reference(batch, entry.unit);
      return { kind: "entry", record: { ...entry, reference: updated, updatedAt: now.toISOString(),
        batch: { kitchenId, id: batch.id, revision: batch.batch.revision } } };
    }));
  });
}
