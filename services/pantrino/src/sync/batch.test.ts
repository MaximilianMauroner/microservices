import { expect, it } from "vitest";
import { MAX_ACTION_BYTES } from "@tools-platform/service/kitchen-contract";
import { encodeActions, pushChanges, RequestTooLarge } from "./batch";
import type { OutboxItem } from "./model";

function queue(instructions: string, count: number): OutboxItem[] {
  return Array.from({ length: count }, (_, seq) => ({ seq, clientActionId: crypto.randomUUID(), kitchenId: crypto.randomUUID(), queuedAt: new Date().toISOString(),
    action: { type: "recipe.save", name: `Soup ${seq}`, servings: 2, minutes: null, instructions, lines: [] } }));
}
const applied = (items: readonly OutboxItem[]) => items.map(({ clientActionId }) => ({ clientActionId, status: "applied" as const }));

it.each(["a", "雪", '"', "\n"])("packs serialized %s within the server limit", async char => {
  const items = queue(char.repeat(20_000), 53);
  items.push({ ...items[0]!, clientActionId: crypto.randomUUID(), action: { type: "extra.add", name: "Milk" } });
  const results = await pushChanges(items, async batch => {
    expect(new TextEncoder().encode(encodeActions(batch)).length).toBeLessThanOrEqual(MAX_ACTION_BYTES);
    return applied(batch);
  }, () => true);
  expect(results).toEqual(applied(items));
});

it("splits a rejected envelope in order without replacing IDs", async () => {
  const items = queue("", 7);
  const results = await pushChanges(items, async batch => {
    if (batch.length > 2) throw new RequestTooLarge();
    return applied(batch);
  }, () => true);
  expect(results).toEqual(applied(items));
});
