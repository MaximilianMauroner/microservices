import type { BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Offline } from "../auth/session";
import { bodyshopApi, NoAccess } from "../sync/api";
import { vault } from "../storage/vault";
import { bodyStore } from "./store";

vi.mock("../auth/session", () => ({ SignedOut: class extends Error {}, Offline: class extends Error {} }));
vi.mock("../storage/vault", () => ({ vault: { setting: vi.fn(async () => null), saveSetting: vi.fn(async () => undefined) } }));
vi.mock("../sync/api", () => ({ bodyshopApi: { today: vi.fn(), day: vi.fn(), act: vi.fn() }, NoAccess: class extends Error {}, Refused: class extends Error {} }));

const day = (name: string) => ({ day: "2026-11-07", today: "2026-11-07", foods: [{ name }] }) as unknown as BodyshopAppSnapshot;

/** Saves are queued behind each other, so they finish a moment after the read. */
const savesDone = () => new Promise((resolve) => { setTimeout(resolve); });

beforeEach(async () => { bodyStore.reset(); await savesDone(); vi.clearAllMocks(); });

it("retries a lost reply with the same ID and treats a failed refresh as a stale view, not a failed save", async () => {
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("before"));
  await bodyStore.refresh();
  vi.mocked(bodyshopApi.act).mockRejectedValueOnce(new Offline()).mockResolvedValue({ result: { id: "saved" } });
  vi.mocked(bodyshopApi.day).mockRejectedValue(new Error("unavailable"));
  const send = bodyStore.actionSender(vi.fn().mockReturnValueOnce("first").mockReturnValueOnce("second"));
  const action: Parameters<typeof send>[0] = { type: "food.log", day: "2026-11-07", items: [{ food: "Rice", meal: "Lunch" }] };
  expect(await send(action)).toMatchObject({ ok: false, reason: "offline" });
  expect(await send(action)).toMatchObject({ ok: true });
  expect(bodyStore.getState()).toEqual({ snapshot: day("before"), status: "failed", savedAwaitingRefresh: true });
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("saved"));
  await bodyStore.refresh();
  expect(bodyStore.getState().savedAwaitingRefresh).toBeFalsy();
  await send(action);
  expect(vi.mocked(bodyshopApi.act).mock.calls.map(call => call[2])).toEqual(["first", "first", "second"]);
});

describe("Bodyshop across a sign-out or an account change", () => {
  it("drops a day that arrives after the reset, so the next account or local mode never sees or stores it", async () => {
    let answer!: (snapshot: BodyshopAppSnapshot) => void;
    vi.mocked(bodyshopApi.today).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const refresh = bodyStore.refresh();
    bodyStore.reset();
    answer(day("from the last account"));
    await refresh;
    expect(bodyStore.getState()).toEqual({ snapshot: null, status: "unknown" });
    await savesDone();
    expect(vault.saveSetting).not.toHaveBeenCalled();
  });

  it("cancels a save answered after reset and sends no following log", async () => {
    let answer!: (result: Awaited<ReturnType<typeof bodyshopApi.act>>) => void;
    vi.mocked(bodyshopApi.act).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const act = bodyStore.actionSender();
    const saved = act({ type: "food.save", name: "Rice" });
    bodyStore.reset();
    answer({ result: {}, snapshot: day("old account") });
    expect(await saved).toEqual({ ok: false, reason: "cancelled" });
    expect(await act({ type: "food.log", day: "2026-11-07", items: [{ food: "Rice", meal: "Lunch" }] })).toEqual({ ok: false, reason: "cancelled" });
    expect(bodyshopApi.act).toHaveBeenCalledOnce();
    await savesDone();
    expect(vault.saveSetting).not.toHaveBeenCalled();
    expect(bodyStore.getState().snapshot).toBeNull();
  });

  it("cancels a following action even when the first succeeded before reset", async () => {
    vi.mocked(bodyshopApi.act).mockResolvedValueOnce({ result: {}, snapshot: day("old account") });
    const act = bodyStore.actionSender();
    expect((await act({ type: "food.save", name: "Rice" })).ok).toBe(true);
    bodyStore.reset();
    expect(await act({ type: "weight.log", day: "2026-11-07", kg: 70 })).toEqual({ ok: false, reason: "cancelled" });
    expect(bodyshopApi.act).toHaveBeenCalledOnce();
  });

  it("keeps the last requested day when reads finish in reverse order", async () => {
    let answer!: (snapshot: BodyshopAppSnapshot) => void;
    vi.mocked(bodyshopApi.today).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const first = bodyStore.refresh("2026-11-06");
    vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("newer"));
    await bodyStore.refresh("2026-11-07");
    answer(day("older"));
    await first;
    expect(bodyStore.getState()).toMatchObject({ status: "ready", snapshot: day("newer") });
    await savesDone();
    expect(vault.saveSetting).toHaveBeenCalledOnce();
  });

  it("keeps a successful edit when an earlier read finishes later", async () => {
    let answer!: (snapshot: BodyshopAppSnapshot) => void;
    vi.mocked(bodyshopApi.today).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const read = bodyStore.refresh();
    vi.mocked(bodyshopApi.act).mockResolvedValueOnce({ result: {}, snapshot: day("edited") });
    await bodyStore.act({ type: "weight.log", day: "2026-11-07", kg: 70 });
    answer(day("before edit"));
    await read;
    expect(bodyStore.getState().snapshot).toEqual(day("edited"));
    await savesDone();
    expect(vault.saveSetting).toHaveBeenCalledOnce();
  });
});

