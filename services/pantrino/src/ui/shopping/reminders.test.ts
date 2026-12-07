import { describe, expect, it, vi } from "vitest";
import { newReminders } from "./reminders";

vi.mock("expo-calendar", () => ({}));

describe("new reminders", () => {
  it("skips items still open in the list and repeats, so sending twice adds nothing", () => {
    expect(newReminders(["Coffee", "500 g Onions", "Coffee", "Bread"], ["Coffee"])).toEqual(["500 g Onions", "Bread"]);
    expect(newReminders(["Coffee"], ["Coffee"])).toEqual([]);
  });
});
