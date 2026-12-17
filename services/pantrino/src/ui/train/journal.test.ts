import { expect, it } from "vitest";
import type { Workout } from "@tools-platform/service/bodyshop-contract";
import { openJournal, readTraining, visibleWorkouts } from "./journal";
import { readJournal, type Draft, type Journal } from "./model";

const workout: Workout = { id: "c6f49714-51e0-4410-83c4-b857d06dad10", day: "2026-12-01", startedAt: "2026-12-01T14:00:00.000Z",
  program: null, sets: [{ exercise: "squat", kg: 55, count: 8, rir: null }] };
const draft: Draft = { ...workout, single: "squat" };

it("keeps a completed workout offline and preserves the next draft while uploading it", async () => {
  let stored: Journal = { draft, history: [] };
  const journal = openJournal(stored, async next => { stored = next; }, () => {});
  await journal.finish(workout);
  await journal.sync(async () => ({ ok: false, reason: "offline" }));
  expect(stored).toEqual({ draft: null, history: [workout] });
  const next = { ...draft, id: "123849d3-f55c-48cf-86a3-ebd9de17ff86", sets: [] };
  const { promise, resolve } = Promise.withResolvers<{ ok: true }>();
  const uploading = journal.sync(() => promise);
  await journal.draft(next);
  resolve({ ok: true });
  await uploading;
  expect(stored).toEqual({ draft: next, history: [] });
  expect(visibleWorkouts([workout], [workout])).toEqual([workout]);
});

it("keeps a pending workout after a failed acknowledgement write", async () => {
  const saved = { draft: null, history: [workout] };
  let fail = true;
  let stored: Journal = saved;
  const journal = openJournal(saved, async next => { if (fail) throw new Error("storage"); stored = next; }, () => {});
  await expect(journal.sync(async () => ({ ok: true }))).rejects.toThrow("storage");
  expect(stored).toEqual(saved);
  fail = false;
  await journal.sync(async () => ({ ok: true }));
  expect(stored.history).toEqual([]);
});

it("keeps local workouts and two account queues separate across restart", async () => {
  function device() {
    const data = new Map<string, string>();
    return { setting: async (key: string) => data.get(key) ?? null,
      saveSetting: async (key: string, value: string) => { data.set(key, value); } };
  }
  const devices = { local: device(), account: device() };
  const local = await readTraining(true, devices);
  const journal = openJournal(local.saved, local.save, () => {});
  await journal.draft(draft);
  await journal.finish(workout);
  journal.close();
  expect(await readTraining(true, devices)).toMatchObject({ canUpload: false, saved: { history: [workout] } });
  await devices.account.saveSetting("account", "A");
  const a = await readTraining(false, devices);
  expect(a.saved.history).toEqual([]);
  await a.save({ draft: null, history: [{ ...workout, day: "2026-12-02" }] });
  await devices.account.saveSetting("account", "B");
  expect((await readTraining(false, devices)).saved.history).toEqual([]);
  expect((await readTraining(true, devices)).saved.history).toEqual([workout]);
  await devices.account.saveSetting("account", "A");
  expect((await readTraining(false, devices)).saved.history[0]?.day).toBe("2026-12-02");
});

it("reopens a local workout after restart and ignores a late acknowledgement after switching journals", async () => {
  let disk = JSON.stringify({ draft, history: [] });
  const save = async (value: Journal) => { disk = JSON.stringify(value); };
  const local = openJournal(readJournal(disk), save, () => {});
  await local.finish(workout);
  local.close();
  expect(readJournal(disk)).toEqual({ draft: null, history: [workout] });
  const reopened = openJournal(readJournal(disk), save, () => {});
  const { promise, resolve } = Promise.withResolvers<{ ok: true }>();
  const uploading = reopened.sync(() => promise);
  reopened.close();
  const other = openJournal(readJournal(null), async () => { throw new Error("unexpected write"); }, () => {});
  await other.sync(async () => { throw new Error("unexpected upload"); });
  resolve({ ok: true });
  await uploading;
  expect(readJournal(disk).history).toEqual([workout]);
});