it("keeps a revoked diary closed across an offline restart until authorization succeeds", async () => {
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("mine"));
  await bodyStore.refresh();
  let answer!: (result: Awaited<ReturnType<typeof bodyshopApi.act>>) => void;
  vi.mocked(bodyshopApi.act).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const pending = bodyStore.act({ type: "food.save", name: "Rice" });
  vi.mocked(bodyshopApi.today).mockRejectedValueOnce(new NoAccess());
  await bodyStore.refresh();
  answer({ result: {}, snapshot: day("before revocation") });
  expect(await pending).toEqual({ ok: false, reason: "cancelled" });
  expect(bodyStore.getState()).toEqual({ snapshot: null, status: "no-access" });
  await savesDone();
  const denied = vi.mocked(vault.saveSetting).mock.lastCall![1];
  bodyStore.reset();
  vi.mocked(vault.setting).mockResolvedValueOnce(denied);
  vi.mocked(bodyshopApi.today).mockRejectedValueOnce(new Offline("offline"));
  await bodyStore.load();
  expect(bodyStore.getState()).toEqual({ snapshot: null, status: "no-access" });
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("restored"));
  await bodyStore.refresh();
  expect(bodyStore.getState().snapshot).toEqual(day("restored"));
});

it("fetches a fresh diary even if cached JSON is unreadable", async () => {
  vi.mocked(vault.setting).mockResolvedValueOnce("{");
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("fresh"));
  await bodyStore.load();
  expect(bodyStore.getState()).toEqual({ snapshot: day("fresh"), status: "ready" });
});

it("reconciles overlapping saves instead of caching an older snapshot", async () => {
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof bodyshopApi.act>>>();
  vi.mocked(bodyshopApi.act).mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ result: {}, snapshot: day("newer") });
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("both"));
  const first = bodyStore.act({ type: "weight.log", day: "2026-11-07", kg: 107.1 });
  await bodyStore.act({ type: "weight.log", day: "2026-11-07", kg: 106.5 });
  slow.resolve({ result: {}, snapshot: day("older") });
  await first;
  expect(bodyStore.getState().snapshot).toEqual(day("both"));
  await savesDone();
  expect(vi.mocked(vault.saveSetting).mock.calls.some(([, value]) => value.includes("older"))).toBe(false);
});

it("follows today on refresh and pins a deliberately selected past date", async () => {
  const prior = { ...day("yesterday"), day: "2026-11-06" };
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("now")).mockResolvedValueOnce(day("later")).mockResolvedValue(prior);
  await bodyStore.refresh();
  await bodyStore.refresh();
  expect(vi.mocked(bodyshopApi.today).mock.lastCall![0]).toBeUndefined();
  await bodyStore.refresh(prior.day);
  await bodyStore.refresh();
  expect(vi.mocked(bodyshopApi.today).mock.lastCall![0]).toBe(prior.day);
});

