import { describe, expect, it, vi } from "vitest";
import type { PlatformPrincipal } from "#security";
import { handleBodyshopActions, handleBodyshopToday, mealFrequency } from "../../../products/bodyshop/app.js";
import { handleBodyshopHealth } from "../../../products/bodyshop/health.js";
import { applyAction } from "../../../products/bodyshop/service.js";
import type { BodyshopStore } from "../../../products/bodyshop/repository.js";
import type { BodyshopAppSnapshot } from "../../../products/bodyshop/snapshot.js";

const member: PlatformPrincipal = { role: "member", subject: "member-subject", email: "member@example.test", products: ["bodyshop"] };
const untouched = new Proxy({}, { get: () => { throw new Error("The store must stay closed."); } }) as BodyshopStore;

describe("Bodyshop app API access", () => {
  it("opens only with the app's token and only for a person with Bodyshop", async () => {
    const today = new Request("https://tools.example.test/api/bodyshop/app/today");
    expect((await handleBodyshopToday(today, async () => undefined, untouched)).status).toBe(401);
    expect((await handleBodyshopToday(today, async () => ({ ...member, products: ["kitchen"] }), untouched)).status).toBe(403);
    const health = new Request("https://tools.example.test/api/bodyshop/app/health");
    expect((await handleBodyshopHealth(health, async () => undefined, untouched)).status).toBe(401);
    expect((await handleBodyshopHealth(health, async () => ({ ...member, products: ["kitchen"] }), untouched)).status).toBe(403);
  });

  it("returns the latest 181 days for Insights while the log displays a different day", async () => {
    const rows = [
      { day: "2026-05-03", steps: 8000, sleep: 8 },
      { day: "2026-05-04", steps: 7000, sleep: 7 },
      { day: "2026-09-01", steps: 6000, sleep: 8 },
      { day: "2026-09-02", steps: 4000, sleep: 8 },
      { day: "2026-10-02", steps: 0, sleep: null },
      { day: "2026-10-31", steps: null, sleep: 7.5 },
      { day: "2026-11-01", steps: 9000, sleep: 9 },
    ];
    const reads: string[] = [];
    const store = {
      owner(subject: string) {
        expect(subject).toBe(member.subject);
        return {
          async list(kind: string, range?: { from: string; to: string }) {
            reads.push(kind);
            return kind === "checkin" ? rows.filter(({ day }) => !range || day >= range.from && day <= range.to) : [];
          },
        };
      },
    } as unknown as BodyshopStore;
    const request = new Request("https://tools.example.test/api/bodyshop/app/today?day=2026-10-02");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-31T12:00:00Z"));
    try {
      const response = await handleBodyshopToday(request, async () => member, store);
      expect(response.status).toBe(200);
      const snapshot = await response.json() as BodyshopAppSnapshot;
      expect(snapshot.day).toBe("2026-10-02");
      expect(snapshot.checkIn).toEqual(rows[4]);
      expect(new Set(reads).size).toBe(reads.length);
      expect(snapshot.energy).toMatchObject({ state: "Building", closedThrough: "2026-10-30", tdeeMid: null });
      expect(snapshot.trends?.map(({ day, steps, sleep, status }) => ({ day, steps, sleep, status }))).toEqual([
        { day: "2026-05-04", steps: 7000, sleep: 7, status: "Unknown" },
        { day: "2026-09-01", steps: 6000, sleep: 8, status: "Unknown" },
        { day: "2026-09-02", steps: 4000, sleep: 8, status: "Unknown" },
        { day: "2026-10-02", steps: 0, sleep: null, status: "Unknown" },
        { day: "2026-10-31", steps: null, sleep: 7.5, status: "Unknown" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends an unchanged diary only once, and a new one on the next day or for another day", async () => {
    const store = { owner: () => ({ list: async () => [] }) } as unknown as BodyshopStore;
    const read = (query = "", tag?: string) => handleBodyshopToday(new Request(`https://tools.example.test/api/bodyshop/app/today${query}`, { headers: tag ? { "If-None-Match": tag } : {} }), async () => member, store);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-31T12:00:00Z"));
      const full = await read();
      const tag = full.headers.get("etag")!;
      expect([full.status, full.headers.get("cache-control")]).toEqual([200, "no-store"]);
      vi.setSystemTime(new Date("2026-10-31T12:05:00Z"));
      const same = await read("", tag);
      expect([same.status, await same.text(), same.headers.get("cache-control")]).toEqual([304, "", "no-store"]);
      expect((await read("?day=2026-10-30", tag)).status).toBe(200);
      vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
      expect((await read("", tag)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("weights the last fourteen days within each meal and excludes future logs", () => {
    const base = { food: "Oats", meal: "Breakfast" as const, id: "entry", time: null, amount: 50, unit: "g", source: "", notes: "",
      reference: null, range: null, fiberRange: null, createdAt: "", updatedAt: "" };
    expect(mealFrequency([
      { ...base, day: "2026-10-31" }, { ...base, day: "2026-10-18" }, { ...base, day: "2026-10-17" },
      { ...base, day: "2026-10-18", foodKey: "ingredient:tofu", meal: "Lunch" }, { ...base, day: "2026-11-01" },
    ], "2026-10-31")).toMatchObject({ Breakfast: [{ key: "name:oats", score: 5 }], Lunch: [{ key: "ingredient:tofu", score: 2 }], Dinner: [] });
  });

  it("refuses a change the schema does not know before it opens the store", async () => {
    const post = (body: unknown) => new Request("https://tools.example.test/api/bodyshop/app/actions", { method: "POST", body: JSON.stringify(body) });
    expect((await handleBodyshopActions(post({ action: { type: "food.burn" } }), async () => member, untouched)).status).toBe(400);
    expect((await handleBodyshopActions(post({}), async () => member, untouched)).status).toBe(400);
  });
});

it("replays a saved workout and rejects a different log with the same id", async () => {
  const saved = new Map<string, unknown>();
  const scope = {
    exclusive: async (run: (scope: unknown) => unknown) => run(scope),
    get: async (_kind: string, id: string) => saved.get(id),
    save: async (changes: { record: { id: string } }[]) => { for (const change of changes) saved.set(change.record.id, change.record); },
    list: async (kind: string, range?: { from?: string }) => kind === "workout" && !range?.from ? [...saved.values()] : [],
  };
  const store = { owner: () => scope } as unknown as BodyshopStore;
  const workout = { id: "c6f49714-51e0-4410-83c4-b857d06dad10", day: "2025-01-01", startedAt: "2025-01-01T14:00:00.000Z", program: null,
    sets: [{ exercise: "squat", count: 8, kg: 60, rir: null }] };
  const post = (body: typeof workout) => handleBodyshopActions(new Request("https://tools.example.test/api/bodyshop/app/actions", {
    method: "POST", body: JSON.stringify({ action: { type: "workout.log", workout: body } }),
  }), async () => member, store);
  expect((await (await post(workout)).json()).snapshot.workouts).toEqual([workout]);
  expect((await (await post(workout)).json()).result.repeated).toBe(1);
  expect((await post({ ...workout, sets: [{ ...workout.sets[0]!, count: 9 }] })).status).toBe(409);
  expect((await post({ ...workout, sets: [{ ...workout.sets[0]!, exercise: "missing" }] })).status).toBe(400);
  const corrected = { ...workout, sets: [{ ...workout.sets[0]!, count: 9 }] };
  const correct = () => handleBodyshopActions(new Request("https://tools.example.test/api/bodyshop/app/actions", {
    method: "POST", body: JSON.stringify({ action: { type: "workout.correct", original: workout, workout: corrected } }),
  }), async () => member, store);
  expect((await (await correct()).json()).snapshot.workouts).toEqual([corrected]);
  expect((await correct()).status).toBe(409);
  const resend = (original: typeof workout, count: number) => handleBodyshopActions(new Request("https://tools.example.test/api/bodyshop/app/actions", {
    method: "POST", body: JSON.stringify({ action: { type: "workout.log", original, workout: { ...workout, sets: [{ ...workout.sets[0]!, count }] } } }),
  }), async () => member, store);
  const conflict = await resend(workout, 10);
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).currentWorkout).toEqual(corrected);
  expect((await resend(corrected, 10)).status).toBe(200);
  expect((await (await resend(corrected, 10)).json()).result.repeated).toBe(1);
  expect(saved.get(workout.id)).toMatchObject({ sets: [{ count: 10 }] });
  expect(saved.size).toBe(1);
});

it("reports duplicate weights, allows explicit repeats and preserves the date on correction", async () => {
  const saved = new Map<string, unknown>();
  const scope = {
    exclusive: async (run: (scope: unknown) => unknown) => run(scope),
    get: async (_kind: string, id: string) => saved.get(id),
    save: async (changes: { record: { id: string } }[]) => {
      for (const change of changes) saved.set(change.record.id, change.record);
    },
    list: async () => [...saved.values()],
  } as unknown as ReturnType<BodyshopStore["owner"]>;
  const action = { type: "weight.log" as const, day: "2026-01-15", kg: 106.5 };
  const first = await applyAction(scope, action);
  await applyAction(scope, { ...action, kg: 107.1 });
  expect(await applyAction(scope, action)).toEqual({ id: first.id, repeated: 1 });
  expect(saved.size).toBe(2);
  await applyAction(scope, { ...action, repeat: true });
  expect(saved.size).toBe(3);
  const correction = { type: "weight.correct" as const, id: first.id!, original: action.kg, kg: 106.3 };
  await applyAction(scope, correction);
  expect(saved.get(first.id!)).toMatchObject({ day: action.day, kg: 106.3 });
  await expect(applyAction(scope, correction)).rejects.toMatchObject({ code: "conflict" });
});

it("prevents a new food silently overwriting a different brand and still allows edits by ID", async () => {
  const saved = new Map<string, unknown>();
  const scope = {
    exclusive: async (run: (scope: unknown) => unknown) => run(scope),
    list: async () => [...saved.values()],
    save: async (changes: { record: { id: string } }[]) => {
      for (const change of changes) saved.set(change.record.id, change.record);
    },
  } as unknown as ReturnType<BodyshopStore["owner"]>;
  const food = { type: "food.save" as const, name: "Yogurt", brand: "A", nutrients: { kcal: 110 }, createOnly: true };
  const first = await applyAction(scope, food);
  await expect(applyAction(scope, { ...food, name: " yogurt ", brand: "B", nutrients: { kcal: 230 } })).rejects.toMatchObject({ code: "conflict" });
  expect(saved.get(first.id!)).toMatchObject({ brand: "A", nutrients: { kcal: 110 } });
  await applyAction(scope, { ...food, id: first.id, createOnly: false, brand: "C" });
  expect(saved.get(first.id!)).toMatchObject({ brand: "C" });
});

it("returns older training days on demand without splitting the last day", async () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ day: "2026-01-" + String(i + 1).padStart(2, "0") }));
  rows.push({ day: "2026-01-02" });
  const store = { owner: () => ({
    list: async (kind: string, range: { to: string; latestDays: number }) => {
      expect(kind).toBe("workout");
      expect(range.latestDays).toBe(21);
      return rows.filter(row => row.day <= range.to);
    },
  }) } as unknown as BodyshopStore;
  const page = async (day: string) => (await handleBodyshopToday(new Request(
    "https://tools.example.test/api/bodyshop/app/today?view=workouts&day=" + day), async () => member, store)).json();
  const recent = await page("2026-01-21");
  expect(recent.workouts).toHaveLength(21);
  expect(recent.olderWorkoutsThrough).toBe("2026-01-01");
  expect(await page(recent.olderWorkoutsThrough)).toEqual({ workouts: [rows[0]] });
});

it("counts only the owner's matching batch entries and distinguishes gram logs", async () => {
  const batch = { kitchenId: "home", id: "rice" };
  const store = { owner(subject: string) {
    expect(subject).toBe(member.subject);
    return { native: async () => [{ batch, unit: "g" }, { batch, unit: "portion" }, { batch: { ...batch, kitchenId: "away" } }, {}] };
  } } as unknown as BodyshopStore;
  const request = new Request("https://tools.example.test/api/bodyshop/app/today?view=batchEntries&kitchenId=home&batchId=rice");
  const response = await handleBodyshopToday(request, async () => member, store);
  expect(await response.json()).toEqual({ total: 2, grams: 1 });
});
