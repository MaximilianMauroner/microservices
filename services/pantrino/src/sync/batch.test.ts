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

it("accepts an exact byte limit, then starts another batch", async () => {
  const items = queue("", 3);
  const first = items[0]!;
  if (first.action.type !== "recipe.save") throw new Error("Expected a recipe");
  const padding = MAX_ACTION_BYTES - encodeActions(items.slice(0, 2)).length;
  items[0] = { ...first, action: { ...first.action, instructions: "a".repeat(padding) } };
  const sizes: number[] = [];
  await pushChanges(items, async batch => { sizes.push(batch.length); return applied(batch); }, () => true);
  expect(sizes).toEqual([2, 1]);
});

it("stops a split retry after the account changes", async () => {
  let active = true;
  const items = queue("", 201);
  const sizes: number[] = [];
  await pushChanges(items, async batch => {
    sizes.push(batch.length);
    if (batch.length > 100) throw new RequestTooLarge();
    active = false;
    return applied(batch);
  }, () => active);
  expect(sizes).toEqual([200, 100]);
});
