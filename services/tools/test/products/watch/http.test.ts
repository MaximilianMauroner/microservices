import { describe, expect, it, vi } from "vitest";
import type { IceLookup } from "../../../products/watch/relay.js";
import { applyAction, emptyRoom, WatchError, type RoomAction } from "../../../products/watch/domain.js";
import { createWatchHandler, SESSION_CHECK_TIMEOUT_MS, type PlaylistLookup, type RoomChanges, type TitleLookup } from "../../../products/watch/http.js";
import type { ViewerStatus } from "../../../products/watch/repository.js";
import { signalKey, viewerId, type CallSignal, type CallState, type ChatMessage, type RoomSnapshot, type WatchRepository } from "../../../products/watch/repository.js";
import type { CommentLookup } from "../../../products/watch/comments.js";

const ORIGIN = "https://tools.example.test";
const TOKEN = "a".repeat(48);

function setup(lookup?: TitleLookup, comments?: CommentLookup, ice?: IceLookup, playlists?: PlaylistLookup, hasSession?: (request: Request) => Promise<boolean>) {
  const statuses = new Map<string, ViewerStatus | undefined>();
  const replies: (number | null)[] = [];
  const rooms = new Map<string, RoomSnapshot>();
  const presence = new Map<string, string>();
  const calls = new Map<string, CallState | null>();
  const signals: (CallSignal & { to: string })[] = [];
  let signalCount = 0;
  const messages: ChatMessage[] = [];
  const acted: (string | null)[] = [];
  const waiters = new Map<string, Set<() => void>>();
  let counter = 0;
  let roomNumber = 0;
  const repository: WatchRepository = {
    async create(options?: { relayAllowed?: boolean }) {
      const token = roomNumber === 0 ? TOKEN : `${roomNumber}`.padStart(48, "0");
      roomNumber += 1;
      const room = { token, version: 0, expiresAt: 1, state: emptyRoom(0), viewers: [], messages: [], ...(options?.relayAllowed ? { relayAllowed: true } : {}) } as RoomSnapshot;
      rooms.set(room.token, room);
      return room;
    },
    async open(token) { return rooms.get(token) ?? null; },
    async act(token, action: RoomAction, by = null) {
      const room = rooms.get(token);
      if (!room) throw new WatchError("ROOM_UNAVAILABLE", "gone");
      acted.push(by);
      const next = applyAction(room.state, action, 1000, () => `id-${++counter}`, by);
      if (!next) return room;
      const saved = { ...room, version: room.version + 1, state: next };
      rooms.set(token, saved);
      for (const wake of waiters.get(token) ?? []) wake();
      return saved;
    },
    async touch(token, sessionId, name, call = null, status) {
      if (!rooms.has(token)) throw new WatchError("ROOM_UNAVAILABLE", "gone");
      presence.set(sessionId, name);
      calls.set(sessionId, call);
      statuses.set(sessionId, status);
    },
    async signal(token, sessionId, to, body) {
      const known = new Set([...presence.keys()].map(viewerId));
      if (!presence.has(sessionId) || !known.has(to)) throw new WatchError("INVALID_ACTION", "That viewer is not in this room.");
      signals.push({ id: ++signalCount, from: viewerId(sessionId), to, body });
      for (const wake of waiters.get(signalKey(token, to)) ?? []) wake();
    },
    async signals(_token, sessionId, ack) {
      for (let index = signals.length - 1; index >= 0; index--) if (ack.includes(signals[index]!.id) && signals[index]!.to === viewerId(sessionId)) signals.splice(index, 1);
      return signals.filter(entry => entry.to === viewerId(sessionId)).map(({ id, from, body }) => ({ id, from, body }));
    },
    async leave(_token, sessionId) { presence.delete(sessionId); },
    async say(token, name, text, replyTo = null) {
      replies.push(replyTo);
      const room = rooms.get(token);
      if (!room) throw new WatchError("ROOM_UNAVAILABLE", "gone");
      messages.push({ id: messages.length + 1, at: 1, name, text });
      const saved = { ...room, version: room.version + 1, messages: [...messages] };
      rooms.set(token, saved);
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
  const handle = createWatchHandler(repository, changes, ORIGIN, lookup, comments, ice, playlists, hasSession);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => handle(new Request(`${ORIGIN}/api/watch/rooms${path}`, {
    method: "POST", body: JSON.stringify(body), headers: { Origin: ORIGIN, "Content-Type": "application/json", ...headers },
  }));
  const get = (path: string, signal?: AbortSignal) => {
    const request = new Request(`${ORIGIN}/api/watch/rooms${path}`);
    // The handler gets the caller's signal itself. A Request built with `{ signal }` only follows it
    // through an internal link that is sometimes lost under the test runner, so an aborted wait
    // would never end.
    if (signal) Object.defineProperty(request, "signal", { value: signal });
    return handle(request);
  };
  return { handle, post, get, rooms, presence, calls, acted, statuses, replies };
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

  it("tracks presence with a cleaned name and refuses bad sessions", async () => {
    const { post, presence } = setup();
    await post("", {});
    const session = "0123456789abcdef-session";
    expect((await post(`/${TOKEN}/presence`, { sessionId: session, name: "  Sleepy   Otter " })).status).toBe(200);
    expect(presence.get(session)).toBe("Sleepy Otter");
    expect((await post(`/${TOKEN}/presence`, { sessionId: "short", name: "A" })).status).toBe(400);
    expect((await post(`/${TOKEN}/presence`, { sessionId: session, name: "x".repeat(33) })).status).toBe(400);
    expect((await post(`/${TOKEN}/presence`, { sessionId: session, name: "   " })).status).toBe(400);
    expect((await post(`/${TOKEN}/leave`, { sessionId: session })).status).toBe(200);
    expect(presence.has(session)).toBe(false);
    expect((await post(`/${"c".repeat(48)}/presence`, { sessionId: session, name: "A" })).status).toBe(404);
  });

  it("posts chat messages and bumps the room version", async () => {
    const { post } = setup();
    await post("", {});
    const response = await post(`/${TOKEN}/messages`, { name: "Anna", text: "  hello\r\nthere  " });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.version).toBe(1);
    expect(body.messages).toEqual([{ id: 1, at: 1, name: "Anna", text: "hello\nthere" }]);
    expect((await post(`/${TOKEN}/messages`, { name: "Anna", text: "   " })).status).toBe(400);
    expect((await post(`/${TOKEN}/messages`, { name: "Anna", text: "x".repeat(501) })).status).toBe(400);
    expect((await post(`/${TOKEN}/messages`, { name: "", text: "hi" })).status).toBe(400);
  });

  it("credits actions to the sender's cleaned name", async () => {
    const { post, acted } = setup();
    await post("", {});
    const body = await (await post(`/${TOKEN}/actions`, { type: "add", url: "https://youtu.be/dQw4w9WgXcQ", by: " Anna " })).json();
    expect(acted).toEqual(["Anna"]);
    expect(body.state.lastEvent).toMatchObject({ by: "Anna", text: "added YouTube · dQw4w9WgXcQ" });
    expect(body.state.playback).toMatchObject({ playing: false, position: 0 });
    const played = await (await post(`/${TOKEN}/actions`, { type: "play", position: 0, by: 42 })).json();
    expect(played.state.playback).toMatchObject({ playing: true, position: 0 });
    expect(acted.at(-1)).toBeNull();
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

  it("stores call state with presence", async () => {
    const { post, calls } = setup();
    await post("", {});
    const alice = "alice-session-0001";
    await post(`/${TOKEN}/presence`, { sessionId: alice, name: "Alice", call: { audio: true, video: false } });
    expect(calls.get(alice)).toEqual({ audio: true, video: false });
    await post(`/${TOKEN}/presence`, { sessionId: alice, name: "Alice" });
    expect(calls.get(alice)).toBeNull();
  });

  it("passes call messages between present viewers and wakes the waiting inbox", async () => {
    const { post } = setup();
    await post("", {});
    const alice = "alice-session-0001";
    const bob = "bob-session-000002";
    await post(`/${TOKEN}/presence`, { sessionId: alice, name: "Alice" });
    await post(`/${TOKEN}/presence`, { sessionId: bob, name: "Bob" });
    const waiting = post(`/${TOKEN}/inbox`, { sessionId: bob, ack: [] });
    await new Promise(resolve => setTimeout(resolve, 10));
    const sent = await post(`/${TOKEN}/signal`, { sessionId: alice, to: viewerId(bob), body: "{\"description\":1}" });
    expect(sent.status).toBe(200);
    const inbox = await waiting;
    expect(await inbox.json()).toEqual({ signals: [{ id: 1, from: viewerId(alice), body: "{\"description\":1}" }] });
    // Unacknowledged messages come again, so one lost response loses nothing.
    const later = await post(`/${TOKEN}/inbox`, { sessionId: bob, ack: [] });
    expect((await later.json()).signals).toHaveLength(1);
  });

  it("refuses call messages to strangers, from strangers, or that are malformed", async () => {
    const { post } = setup();
    await post("", {});
    const alice = "alice-session-0001";
    await post(`/${TOKEN}/presence`, { sessionId: alice, name: "Alice" });
    expect((await post(`/${TOKEN}/signal`, { sessionId: alice, to: "0".repeat(16), body: "x" })).status).toBe(400);
    expect((await post(`/${TOKEN}/signal`, { sessionId: "stranger-session-01", to: viewerId(alice), body: "x" })).status).toBe(400);
    expect((await post(`/${TOKEN}/signal`, { sessionId: alice, to: "not-an-id", body: "x" })).status).toBe(400);
    expect((await post(`/${TOKEN}/signal`, { sessionId: alice, to: viewerId(alice), body: "x".repeat(20_000) })).status).toBe(400);
    expect((await post(`/${TOKEN}/inbox`, { sessionId: alice, ack: [-1] })).status).toBe(400);
  });

  it("serves YouTube comments for a room's video, a page at a time", async () => {
    const asked: [string, string | null][] = [];
    const { get, post } = setup(undefined, async (video, page) => {
      asked.push([video, page]);
      return { comments: [{ id: "c1", author: "@fan", text: "great", likes: "3", published: "1 day ago", replies: 0 }], next: page ? null : "TOKEN2", total: "1 Comments" };
    });
    expect((await get(`/${TOKEN}/comments?video=dQw4w9WgXcQ`)).status).toBe(404);
    await post("", {});
    const first = await (await get(`/${TOKEN}/comments?video=dQw4w9WgXcQ`)).json();
    expect(first.next).toBe("TOKEN2");
    expect(first.comments[0].author).toBe("@fan");
    await get(`/${TOKEN}/comments?video=dQw4w9WgXcQ&page=TOKEN2`);
    expect(asked).toEqual([["dQw4w9WgXcQ", null], ["dQw4w9WgXcQ", "TOKEN2"]]);
    expect((await get(`/${TOKEN}/comments?video=bad`)).status).toBe(400);
    expect((await get(`/${TOKEN}/comments?video=dQw4w9WgXcQ&page=${encodeURIComponent("<script>")}`)).status).toBe(400);
  });

  it("takes later comment pages in the body, since their tokens outgrow a URL", async () => {
    const asked: (string | null)[] = [];
    const { post } = setup(undefined, async (_video, page) => { asked.push(page); return { comments: [], next: null, total: null }; });
    await post("", {});
    const long = "A".repeat(6000);
    expect((await post(`/${TOKEN}/comments`, { video: "dQw4w9WgXcQ", page: long })).status).toBe(200);
    expect(asked).toEqual([long]);
    expect((await post(`/${TOKEN}/comments`, { video: "dQw4w9WgXcQ", page: "A".repeat(30_000) })).status).toBe(400);
    expect((await post(`/${TOKEN}/comments`, { video: "nope", page: "A" })).status).toBe(400);
    expect((await post(`/${TOKEN}/comments`, { video: "dQw4w9WgXcQ", page: "<x>" })).status).toBe(400);
    expect((await post(`/${TOKEN}/comments`, { video: "dQw4w9WgXcQ", page: "A" }, { Origin: "https://evil.example" })).status).toBe(403);
  });

  it("issues relay access only for rooms created by a signed-in user, and guests in those rooms keep it", async () => {
    const servers = [{ urls: ["stun:stun.example.test:3478"] }, { urls: ["turns:turn.example.test:443?transport=tcp"], username: "u", credential: "c" }];
    let iceCalls = 0;
    const { get, post } = setup(
      undefined,
      undefined,
      async () => { iceCalls += 1; return servers; },
      undefined,
      async (request) => request.headers.get("Cookie") === "session=signed-in"
    );
    expect((await get(`/${TOKEN}/ice`)).status).toBe(404);

    // Anonymous room receives public STUN only and never fetches relay credentials.
    const anonRoom = await (await post("", {})).json();
    expect(anonRoom.relayAllowed).toBeUndefined();
    const anonIce = await get(`/${anonRoom.token}/ice`);
    expect(anonIce.status).toBe(200);
    const anonBody = await anonIce.json() as { iceServers: Array<{ urls: string[]; username?: string; credential?: string }> };
    expect(anonBody.iceServers.length).toBeGreaterThan(0);
    expect(anonBody.iceServers.every((server) => server.urls.every((url) => url.startsWith("stun:")) && !server.username && !server.credential)).toBe(true);
    expect(iceCalls).toBe(0);

    // Room created by a signed-in user grants relay access to both host and unsigned-in guests.
    const signedInRoom = await (await post("", {}, { Cookie: "session=signed-in" })).json();
    expect(signedInRoom.relayAllowed).toBeUndefined();
    const guestIce = await get(`/${signedInRoom.token}/ice`);
    expect(guestIce.status).toBe(200);
    expect(await guestIce.json()).toEqual({ iceServers: servers });
    expect(iceCalls).toBe(1);
  });

  it("distinguishes temporary relay unavailability from rooms without relay access", async () => {
    const stun = [{ urls: ["stun:stun.example.test:3478"] }];
    const { get, post } = setup(
      undefined,
      undefined,
      async () => ({ iceServers: stun, relayUnavailable: true }),
      undefined,
      async (request) => request.headers.get("Cookie") === "session=signed-in"
    );

    const anonRoom = await (await post("", {})).json();
    const anonIce = await (await get(`/${anonRoom.token}/ice`)).json();
    expect(anonIce.relayUnavailable).toBeUndefined();
    expect(Array.isArray(anonIce.iceServers)).toBe(true);

    const signedInRoom = await (await post("", {}, { Cookie: "session=signed-in" })).json();
    const signedInIce = await (await get(`/${signedInRoom.token}/ice`)).json();
    expect(signedInIce).toEqual({ iceServers: stun, relayUnavailable: true });
  });

  it("keeps existing rooms without relay metadata working with public STUN", async () => {
    const servers = [{ urls: ["turns:turn.example.test:443?transport=tcp"], username: "u", credential: "c" }];
    let iceCalls = 0;
    const { get, post, rooms } = setup(
      undefined,
      undefined,
      async () => { iceCalls += 1; return servers; },
      undefined,
      async () => { throw new Error("session lookup unavailable"); }
    );
    const legacyToken = "d".repeat(48);
    rooms.set(legacyToken, { token: legacyToken, version: 3, expiresAt: 1, state: emptyRoom(0), viewers: [], messages: [] });

    const opened = await get(`/${legacyToken}`);
    expect(opened.status).toBe(200);
    expect((await opened.json()).version).toBe(3);

    const legacyIce = await get(`/${legacyToken}/ice`);
    expect(legacyIce.status).toBe(200);
    const legacyBody = await legacyIce.json() as { iceServers: Array<{ urls: string[]; username?: string; credential?: string }> };
    expect(legacyBody.iceServers.length).toBeGreaterThan(0);
    expect(legacyBody.iceServers.every((server) => server.urls.every((url) => url.startsWith("stun:")) && !server.username && !server.credential)).toBe(true);
    expect(iceCalls).toBe(0);

    // Room creation still succeeds with STUN-only when session lookup rejects.
    const fallbackRoom = await post("", {});
    expect(fallbackRoom.status).toBe(200);
    const fallbackToken = (await fallbackRoom.json()).token as string;
    const fallbackIce = await get(`/${fallbackToken}/ice`);
    expect(fallbackIce.status).toBe(200);
    expect(iceCalls).toBe(0);
  });

  it("creates a room without relay when the sign-in check takes too long", async () => {
    vi.useFakeTimers();
    try {
      const servers = [{ urls: ["turns:turn.example.test:443?transport=tcp"], username: "u", credential: "c" }];
      let iceCalls = 0;
      let rejectSlow!: (reason?: unknown) => void;
      const slow = new Promise<boolean>((_resolve, reject) => { rejectSlow = reject; });
      const { get, post } = setup(
        undefined,
        undefined,
        async () => { iceCalls += 1; return servers; },
        undefined,
        () => slow
      );

      expect(SESSION_CHECK_TIMEOUT_MS).toBeGreaterThanOrEqual(2000);
      expect(SESSION_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(5000);

      const pending = post("", {});
      await vi.advanceTimersByTimeAsync(SESSION_CHECK_TIMEOUT_MS);
      const created = await pending;
      expect(created.status).toBe(200);
      const { token } = await created.json() as { token: string };

      const ice = await get(`/${token}/ice`);
      expect(ice.status).toBe(200);
      const body = await ice.json() as { iceServers: Array<{ urls: string[]; username?: string; credential?: string }> };
      expect(body.iceServers.every((server) => server.urls.every((url) => url.startsWith("stun:")) && !server.username && !server.credential)).toBe(true);
      expect(iceCalls).toBe(0);

      // Late rejection after timeout must not cause an unhandled rejection.
      rejectSlow(new Error("late failure"));
      await Promise.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers with no comments when YouTube cannot be read", async () => {
    const { get, post } = setup(undefined, async () => null);
    await post("", {});
    expect(await (await get(`/${TOKEN}/comments?video=dQw4w9WgXcQ`)).json()).toEqual({ comments: [], next: null, total: null, unavailable: true });
  });

  it("stores lengths from the lookup and queues a whole playlist in one go", async () => {
    const { post, rooms } = setup(async () => ({ title: "Never Gonna", duration: 213 }), undefined, undefined, async list => (list === "PLgood123456" ? {
      title: "Mix", entries: [{ videoId: "aaaaaaaaaaa", title: "First", duration: 60 }, { videoId: "bbbbbbbbbbb", title: "Second" }],
    } : null));
    await post("", {});
    await post(`/${TOKEN}/actions`, { type: "add", url: "https://youtu.be/dQw4w9WgXcQ" });
    expect(rooms.get(TOKEN)!.state.nowPlaying).toMatchObject({ title: "Never Gonna", duration: 213 });
    const response = await post(`/${TOKEN}/actions`, { type: "add", url: "https://www.youtube.com/playlist?list=PLgood123456&si=x" });
    expect(response.status).toBe(200);
    expect(rooms.get(TOKEN)!.state.queue.map(item => [item.title, item.duration])).toEqual([["First", 60], ["Second", undefined]]);
    const missing = await post(`/${TOKEN}/actions`, { type: "add", url: "https://www.youtube.com/playlist?list=PLprivate1234" });
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.message).toMatch(/playlist could not be read/);
  });

  it("never lets a browser send many videos at once or set their titles", async () => {
    const { post, rooms } = setup();
    await post("", {});
    expect((await post(`/${TOKEN}/actions`, { type: "addMany", items: [{ url: "https://youtu.be/dQw4w9WgXcQ" }] })).status).toBe(400);
    await post(`/${TOKEN}/actions`, { type: "add", url: "https://youtu.be/dQw4w9WgXcQ", title: "Fake", duration: 5 });
    expect(rooms.get(TOKEN)!.state.nowPlaying).toMatchObject({ title: "YouTube · dQw4w9WgXcQ" });
    expect(rooms.get(TOKEN)!.state.nowPlaying?.duration).toBeUndefined();
  });

  it("queues Jellyfin videos with the signed-in viewer's title, without fetching custom servers", async () => {
    const seen: string[] = [];
    const { post, rooms } = setup(async url => { seen.push(url); return "Looked up"; });
    await post("", {});
    const id = "0123456789abcdef0123456789abcdef";
    const added = await post(`/${TOKEN}/actions`, { type: "add", url: `https://jellyfin.mauroner.net/web/#/details?id=${id}&serverId=x`, title: "Show · S1E2 · Pilot\u0000", duration: 1320 });
    expect(added.status).toBe(200);
    expect(rooms.get(TOKEN)!.state.nowPlaying).toMatchObject({
      title: "Show · S1E2 · Pilot", duration: 1320, url: `https://jellyfin.mauroner.net/web/#/details?id=${id}`,
      source: { kind: "jellyfin", server: "https://jellyfin.mauroner.net", itemId: id },
    });
    // Nobody looks up a Jellyfin link on the server: it could not read it without a sign-in.
    expect(seen).toEqual([]);
    const plain = await (await post(`/${TOKEN}/actions`, { type: "add", url: `https://jellyfin.mauroner.net/web/#/details?id=${id}` })).json();
    expect(plain.state.queue.at(-1).title).toBe("Jellyfin video");
    const foreign = await post(`/${TOKEN}/actions`, { type: "add", url: `https://media.example:8443/jellyfin/web/#/details?id=${id}`, title: "x" });
    expect(foreign.status).toBe(200);
    expect((await foreign.json()).state.queue.at(-1).source.server).toBe("https://media.example:8443/jellyfin");
    expect(seen).toEqual([]);
    const unsafe = await post(`/${TOKEN}/actions`, { type: "add", url: `https://user:pw@media.example/web/#/details?id=${id}` });
    expect(unsafe.status).toBe(400);
  });

  it("passes buffering and typing with presence, and replies with messages", async () => {
    const { post, statuses, replies } = setup();
    await post("", {});
    const session = "s".repeat(20);
    await post(`/${TOKEN}/presence`, { sessionId: session, name: "Ben", status: { buffering: true, typing: "yes" } });
    expect(statuses.get(session)).toEqual({ buffering: true, typing: false, away: false });
    await post(`/${TOKEN}/presence`, { sessionId: session, name: "Ben", status: { away: true } });
    expect(statuses.get(session)).toEqual({ buffering: false, typing: false, away: true });
    expect((await post(`/${TOKEN}/messages`, { name: "Ben", text: "same", replyTo: 7 })).status).toBe(200);
    expect((await post(`/${TOKEN}/messages`, { name: "Ben", text: "bad", replyTo: -1 })).status).toBe(400);
    expect((await post(`/${TOKEN}/messages`, { name: "Ben", text: "bad", replyTo: "7" })).status).toBe(400);
    expect(replies).toEqual([7]);
  });
});
