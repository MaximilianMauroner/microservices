import { describe, expect, it } from "vitest";
import { applyAction, emptyRoom, WatchError, type RoomAction } from "../../../products/watch/domain.js";
import { createWatchHandler, type RoomChanges } from "../../../products/watch/http.js";
import type { RoomSnapshot, WatchRepository } from "../../../products/watch/repository.js";

const ORIGIN = "https://tools.example.test";
const TOKEN = "a".repeat(48);

function setup(lookup?: (url: string) => Promise<string | undefined>) {
  const rooms = new Map<string, RoomSnapshot>();
  const waiters = new Map<string, Set<() => void>>();
  let counter = 0;
  const repository: WatchRepository = {
    async create() {
      const room = { token: TOKEN, version: 0, expiresAt: 1, state: emptyRoom(0) };
      rooms.set(room.token, room);
      return room;
    },
    async open(token) { return rooms.get(token) ?? null; },
    async act(token, action: RoomAction) {
      const room = rooms.get(token);
      if (!room) throw new WatchError("ROOM_UNAVAILABLE", "gone");
      const next = applyAction(room.state, action, 1000, () => `id-${++counter}`);
      if (!next) return room;
      const saved = { ...room, version: room.version + 1, state: next };
      rooms.set(token, saved);
      for (const wake of waiters.get(token) ?? []) wake();
      return saved;
    },
    async readiness() {},
    async close() {},
  };
  const changes: RoomChanges = {
    subscribe(token, signal) {
      let finish!: () => void;
      const promise = new Promise<void>(resolve => { finish = resolve; });
      const set = waiters.get(token) ?? new Set();
      waiters.set(token, set);
      set.add(finish);
      signal?.addEventListener("abort", finish);
      return { ready: Promise.resolve(), promise, cancel: () => { set.delete(finish); finish(); } };
    },
  };
  const handle = createWatchHandler(repository, changes, ORIGIN, lookup);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => handle(new Request(`${ORIGIN}/api/watch/rooms${path}`, {
    method: "POST", body: JSON.stringify(body), headers: { Origin: ORIGIN, "Content-Type": "application/json", ...headers },
  }));
  const get = (path: string, signal?: AbortSignal) => handle(new Request(`${ORIGIN}/api/watch/rooms${path}`, { signal }));
  return { handle, post, get, rooms };
}

describe("watch room handler", () => {
  it("creates a room and returns the server clock", async () => {
    const { post } = setup();
    const response = await post("", {});
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ token: TOKEN, version: 0, state: { nowPlaying: null, queue: [] } });
    expect(typeof body.serverNow).toBe("number");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("refuses changes from another site or without JSON", async () => {
    const { post } = setup();
    expect((await post("", {}, { Origin: "https://evil.example.test" })).status).toBe(403);
    expect((await post("", {}, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await post("", {}, { "Content-Type": "text/plain" })).status).toBe(415);
  });

  it("adds a link with the server's title and rejects bad links", async () => {
    const seen: string[] = [];
    const { post } = setup(async url => { seen.push(url); return "Looked up"; });
    await post("", {});
    const added = await post(`/${TOKEN}/actions`, { type: "add", url: "https://youtu.be/dQw4w9WgXcQ", title: "spoofed" });
    expect(added.status).toBe(200);
    expect((await added.json()).state.nowPlaying).toMatchObject({ title: "Looked up", source: { kind: "youtube", videoId: "dQw4w9WgXcQ" } });
    expect(seen).toEqual(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"]);
    const bad = await post(`/${TOKEN}/actions`, { type: "add", url: "https://example.test/page" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("INVALID_LINK");
  });

  it("keeps the link's own title when the lookup fails", async () => {
    const { post } = setup(async () => { throw new Error("offline"); });
    await post("", {});
    const added = await (await post(`/${TOKEN}/actions`, { type: "add", url: "https://youtu.be/dQw4w9WgXcQ" })).json();
    expect(added.state.nowPlaying.title).toBe("YouTube · dQw4w9WgXcQ");
  });

  it("answers an update wait as soon as the room changes", async () => {
    const { post, get } = setup();
    await post("", {});
    const stale = await get(`/${TOKEN}/updates?version=0`, AbortSignal.timeout(50)).catch(() => null);
    expect(stale === null || stale.status === 499).toBe(true);
    const waiting = get(`/${TOKEN}/updates?version=0`);
    await post(`/${TOKEN}/actions`, { type: "add", url: "https://youtu.be/dQw4w9WgXcQ" });
    const body = await (await waiting).json();
    expect(body.version).toBe(1);
    const behind = await (await get(`/${TOKEN}/updates?version=0`)).json();
    expect(behind.version).toBe(1);
  });

  it("hides unknown, malformed and missing rooms behind one answer", async () => {
    const { get, post } = setup();
    for (const path of ["/not-a-token", `/${"b".repeat(48)}`, `/${TOKEN}/updates?version=0`]) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect((await post(`/${TOKEN}/actions`, { type: "play", position: 1 })).status).toBe(404);
    expect((await get(`/${TOKEN}/somewhere`)).status).toBe(405);
    expect((await get(`/${TOKEN}/updates`)).status).toBe(400);
  });
});
