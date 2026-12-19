import { describe, expect, it } from "vitest";
import { makeSet, nextStep, previousExercise, progression, readJournal, type Draft } from "./model";

const draft: Draft = { id: "c6f49714-51e0-4410-83c4-b857d06dad10", day: "2026-12-01", startedAt: "2026-12-01T14:00:00.000Z", program: "walkRun", single: null, sets: [] };

describe("training journal", () => {
  it("resumes the right interval when a program repeats an exercise", () => {
    const sets = ["walk", "jog", "walk"].map(exercise => makeSet(exercise === "jog" ? "jog" : "walk", "60", "", "")!);
    const restored = readJournal(JSON.stringify({ history: [], draft: { ...draft, sets } }));
    expect(nextStep(restored.draft!)).toMatchObject({ number: 1, step: { exercise: "jog", target: 60 } });
    expect(() => readJournal(JSON.stringify({ history: [], draft: { ...draft, program: null, single: null } }))).toThrow();
  });

  it("keeps optional effort distinct from zero and accepts decimal-comma loads", () => {
    expect(makeSet("squat", "8", "62,5", "")).toEqual({ exercise: "squat", count: 8, kg: 62.5, rir: null });
    expect(makeSet("squat", "8", "", "0")?.rir).toBe(0);
    for (const [count, load, rir] of [["0", "10", ""], ["1.5", "10", ""], ["4", "-5", ""], ["4", "5", "11"]]) {
      expect(makeSet("squat", count!, load!, rir!)).toBeNull();
    }
  });

  it("suggests more weight only after a full session at the target, using effort when available", () => {
    const step = { exercise: "squat" as const, sets: 3, rest: 90, target: 8 };
    const set = makeSet("squat", "8", "60", "")!;
    const workout = { ...draft, sets: [set, set, set] };
    expect(progression([workout], step)?.addLoad).toBe(true);
    for (const sets of [[set], [set, set, { ...set, rir: 0 }], [set, set, { ...set, count: 7 }], [set, set, { ...set, kg: 50 }]]) {
      expect(progression([{ ...workout, sets }], step)?.addLoad).toBe(false);
    }
  });
});

it("finds the latest matching exercise across unopened history pages", async () => {
  const squat = { ...draft, sets: [makeSet("squat", "8", "50", "")!] };
  const pages: string[] = [];
  const previous = await previousExercise("squat", "2026-12-10", async day => {
    pages.push(day);
    return pages.length === 1 ? { workouts: Array(20).fill(draft), olderWorkoutsThrough: "2026-12-01" }
      : { workouts: [{ ...squat, startedAt: "2026-11-30T14:00:00.000Z" }, squat] };
  }, () => false);
  expect(pages).toEqual(["2026-12-10", "2026-12-01"]);
  expect(previous).toBe(squat);
});
