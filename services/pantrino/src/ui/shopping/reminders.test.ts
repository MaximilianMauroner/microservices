import { beforeEach, describe, expect, it, vi } from "vitest";
import { shoppingItems } from "./share-text";
import { addToReminders, newReminders } from "./reminders";

const calendars = vi.hoisted(() => vi.fn());
const sources = vi.hoisted(() => vi.fn());
const createCalendar = vi.hoisted(() => vi.fn());
vi.mock("expo-calendar", () => ({
  getSourcesSync: sources, createCalendar,
  getCalendars: calendars, EntityTypes: { REMINDER: "reminder" }, ReminderStatus: { INCOMPLETE: "open" },
  requestRemindersPermissions: async () => ({ status: "granted" }),
}));

describe("new reminders", () => {
  it("skips items still open in the list and repeats, so sending twice adds nothing", () => {
    expect(newReminders(["Coffee", "500 g Onions", "Bread", "Bread"], ["Coffee"])).toEqual(["500 g Onions", "Bread"]);
    expect(newReminders(["Coffee"], ["Coffee"])).toEqual([]);
  });
});

function list(id: string) {
  const reminders: { title: string }[] = [];
  return {
    id, title: "Shopping list", allowsModifications: true, source: { id, name: id },
    listReminders: async () => [...reminders],
    createReminder: vi.fn(async (item: { title: string }) => { reminders.push(item); }),
  };
}

const extras = (...titles: string[]) => titles.map(title => ({ id: `extra:${title}`, title }));
const saved = new Map<string, string>();
const choose = vi.fn<() => Promise<string | null>>();
const destination = {
  kitchenId: "home", choose,
  storage: {
    setting: async (key: string) => saved.get(key) ?? null,
    saveSetting: async (key: string, value: string) => { saved.set(key, value); },
  },
};
beforeEach(() => { saved.clear(); choose.mockReset().mockResolvedValue("personal"); });

it("remembers a chosen list by kitchen and prompts again if it disappears", async () => {
  const shared = list("shared");
  const personal = list("personal");
  calendars.mockResolvedValue([shared, personal]);
  await addToReminders("Shopping list", extras("Milk"), destination);
  expect(shared.createReminder).not.toHaveBeenCalled();
  calendars.mockResolvedValue([personal, shared]);
  await addToReminders("Shopping list", extras("Rice"), destination);
  expect(personal.createReminder).toHaveBeenCalledTimes(2);
  expect(choose).toHaveBeenCalledOnce();
  choose.mockResolvedValue(null);
  await addToReminders("Shopping list", extras("Tea"), { ...destination, kitchenId: "other" });
  calendars.mockResolvedValue([shared]);
  await addToReminders("Shopping list", extras("Coffee"), destination);
  expect(choose).toHaveBeenCalledTimes(3);
  expect(shared.createReminder).not.toHaveBeenCalled();
});

it("rereads open titles after an overlapping export completes", async () => {
  const personal = list("personal");
  calendars.mockResolvedValue([personal]);
  const write = personal.createReminder.getMockImplementation()!;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  personal.createReminder.mockImplementation(async item => { await wait; await write(item); });
  const first = addToReminders("Shopping list", extras("Milk"), destination);
  await vi.waitFor(() => expect(personal.createReminder).toHaveBeenCalledOnce());
  const second = addToReminders("Shopping list", extras("Milk"), destination);
  await new Promise(resolve => setTimeout(resolve, 0));
  release();
  await Promise.all([first, second]);
  expect(personal.createReminder).toHaveBeenCalledOnce();
});

it("releases the queue after an interrupted export and skips completed writes", async () => {
  const personal = list("personal");
  calendars.mockResolvedValue([personal]);
  const write = personal.createReminder.getMockImplementation()!;
  personal.createReminder.mockImplementationOnce(write).mockRejectedValueOnce(new Error("interrupted"));
  await expect(addToReminders("Shopping list", extras("Milk", "Tea"), destination)).rejects.toThrow("interrupted");
  expect(await addToReminders("Shopping list", extras("Milk", "Tea"), destination)).toEqual({ kind: "added", added: 1, updated: 0 });
  expect(await personal.listReminders()).toEqual([{ title: "Milk" }, { title: "Tea" }]);
});

