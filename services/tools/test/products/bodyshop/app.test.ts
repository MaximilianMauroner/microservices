import { describe, expect, it, vi } from "vitest";
import type { PlatformPrincipal } from "#security";
import { handleBodyshopActions, handleBodyshopToday, mealFrequency } from "../../../products/bodyshop/app.js";
import { handleBodyshopHealth } from "../../../products/bodyshop/health.js";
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
    list: async (kind: string) => kind === "workout" ? [...saved.values()] : [],
  };
  const store = { owner: () => scope } as unknown as BodyshopStore;
  const workout = { id: "c6f49714-51e0-4410-83c4-b857d06dad10", day: "2026-12-01", startedAt: "2026-12-01T14:00:00.000Z", program: null,
    sets: [{ exercise: "squat", count: 8, kg: 60, rir: null }] };
  const post = (body: typeof workout) => handleBodyshopActions(new Request("https://tools.example.test/api/bodyshop/app/actions", {
    method: "POST", body: JSON.stringify({ action: { type: "workout.log", workout: body } }),
  }), async () => member, store);
  expect((await (await post(workout)).json()).snapshot.workouts).toEqual([workout]);
  expect((await (await post(workout)).json()).result.repeated).toBe(1);
  expect((await post({ ...workout, sets: [{ ...workout.sets[0]!, count: 9 }] })).status).toBe(409);
  expect((await post({ ...workout, sets: [{ ...workout.sets[0]!, exercise: "missing" }] })).status).toBe(400);
  expect(saved.size).toBe(1);
});
