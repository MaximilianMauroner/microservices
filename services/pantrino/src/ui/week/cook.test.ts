import { parseBatchWeight } from "./model";
import type { KitchenSnapshot } from "@tools-platform/service/kitchen-contract";
import { afterEach, expect, it, vi } from "vitest";
import type { OutboxItem, QueuedAction } from "../../sync/model";
import { project } from "../../sync/project";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const line = { ingredientId: id(2), ingredient: "Rice", unit: "g" as const, amount: 150, note: "dry" };
const snapshot: KitchenSnapshot = {
  kitchen: { id: id(1), name: "Home", groups: [], hidden: false, mcpEnabled: false, members: [] },
  ingredients: [{ id: id(2), name: "Rice", unit: "g", section: "Grains", otherGroups: [], notes: "", recipeCount: 1, nutrition: { kcal: 350, protein: null, carbs: null, fat: null } }],
  recipes: [{ id: id(3), name: "Bowl", servings: 2, minutes: null, instructions: "", updatedAt: "", lines: [line] }],
  plan: [{ id: id(4), day: "2026-11-11", meal: "dinner", recipeId: id(3), recipe: "Bowl", servings: 1, custom: true, cooked: false, lines: [{ ...line, amount: 60 }] }],
  stock: [{ ingredientId: id(2), ingredient: "Rice", unit: "g", section: "Grains", amount: 40 }], leftovers: [], extras: [],
};
const queue = (actions: readonly QueuedAction[]): OutboxItem[] => actions.map((action, i) => ({ action, seq: i + 1, kitchenId: id(1), clientActionId: id(100 + i), queuedAt: "2026-11-11T12:00:00Z" }));

it("undoes one-tap cooking with the same meal, custom ingredients, and stock even when stock was short", () => {
  const entry = snapshot.plan[0]!;
  const result = project({ today: entry.day, planFrom: "2026-10-12", kitchens: [snapshot] }, queue([{ type: "plan.cook", id: entry.id }, { type: "plan.uncook", id: entry.id, batchId: entry.id }]));
  expect(result.kitchens[0]!.plan).toEqual(snapshot.plan.map((one) => ({ ...one, cookedAt: null })));
  expect(result.kitchens[0]!.stock).toEqual(snapshot.stock);
  expect(result.kitchens[0]!.leftovers).toEqual([]);
});

it("restores a regular meal's servings without turning it into a custom meal", () => {
  const entry = { ...snapshot.plan[0]!, custom: false, servings: 2, lines: [line] };
  const original = { ...snapshot, plan: [entry], stock: [{ ...snapshot.stock[0]!, amount: 500 }] };
  const result = project({ today: entry.day, planFrom: "2026-10-12", kitchens: [original] }, queue([{ type: "plan.cook", id: entry.id }, { type: "plan.uncook", id: entry.id, batchId: entry.id }]));
  expect(result.kitchens[0]!.plan).toEqual(original.plan.map((one) => ({ ...one, cookedAt: null })));
  expect(result.kitchens[0]!.stock).toEqual(original.stock);
});

it("removes the leftover that cooking created", () => {
  const entry = snapshot.plan[0]!;
  const leftover = { servings: 1, useBy: "2026-11-14", createId: id(5) };
  const result = project({ today: entry.day, planFrom: "2026-10-12", kitchens: [snapshot] }, queue([{ type: "plan.cook", id: entry.id, leftover }, { type: "plan.uncook", id: entry.id, batchId: leftover.createId }]));
  expect(result.kitchens[0]!.leftovers).toEqual([]);
  expect(result.kitchens[0]!.plan).toEqual(snapshot.plan.map((one) => ({ ...one, cookedAt: null })));
});

vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("../../state", () => ({ useBodyshop: () => ({ snapshot: { today: "2026-03-27", dayStartHour: 5 } }) }));
vi.mock("../language", () => ({ useText: (text: { en: unknown }) => text.en }));

async function cookOnPhone() {
  const { useCook } = await import("./use-cook");
  const actions: QueuedAction[] = [];
  const notify = vi.fn<Parameters<typeof useCook>[1]>();
  const entry = snapshot.plan[0]!;
  useCook({ kitchen: snapshot, kitchens: [snapshot], today: entry.day, planFrom: entry.day, change: action => actions.push(action) }, notify)(entry);
  return { actions, notice: notify.mock.calls[0]![0] };
}

it("cannot undo the other phone's batch after losing a cook race", async () => {
  const a = await cookOnPhone();
  const b = await cookOnPhone();
  const saved = project({ today: "2026-11-11", planFrom: "2026-10-12", kitchens: [snapshot] }, queue(b.actions));
  expect(saved.kitchens[0]!.plan[0]!.cooked).toBe(true);
  const replayed = project(saved, queue([...a.actions, ...a.notice.undo!]));
  expect(replayed.kitchens[0]!.leftovers).toEqual(saved.kitchens[0]!.leftovers);
  expect(replayed.kitchens[0]!.leftovers[0]!.batch?.planId).toBe(snapshot.plan[0]!.id);
  expect(replayed.kitchens[0]!.stock).toEqual(saved.kitchens[0]!.stock);
  expect(replayed.kitchens[0]!.plan[0]!.cooked).toBe(true);
  expect(project(saved, queue(b.notice.undo!)).kitchens[0]!.plan[0]!.cooked).toBe(false);
  b.notice.action!.run();
  expect(b.actions.at(-1)).toMatchObject({ type: "batch.log", id: saved.kitchens[0]!.leftovers[0]!.id });
});

afterEach(() => { vi.useRealTimers(); });

it.each([
  ["2026-03-29T02:59Z", "2026-03-28"], ["2026-03-29T03:00Z", "2026-03-29"],
  ["2026-10-25T03:59Z", "2026-10-24"], ["2026-10-25T04:00Z", "2026-10-25"],
])("logs the portion on the Vienna diary day at tap time %s", async (tap, day) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-27T12:00Z"));
  const { actions, notice } = await cookOnPhone();
  vi.setSystemTime(new Date(tap));
  notice.action!.run();
  expect(queue(actions).at(-1)?.action).toMatchObject({ type: "batch.log", day });
});

it("explains invalid cooked weights and accepts blank or positive grams", () => {
  for (const weight of ["0", "-5", "abc", "Infinity"]) {
    expect(parseBatchWeight(weight)).toEqual({ error: "invalidWeight" });
  }
  expect(parseBatchWeight("  ")).toEqual({ grams: undefined });
  expect(parseBatchWeight("450")).toEqual({ grams: 450 });
  expect(parseBatchWeight("1,5")).toEqual({ grams: 1.5 });
});