const calendarOnly = [
  { id: "one", type: "birthdays", name: "Birthdays" },
  { id: "two", type: "subscribed", name: "Holidays" },
];

it("offers only eligible sources when no Reminders list is writable", async () => {
  calendars.mockResolvedValue([{ ...list("shared"), allowsModifications: false }]);
  sources.mockReturnValue([...calendarOnly, { id: "three", type: "local", name: "On device" },
    { id: "four", type: "caldav", name: "Cloud" }]);
  choose.mockResolvedValue("new:four");
  createCalendar.mockResolvedValue(list("shopping"));
  await addToReminders("Shopping list", extras("Tea"), destination);
  expect(choose).toHaveBeenCalledWith([
    { id: "new:three", source: "On device", title: "Shopping list", create: true },
    { id: "new:four", source: "Cloud", title: "Shopping list", create: true },
  ]);
  expect(createCalendar).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "four" }));
});

it("reports that no destination is available without opening an empty picker", async () => {
  calendars.mockResolvedValue([]);
  sources.mockReturnValue(calendarOnly);
  choose.mockResolvedValue(null);
  expect(await addToReminders("Shopping list", extras("Tea"), destination)).toEqual({ kind: "unavailable" });
  expect(choose).not.toHaveBeenCalled();
});

function onions(toBuy: number) {
  return shoppingItems({
    groups: [], language: "en",
    list: { once: [], weekly: [], toBuy: [{ ingredientId: "onions", ingredient: "Onions", unit: "g", section: "",
      needed: toBuy, inStock: 0, toBuy, recipes: [] }] },
  });
}

function trackedList() {
  let nextId = 0;
  const rows: ReturnType<typeof reminder>[] = [];
  function reminder(title: string) {
    return {
      id: String(++nextId), title, completed: false, lastModifiedDate: "2026-12-10T12:00:00Z",
      update: vi.fn(async function (this: { title: string; lastModifiedDate: string }, change: { title: string }) {
        this.title = change.title;
        this.lastModifiedDate = "2026-12-10T12:10:00Z";
      }),
    };
  }
  calendars.mockResolvedValue([{ ...list("personal"),
    listReminders: async () => rows.filter(row => !row.completed),
    createReminder: async ({ title }: { title: string }) => {
      const row = reminder(title);
      rows.push(row);
      return row;
    },
  }]);
  return { rows, reminder };
}

it("updates the same open shopping reminder when the quantity changes", async () => {
  const { rows } = trackedList();
  await addToReminders("Shopping list", onions(500), destination);
  await addToReminders("Shopping list", onions(500), destination);
  expect(await addToReminders("Shopping list", onions(750), destination)).toEqual({ kind: "added", added: 0, updated: 1 });
  await addToReminders("Shopping list", onions(750), destination);
  await addToReminders("Shopping list", onions(900), destination);
  expect(rows.map(row => row.title)).toEqual(["900 g Onions"]);
  expect(rows[0]!.update).toHaveBeenCalledTimes(2);
});

it.each(["manual", "completed", "renamed", "edited", "other kitchen"])("preserves a %s reminder on quantity change", async kind => {
  const { rows, reminder } = trackedList();
  if (kind === "manual") rows.push(reminder("500 g Onions"));
  await addToReminders("Shopping list", onions(500), destination);
  const original = rows[0]!;
  if (kind === "completed") original.completed = true;
  if (kind === "renamed") original.title = "My onions";
  if (kind === "edited") original.lastModifiedDate = "2026-12-10T12:15:00Z";
  const title = original.title;
  await addToReminders("Shopping list", onions(750), kind === "other kitchen" ? { ...destination, kitchenId: "other" } : destination);
  expect(original.update).not.toHaveBeenCalled();
  expect(original.title).toBe(title);
  expect(rows.map(row => row.title)).toEqual([title, "750 g Onions"]);
});