it("discards structurally incomplete caches and never requests an invalid day", async () => {
  for (const date of ["bad", "2026-02-30", "2026-11-06"]) {
    vi.mocked(vault.setting).mockResolvedValueOnce(JSON.stringify({ day: date, entries: [], foods: [] }));
    vi.mocked(bodyshopApi.today).mockRejectedValueOnce(new Offline());
    await bodyStore.load();
    expect(vi.mocked(bodyshopApi.today).mock.lastCall![0]).toBeUndefined();
    expect(bodyStore.getState()).toEqual({ snapshot: null, status: "offline" });
  }
});

it("keeps a pending day selection during a reconnect", async () => {
  const prior = { ...day("yesterday"), day: "2026-11-06" };
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("current")).mockResolvedValueOnce(prior);
  await bodyStore.refresh();
  const slow = Promise.withResolvers<BodyshopAppSnapshot>();
  vi.mocked(bodyshopApi.day).mockReturnValueOnce(slow.promise);
  const pending = bodyStore.refresh(prior.day, "day");
  await bodyStore.refresh();
  expect(vi.mocked(bodyshopApi.today).mock.lastCall![0]).toBe(prior.day);
  slow.resolve({ ...prior, foods: [] });
  await pending;
  expect(bodyStore.getState().snapshot).toEqual(prior);
});

it.each([true, false])("refreshes weight history across day navigation, save panel first = %s", async first => {
  const yesterday = "2026-11-06";
  const history = (kg: number) => [{ day: "2026-11-07", kg, id: "reading", notes: "", time: null, source: "" }];
  const prior = { ...day("prior"), day: yesterday };
  const fresh = { ...prior, history: history(106.3) };
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce({ ...day("old"), history: history(106.5) }).mockResolvedValueOnce(fresh);
  await bodyStore.refresh();
  const slow = Promise.withResolvers<BodyshopAppSnapshot>();
  const nav = Promise.withResolvers<BodyshopAppSnapshot>();
  vi.mocked(bodyshopApi.day).mockReturnValueOnce(slow.promise).mockReturnValueOnce(nav.promise);
  vi.mocked(bodyshopApi.act).mockResolvedValueOnce({ result: { id: "saved" } });
  await bodyStore.act({ type: "weight.log", day: "2026-11-07", kg: 106.3 });
  const selected = bodyStore.refresh(yesterday, "day");
  if (first) slow.resolve(day("saved"));
  expect(bodyStore.getState().savedAwaitingRefresh).toBe(true);
  nav.resolve(prior);
  await selected;
  if (!first) slow.resolve(day("saved"));
  await Promise.resolve();
  expect(vi.mocked(bodyshopApi.today).mock.lastCall![0]).toBe(yesterday);
  expect(bodyStore.getState()).toEqual({ snapshot: fresh, status: "ready" });
});

it("writes an unchanged diary to the vault zero times, from a cold start through repeated refreshes", async () => {
  const cached = { ...day("Rice"), targets: {}, entries: [], foods: [], templates: [], weights: [], history: [], tag: 'W/"one"' };
  vi.mocked(vault.setting).mockResolvedValueOnce(JSON.stringify(cached));
  vi.mocked(bodyshopApi.today).mockImplementation(async (_day, held) => held!);
  await bodyStore.load();
  for (let i = 0; i < 5; i += 1) await bodyStore.refresh();
  expect(bodyStore.getState()).toEqual({ snapshot: cached, status: "ready" });
  expect(vi.mocked(bodyshopApi.today).mock.calls.every(([, held]) => held?.tag === 'W/"one"')).toBe(true);
  await savesDone();
  expect(vault.saveSetting).not.toHaveBeenCalled();
});

