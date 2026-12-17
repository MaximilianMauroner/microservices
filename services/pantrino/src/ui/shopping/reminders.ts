import { createCalendar, EntityTypes, getCalendars, getSourcesSync, ReminderStatus, requestRemindersPermissions } from "expo-calendar";

export type RemindersResult = Readonly<{ kind: "denied" } | { kind: "added"; added: number }>;

/** The items that are not already open in the list, without repeats, in their order. */
export function newReminders(items: readonly string[], open: readonly string[]): string[] {
  const seen = new Set(open);
  return items.filter((item) => !seen.has(item) && seen.add(item));
}

/**
 * Adds each item as its own reminder to the Apple Reminders list called `listTitle`, and makes that list on first use.
 * Items that are still open in the list are skipped, so sending the same shopping list twice adds nothing. iOS only.
 */
export async function addToReminders(listTitle: string, items: readonly string[]): Promise<RemindersResult> {
  if ((await requestRemindersPermissions()).status !== "granted") return { kind: "denied" };
  const lists = await getCalendars(EntityTypes.REMINDER);
  const list = lists.find((candidate) => candidate.title === listTitle && candidate.allowsModifications)
    ?? await createCalendar({
      title: listTitle,
      entityType: EntityTypes.REMINDER,
      sourceId: (lists.find((candidate) => candidate.allowsModifications) ?? lists[0])?.source.id ?? getSourcesSync()[0]?.id,
      color: "#1F7A4D",
    });
  const open = await list.listReminders(null, null, ReminderStatus.INCOMPLETE);
  const added = newReminders(items, open.map((reminder) => reminder.title ?? ""));
  for (const title of added) await list.createReminder({ title });
  return { kind: "added", added: added.length };
}
