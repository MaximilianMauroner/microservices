import { MAX_ACTION_BYTES, MAX_ACTION_COUNT, type AppActionResult } from "@tools-platform/service/kitchen-contract";
import type { OutboxItem } from "./model";

export class RequestTooLarge extends Error {}

export class BlockedChange extends Error {
  constructor(readonly item: OutboxItem) {
    super(`The queued ${item.action.type} change is too large. Later changes are still on this device.`);
  }
}

function encodeItem({ clientActionId, kitchenId, queuedAt, action }: OutboxItem) {
  return JSON.stringify({ clientActionId, kitchenId, queuedAt, action });
}

export function encodeActions(items: readonly OutboxItem[]) {
  return `{"actions":[${items.map(encodeItem).join(",")}]}`;
}

export async function pushChanges(items: readonly OutboxItem[], push: (batch: readonly OutboxItem[]) => Promise<AppActionResult[]>, active: () => boolean) {
  const encoder = new TextEncoder();
  const results: AppActionResult[] = [];
  async function send(batch: readonly OutboxItem[]) {
    if (!active()) return;
    try {
      results.push(...await push(batch));
    } catch (error) {
      if (!(error instanceof RequestTooLarge)) throw error;
      if (batch.length === 1) throw new BlockedChange(batch[0]!);
      const middle = Math.floor(batch.length / 2);
      await send(batch.slice(0, middle));
      await send(batch.slice(middle));
    }
  }
  let batch: OutboxItem[] = [];
  let bytes = encodeActions([]).length;
  for (const item of items) {
    if (!active()) break;
    const size = encoder.encode(encodeItem(item)).length;
    if (batch.length && (batch.length === MAX_ACTION_COUNT || bytes + 1 + size > MAX_ACTION_BYTES)) {
      await send(batch);
      batch = [];
      bytes = encodeActions([]).length;
    }
    if (size + encodeActions([]).length > MAX_ACTION_BYTES) throw new BlockedChange(item);
    bytes += size + (batch.length ? 1 : 0);
    batch.push(item);
  }
  if (batch.length) await send(batch);
  return results;
}