it("drops the tag when one day is merged into the diary, and holds nothing after a reset", async () => {
  vi.mocked(bodyshopApi.today).mockResolvedValue({ ...day("full"), tag: 'W/"one"' });
  await bodyStore.refresh();
  vi.mocked(bodyshopApi.day).mockResolvedValueOnce({ ...day("other"), day: "2026-11-06" });
  await bodyStore.refresh("2026-11-06", "day");
  await savesDone();
  expect(JSON.parse(vi.mocked(vault.saveSetting).mock.lastCall![1])).not.toHaveProperty("tag");
  await bodyStore.refresh();
  expect(vi.mocked(bodyshopApi.today).mock.lastCall![1]).toMatchObject({ day: "2026-11-06", tag: undefined });
  bodyStore.reset();
  await bodyStore.refresh();
  expect(vi.mocked(bodyshopApi.today).mock.lastCall![1]).toBeNull();
});

it("saves the diary again after a failed save, even when Tools answers that nothing changed", async () => {
  const fresh = { ...day("fresh"), tag: 'W/"b"' };
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(fresh);
  vi.mocked(vault.saveSetting).mockRejectedValueOnce(new Error("storage full"));
  await bodyStore.refresh();
  expect(bodyStore.getState()).toMatchObject({ status: "ready", snapshot: fresh });
  // A 304 answers with the held snapshot itself.
  vi.mocked(bodyshopApi.today).mockImplementation(async (_day, held) => held!);
  await bodyStore.refresh();
  await savesDone();
  expect(vault.saveSetting).toHaveBeenCalledTimes(2);
  await savesDone();
  expect(JSON.parse(vi.mocked(vault.saveSetting).mock.lastCall![1])).toEqual(fresh);
  await bodyStore.refresh();
  await savesDone();
  expect(vault.saveSetting).toHaveBeenCalledTimes(2);
});

it("stores a missing Bodyshop access once, and again after access came and went", async () => {
  vi.mocked(vault.setting).mockResolvedValueOnce("no-access");
  vi.mocked(bodyshopApi.today).mockReset().mockRejectedValue(new NoAccess());
  await bodyStore.load();
  await bodyStore.refresh();
  await savesDone();
  expect(vault.saveSetting).not.toHaveBeenCalled();
  vi.mocked(bodyshopApi.today).mockResolvedValueOnce(day("granted"));
  await bodyStore.refresh();
  await bodyStore.refresh();
  await bodyStore.refresh();
  await savesDone();
  expect(vi.mocked(vault.saveSetting).mock.calls.map((call) => call[1])).toEqual([JSON.stringify(day("granted")), "no-access"]);
});

describe("overlapping diary saves", () => {
  /** A vault whose writes finish only when told to. */
  function slowVault() {
    const held: string[] = [];
    const finish: (() => void)[] = [];
    vi.mocked(vault.saveSetting).mockImplementation((_key, value) => new Promise((resolve) => { finish.push(() => { held.push(value); resolve(); }); }));
    const settle = async () => { while (finish.length) { finish.shift()!(); for (let i = 0; i < 10; i += 1) await Promise.resolve(); } };
    return { held, settle };
  }
  afterEach(() => { vi.mocked(vault.saveSetting).mockReset().mockResolvedValue(undefined); });

  it("keeps a diary closed when access ends while its first save is still running", async () => {
    vi.mocked(vault.setting).mockResolvedValueOnce("no-access");
    vi.mocked(bodyshopApi.today).mockReset().mockResolvedValueOnce(day("granted")).mockRejectedValue(new NoAccess());
    const { held, settle } = slowVault();
    await bodyStore.load();
    const denied = bodyStore.refresh();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    await settle();
    await denied;
    expect(held.at(-1)).toBe("no-access");
  });

  it("ends with the newest diary, whatever order it was read in", async () => {
    vi.mocked(bodyshopApi.today).mockReset().mockResolvedValueOnce(day("one")).mockResolvedValueOnce(day("two")).mockResolvedValueOnce(day("three"));
    const { held, settle } = slowVault();
    await bodyStore.refresh();
    await bodyStore.refresh();
    await bodyStore.refresh();
    await settle();
    expect(held).toEqual([JSON.stringify(day("one")), JSON.stringify(day("three"))]);
  });
});
