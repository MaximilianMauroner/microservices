import { describe, expect, it } from "vitest";
import { applyAction, emptyRoom, MAX_QUEUE, parseVideoLink, positionAt, readAction, type RoomState } from "../../../products/watch/domain.js";

const ids = () => { let next = 0; return () => `item-${++next}`; };
function room(...urls: string[]): RoomState {
  const newId = ids();
  return urls.reduce((state, url) => applyAction(state, { type: "add", url }, 1000, newId)!, emptyRoom(0));
}
const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

describe("parseVideoLink", () => {
  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s",
    "youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ?si=abc",
    "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
  ])("reads the YouTube video in %s", (link) => {
    expect(parseVideoLink(link).source).toEqual({ kind: "youtube", videoId: "dQw4w9WgXcQ" });
    expect(parseVideoLink(link).url).toBe(YT);
  });

  it("accepts direct https video files and names them after the file", () => {
    const parsed = parseVideoLink("https://cdn.example.test/films/My%20Trip.mp4?sig=1#t=3");
    expect(parsed.source).toEqual({ kind: "file", url: "https://cdn.example.test/films/My%20Trip.mp4?sig=1" });
    expect(parsed.title).toBe("My Trip.mp4");
  });

  it.each([
    ["", "Paste a video link."],
    ["not a url at all", "not a valid link"],
    ["example.test/page", "Use a YouTube link"],
    ["javascript:alert(1)", "Use an http or https link."],
    ["http://cdn.example.test/a.mp4", "Video files must use an https link."],
    ["https://example.test/page.html", "Use a YouTube link"],
    ["https://www.youtube.com/watch?v=short", "does not name a video"],
    ["https://www.youtube.com/channel/abc", "does not name a video"],
  ])("rejects %j", (link, message) => {
    expect(() => parseVideoLink(link)).toThrow(message);
  });
});

describe("applyAction", () => {
  it("starts the first video and queues the rest", () => {
    const state = room(YT, "https://youtu.be/aaaaaaaaaaa");
    expect(state.nowPlaying?.id).toBe("item-1");
    expect(state.playback).toEqual({ itemId: "item-1", playing: true, position: 0, updatedAt: 1000 });
    expect(state.queue.map(item => item.id)).toEqual(["item-2"]);
  });

  it("keeps a server title and ignores none", () => {
    const state = applyAction(emptyRoom(0), { type: "add", url: YT, title: "  Never Gonna  " }, 5, ids())!;
    expect(state.nowPlaying?.title).toBe("Never Gonna");
  });

  it("advances once when several viewers report the same end", () => {
    const state = room(YT, "https://youtu.be/aaaaaaaaaaa", "https://youtu.be/bbbbbbbbbbb");
    const advanced = applyAction(state, { type: "next", itemId: "item-1" }, 2000, ids())!;
    expect(advanced.nowPlaying?.id).toBe("item-2");
    expect(advanced.playback).toEqual({ itemId: "item-2", playing: true, position: 0, updatedAt: 2000 });
    expect(applyAction(advanced, { type: "next", itemId: "item-1" }, 2001, ids())).toBeNull();
  });

  it("stops when the queue runs out", () => {
    const ended = applyAction(room(YT), { type: "next", itemId: "item-1" }, 2000, ids())!;
    expect(ended.nowPlaying).toBeNull();
    expect(ended.playback.playing).toBe(false);
  });

  it("pauses, plays and seeks at a shared position", () => {
    const state = room(YT);
    const paused = applyAction(state, { type: "pause", position: 12.5 }, 3000, ids())!;
    expect(paused.playback).toEqual({ itemId: "item-1", playing: false, position: 12.5, updatedAt: 3000 });
    const sought = applyAction(paused, { type: "seek", position: 40 }, 4000, ids())!;
    expect(sought.playback.playing).toBe(false);
    const playing = applyAction(sought, { type: "play", position: 40 }, 5000, ids())!;
    expect(positionAt(playing.playback, 7500)).toBe(42.5);
    expect(positionAt(sought.playback, 9999)).toBe(40);
  });

  it("ignores playback changes with nothing loaded", () => {
    expect(applyAction(emptyRoom(0), { type: "play", position: 0 }, 1, ids())).toBeNull();
  });

  it("reorders, plays now and removes queue items", () => {
    const state = room(YT, "https://youtu.be/aaaaaaaaaaa", "https://youtu.be/bbbbbbbbbbb");
    const moved = applyAction(state, { type: "moveUp", itemId: "item-3" }, 1, ids())!;
    expect(moved.queue.map(item => item.id)).toEqual(["item-3", "item-2"]);
    expect(applyAction(moved, { type: "moveUp", itemId: "item-3" }, 1, ids())).toBeNull();
    const jumped = applyAction(moved, { type: "playNow", itemId: "item-2" }, 9, ids())!;
    expect(jumped.nowPlaying?.id).toBe("item-2");
    expect(jumped.queue.map(item => item.id)).toEqual(["item-3"]);
    const removedCurrent = applyAction(jumped, { type: "remove", itemId: "item-2" }, 10, ids())!;
    expect(removedCurrent.nowPlaying?.id).toBe("item-3");
    expect(removedCurrent.queue).toEqual([]);
    expect(applyAction(removedCurrent, { type: "remove", itemId: "missing" }, 11, ids())).toBeNull();
  });

  it("limits the queue", () => {
    const state = room(YT);
    const full = { ...state, queue: Array.from({ length: MAX_QUEUE }, () => state.nowPlaying!) };
    expect(() => applyAction(full, { type: "add", url: YT }, 1, ids())).toThrow("at most");
  });
});

describe("readAction", () => {
  it("drops a browser-supplied title", () => {
    expect(readAction({ type: "add", url: YT, title: "spoofed" })).toEqual({ type: "add", url: YT });
  });

  it.each([
    [{ type: "explode" }],
    [{ type: "next" }],
    [{ type: "next", itemId: "../../x" }],
    [{ type: "seek", position: -1 }],
    [{ type: "seek", position: Number.NaN }],
    [{ type: "play", position: "3" }],
  ])("rejects %j", (body) => {
    expect(() => readAction(body as Record<string, unknown>)).toThrow();
  });
});
