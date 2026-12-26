import { beforeEach, describe, expect, it, vi } from "vitest";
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
  await addToReminders("Shopping list", ["Milk"], destination);
  expect(shared.createReminder).not.toHaveBeenCalled();
  calendars.mockResolvedValue([personal, shared]);
  await addToReminders("Shopping list", ["Rice"], destination);
  expect(personal.createReminder).toHaveBeenCalledTimes(2);
  expect(choose).toHaveBeenCalledOnce();
  choose.mockResolvedValue(null);
  await addToReminders("Shopping list", ["Tea"], { ...destination, kitchenId: "other" });
  calendars.mockResolvedValue([shared]);
  await addToReminders("Shopping list", ["Coffee"], destination);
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
  const first = addToReminders("Shopping list", ["Milk"], destination);
  await vi.waitFor(() => expect(personal.createReminder).toHaveBeenCalledOnce());
  const second = addToReminders("Shopping list", ["Milk"], destination);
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
  await expect(addToReminders("Shopping list", ["Milk", "Tea"], destination)).rejects.toThrow("interrupted");
  expect(await addToReminders("Shopping list", ["Milk", "Tea"], destination)).toEqual({ kind: "added", added: 1 });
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
  await addToReminders("Shopping list", ["Tea"], destination);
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
  expect(await addToReminders("Shopping list", ["Tea"], destination)).toEqual({ kind: "unavailable" });
  expect(choose).not.toHaveBeenCalled();
});
