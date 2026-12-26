import type { ShoppingItem } from "./share-text";
import { createCalendar, EntityTypes, getCalendars, getSourcesSync, ReminderStatus, requestRemindersPermissions } from "expo-calendar";

export type RemindersResult = Readonly<{ kind: "unavailable" } | { kind: "cancelled" } | { kind: "denied" } | { kind: "added"; added: number; updated: number }>;

/** The items that are not already open in the list, without repeats, in their order. */
export function newReminders(items: readonly string[], open: readonly string[]): string[] {
  const seen = new Set(open);
  return items.filter((item) => !seen.has(item) && seen.add(item));
}

type Destination = {
  kitchenId: string;
  storage: Pick<import("../../storage/vault").Vault, "setting" | "saveSetting">;
  choose: (options: { id: string; title: string; source: string; create?: boolean }[]) => Promise<string | null>;
};

// Only one iOS picker can be presented at a time. Include selection and the
// read of incomplete reminders so a second export sees the first one's writes.
let pending = Promise.resolve();
export function addToReminders(listTitle: string, items: readonly ShoppingItem[], destination: Destination): Promise<RemindersResult> {
  const next = pending.then(() => send(listTitle, items, destination));
  pending = next.then(() => undefined, () => undefined);
  return next;
}

async function send(listTitle: string, items: readonly ShoppingItem[], { kitchenId, storage, choose }: Destination): Promise<RemindersResult> {
  if ((await requestRemindersPermissions()).status !== "granted") return { kind: "denied" };
  const key = `reminders:${kitchenId}`;
  const saved = await storage.setting(key);
  const lists = (await getCalendars(EntityTypes.REMINDER)).filter(list => list.allowsModifications);
  let list = lists.find(candidate => candidate.id === saved);
  if (!list) {
    // Expo returns all EventKit sources, including calendar-only subscriptions and birthdays.
    const candidates = lists.length ? lists.map(list => list.source)
      : getSourcesSync().filter(source => ["local", "caldav", "mobileme", "exchange"].includes(source.type));
    const sources = new Map(candidates.map(source => [source.id, source.name]));
    const options = lists.map(({ id, title, source }) => ({ id, title, source: source.name }));
    const create = [...sources].flatMap(([id, source]) => id ? [{ id: `new:${id}`, title: listTitle, source, create: true }] : []);
    if (!options.length && !create.length) return { kind: "unavailable" };
    const selected = await choose([...options, ...create]);
    if (!selected) return { kind: "cancelled" };
    list = lists.find(candidate => candidate.id === selected);
    if (!list) {
      if (!create.some(option => option.id === selected)) throw new Error("Unknown Reminders destination.");
      list = await createCalendar({ title: listTitle, entityType: EntityTypes.REMINDER, sourceId: selected.slice(4), color: "#1F7A4D" });
    }
    await storage.saveSetting(key, list.id);
  }
  const open = await list.listReminders(null, null, ReminderStatus.INCOMPLETE);
  const byId = new Map(open.map(reminder => [reminder.id, reminder]));
  const titles = new Set(newReminders(items.map(item => item.title), open.map(reminder => reminder.title ?? "")));
  let added = 0;
  let updated = 0;
  for (const { id, title } of items) {
    if (!titles.delete(title)) continue;
    // Keep ownership on this device. A title alone never authorizes an edit.
    const receiptKey = JSON.stringify(["reminder", kitchenId, list.id, id]);
    const raw = await storage.setting(receiptKey);
    const previous: { id: string; title: string; modified: string } | null = raw ? JSON.parse(raw) : null;
    const existing = previous && byId.get(previous.id);
    let reminder;
    if (previous && existing && !existing.completed && existing.title === previous.title
        && existing.lastModifiedDate && String(existing.lastModifiedDate) === previous.modified
        && !existing.notes && !existing.url && !existing.location && !existing.alarms?.length
        && !existing.dueDate && !existing.startDate && !existing.recurrenceRule) {
      await existing.update({ title });
      reminder = existing;
      updated++;
    } else {
      reminder = await list.createReminder({ title });
      added++;
    }
    // Checkpoint each write, including the new modification time after an update.
    if (reminder?.id && reminder.lastModifiedDate) {
      await storage.saveSetting(receiptKey, JSON.stringify({ id: reminder.id, title, modified: String(reminder.lastModifiedDate) }));
    }
  }
  return { kind: "added", added, updated };
}
