import { afterEach, expect, it, vi } from "vitest";
import { createShareHandler } from "../../../products/documents/http.js";
import type { PolledUpdate, PresenceEntry, SyncUpdate } from "../../../products/documents/types.js";

type Handler = Parameters<typeof createShareHandler>;
const token = "a".repeat(64);

afterEach(() => { vi.useRealTimers(); });

function server(nextLapse?: number) {
  const presence: PresenceEntry[] = [{ userId: "a", name: "A", online: true, lastDisconnected: 0 }];
  const update = (): SyncUpdate => structuredClone({ document: { token, filename: "a.md", format: "markdown", createdAt: 0, updatedAt: 0, expiresAt: 1, pinned: false }, version: 0, steps: [], clientIds: [], checkpoints: [], presence, nextLapse });
  let wake = () => {};
  const changes = { subscribe: () => ({ ready: Promise.resolve(), promise: new Promise<void>((resolve) => { wake = resolve; }), cancel: () => wake() }) } as unknown as Handler[1];
  const updates = vi.fn(async () => update());
  const handle = createShareHandler({ updates } as unknown as Handler[0], changes, "https://tools.example.test", async () => "anonymous");
  const poll = (query: string) => {
    const response = handle(new Request(`https://tools.example.test/api/share/documents/${token}/updates?version=0${query}`));
    let answered = false;
    void response.then(() => { answered = true; });
    return { answered: () => answered, body: async () => await (await response).json() as PolledUpdate };
  };
  return { presence, updates, poll, wake: () => wake() };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("reports a join that happened between two polls without waiting for a wake", async () => {
  const { presence, poll } = server();
  const first = await poll("&wait=0").body();
  presence.push({ userId: "b", name: "B", online: true, lastDisconnected: 0 });
  const second = await poll(`&state=${first.state}`).body();
  expect(second.presence.map(({ userId }) => userId)).toEqual(["a", "b"]);
});

it.each([["the same state", true], ["no state, as tabs opened before this field do", false]])("holds a poll with %s until a wake", async (_name, withState) => {
  const { updates, poll, wake } = server();
  const { state } = await poll("&wait=0").body();
  updates.mockClear();
  const held = poll(withState ? `&state=${state}` : "");
  await settle();
  expect(held.answered()).toBe(false);
  expect(updates).toHaveBeenCalledOnce();
  wake();
  expect((await held.body()).state).toBe(state);
  expect(updates).toHaveBeenCalledTimes(2);
});

it("checks a held poll again when a silent viewer's time runs out", async () => {
  vi.useFakeTimers();
  const { presence, poll } = server(Date.now() + 5_000);
  const { state } = await poll("&wait=0").body();
  const held = poll(`&state=${state}`);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(held.answered()).toBe(false);
  presence[0] = { userId: "a", name: "A", online: false, lastDisconnected: 1 };
  await vi.advanceTimersByTimeAsync(1);
  expect((await held.body()).presence[0]!.online).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
