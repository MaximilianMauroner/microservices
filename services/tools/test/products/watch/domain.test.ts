import { describe, expect, it } from "vitest";
import { applyAction, cleanName, emptyRoom, MAX_HISTORY, MAX_QUEUE, originalLink, parseVideoLink, positionAt, readAction, RESUME_LEAD_MS, SEEK_LEAD_MS, splitLinks, START_LEAD_MS, youtubeIdOf, type RoomState } from "../../../products/watch/domain.js";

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
    expect(parsed.title).toBe("My Trip");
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
    expect(state.playback).toEqual({ itemId: "item-1", playing: true, position: 0, updatedAt: 1000 + START_LEAD_MS });
    expect(positionAt(state.playback, 1000 + START_LEAD_MS - 1), "everyone buffers at the start first").toBe(0);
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
    expect(advanced.playback).toEqual({ itemId: "item-2", playing: true, position: 0, updatedAt: 2000 + START_LEAD_MS });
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
    expect(positionAt(playing.playback, 5000 + RESUME_LEAD_MS)).toBe(40);
    expect(positionAt(playing.playback, 7500 + RESUME_LEAD_MS)).toBe(42.5);
    const jumped = applyAction(playing, { type: "seek", position: 90 }, 8000, ids())!;
    expect(jumped.playback).toMatchObject({ playing: true, position: 90, updatedAt: 8000 + SEEK_LEAD_MS });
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

  it("queues a video next when asked", () => {
    const state = room(YT, "https://youtu.be/aaaaaaaaaaa");
    const next = applyAction(state, { type: "add", url: "https://youtu.be/bbbbbbbbbbb", playNext: true }, 5, () => "first", "Anna")!;
    expect(next.queue.map(item => item.id)).toEqual(["first", "item-2"]);
    expect(next.queue[0]!.addedBy).toBe("Anna");
    expect(next.lastEvent).toEqual({ by: "Anna", text: "queued next YouTube · bbbbbbbbbbb", at: 5 });
  });

  it("describes changes and credits nobody for a video that ends on its own", () => {
    const state = room(YT, "https://youtu.be/aaaaaaaaaaa");
    expect(applyAction(state, { type: "seek", position: 83 }, 1, ids(), "Max")!.lastEvent).toEqual({ by: "Max", text: "jumped to 1:23", at: 1 });
    expect(applyAction(state, { type: "pause", position: 3 }, 1, ids(), "Max")!.lastEvent?.text).toBe("paused");
    expect(applyAction(state, { type: "next", itemId: "item-1" }, 1, ids(), "Max")!.lastEvent?.text).toBe("skipped YouTube · dQw4w9WgXcQ");
    expect(applyAction(state, { type: "next", itemId: "item-1", ended: true }, 1, ids(), "Max")!.lastEvent).toEqual({ by: null, text: "YouTube · dQw4w9WgXcQ finished", at: 1 });
  });

  it("shares a playback speed and keeps it across pauses and seeks", () => {
    const state = room(YT);
    const started = 1000 + START_LEAD_MS;
    const fast = applyAction(state, { type: "rate", rate: 2, position: 10 }, started + 10_000, ids(), "Anna")!;
    expect(fast.playback).toMatchObject({ rate: 2, position: 10, playing: true, updatedAt: started + 10_000 });
    expect(positionAt(fast.playback, started + 15_000)).toBe(20);
    expect(fast.lastEvent?.text).toBe("is watching at 2×");
    expect(applyAction(fast, { type: "rate", rate: 2, position: 12 }, 1, ids())).toBeNull();
    const paused = applyAction(fast, { type: "pause", position: 20 }, started + 15_000, ids())!;
    expect(paused.playback.rate).toBe(2);
    const normal = applyAction(paused, { type: "rate", rate: 1, position: 20 }, started + 16_000, ids())!;
    expect(normal.playback.rate).toBeUndefined();
    expect(normal.lastEvent?.text).toBe("went back to normal speed");
    expect(applyAction(state, { type: "rate", rate: 3, position: 1 }, 1, ids())).toBeNull();
    expect(() => readAction({ type: "rate", rate: 16, position: 1 })).toThrow("Unsupported playback speed");
  });

  it("keeps the lead-in when the speed changes before playback starts", () => {
    const state = room(YT);
    const fast = applyAction(state, { type: "rate", rate: 2, position: 0 }, 1500, ids())!;
    expect(fast.playback.updatedAt).toBe(1000 + START_LEAD_MS);
  });

  it("limits the queue", () => {
    const state = room(YT);
    const full = { ...state, queue: Array.from({ length: MAX_QUEUE }, () => state.nowPlaying!) };
    expect(() => applyAction(full, { type: "add", url: YT }, 1, ids())).toThrow("at most");
  });
});

describe("helpers", () => {
  it("splits pasted links on any whitespace", () => {
    expect(splitLinks(" https://youtu.be/a \n\nhttps://youtu.be/b\thttps://x.test/c.mp4 ")).toEqual(["https://youtu.be/a", "https://youtu.be/b", "https://x.test/c.mp4"]);
  });

  it("cleans names", () => {
    expect(cleanName("  Sleepy \n Otter ")).toBe("Sleepy Otter");
    expect(cleanName("")).toBeNull();
    expect(cleanName("x".repeat(33))).toBeNull();
    expect(cleanName(7)).toBeNull();
  });
});

describe("readAction", () => {
  it("keeps play-next and end flags only when they are exactly true", () => {
    expect(readAction({ type: "add", url: YT, playNext: true })).toEqual({ type: "add", url: YT, playNext: true });
    expect(readAction({ type: "add", url: YT, playNext: "yes" })).toEqual({ type: "add", url: YT });
    expect(readAction({ type: "next", itemId: "a-1", ended: true })).toEqual({ type: "next", itemId: "a-1", ended: true });
  });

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

describe("clear", () => {
  it("empties the queue but keeps the current video", () => {
    const newId = (() => { let n = 0; return () => `c-${++n}`; })();
    let state = applyAction(emptyRoom(0), { type: "add", url: "https://youtu.be/dQw4w9WgXcQ" }, 1, newId)!;
    state = applyAction(state, { type: "add", url: "https://youtu.be/aaaaaaaaaaa" }, 2, newId)!;
    state = applyAction(state, { type: "add", url: "https://youtu.be/bbbbbbbbbbb" }, 3, newId)!;
    const cleared = applyAction(state, readAction({ type: "clear" }), 4, newId, "Max")!;
    expect(cleared.queue).toEqual([]);
    expect(cleared.nowPlaying?.id).toBe("c-1");
    expect(cleared.lastEvent?.text).toBe("cleared 2 videos from the queue");
    expect(applyAction(cleared, { type: "clear" }, 5, newId)).toBeNull();
  });
});

describe("originalLink", () => {
  const item = (url: string) => ({ id: "a", addedAt: 0, ...parseVideoLink(url) });
  it("opens YouTube at the given second", () => {
    expect(originalLink(item("https://youtu.be/dQw4w9WgXcQ"), 125.7)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=125s");
    expect(originalLink(item("https://youtu.be/dQw4w9WgXcQ"), 0)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });
  it("opens a file link as it was added", () => {
    expect(originalLink(item("https://example.com/movie.mp4"), 90)).toBe("https://example.com/movie.mp4");
  });
});

describe("history", () => {
  const A = "https://cdn.example.test/a.mp4";
  const B = "https://cdn.example.test/b.mp4";
  const C = "https://cdn.example.test/c.mp4";

  it("records each video that leaves the screen, newest first, with how it left", () => {
    let state = room(A, B, C);
    state = applyAction(state, { type: "next", itemId: "item-1", ended: true }, 2000, ids())!;
    state = applyAction(state, { type: "next", itemId: "item-2" }, 3000, ids())!;
    state = applyAction(state, { type: "remove", itemId: "item-3" }, 4000, ids())!;
    expect(state.nowPlaying).toBeNull();
    expect(state.history?.map(entry => [entry.item.title, entry.how, entry.at])).toEqual([
      ["c", "removed", 4000],
      ["b", "skipped", 3000],
      ["a", "finished", 2000],
    ]);
  });

  it("marks a video cut short by play now as replaced", () => {
    const state = applyAction(room(A, B), { type: "playNow", itemId: "item-2" }, 2000, ids())!;
    expect(state.history).toEqual([{ item: expect.objectContaining({ id: "item-1" }), at: 2000, how: "replaced" }]);
  });

  it("leaves the history alone for queue edits and playback changes", () => {
    const state = room(A, B);
    const paused = applyAction(state, { type: "pause", position: 3 }, 2000, ids())!;
    expect(paused.history).toBeUndefined();
  });

  it("keeps only the most recent videos", () => {
    const newId = ids();
    let state = emptyRoom(0);
    for (let index = 0; index < MAX_HISTORY + 5; index++) {
      state = applyAction(state, { type: "add", url: `https://cdn.example.test/${index}.mp4` }, 1000, newId)!;
      state = applyAction(state, { type: "next", itemId: state.nowPlaying!.id, ended: true }, 2000 + index, newId)!;
    }
    expect(state.history).toHaveLength(MAX_HISTORY);
    expect(state.history?.[0]?.item.title).toBe(`${MAX_HISTORY + 4}`);
  });
});

describe("stale actions", () => {
  it("ignores a press meant for a video that is no longer on screen", () => {
    const state = room(YT, "https://cdn.example.test/b.mp4");
    const moved = applyAction(state, { type: "next", itemId: "item-1" }, 2000, ids())!;
    expect(applyAction(moved, { type: "seek", position: 2400, itemId: "item-1" }, 3000, ids())).toBeNull();
    expect(applyAction(moved, { type: "pause", position: 2400, itemId: "item-1" }, 3000, ids())).toBeNull();
    expect(applyAction(moved, { type: "rate", rate: 2, position: 2400, itemId: "item-1" }, 3000, ids())).toBeNull();
    expect(applyAction(moved, { type: "seek", position: 5, itemId: "item-2" }, 3000, ids())!.playback.position).toBe(5);
  });

  it("does not restart the lead-in when play is pressed twice", () => {
    const state = room(YT);
    expect(state.playback.playing).toBe(true);
    expect(applyAction(state, { type: "play", position: 3 }, 5000, ids())).toBeNull();
    const paused = applyAction(state, { type: "pause", position: 3 }, 5000, ids())!;
    expect(applyAction(paused, { type: "pause", position: 3 }, 5001, ids())).toBeNull();
  });

  it("lets an out-of-date viewer end a video only while the room plays near its end", () => {
    const state = room(YT, YT);
    const paused = applyAction(state, { type: "pause", position: 30 }, 5000, ids())!;
    expect(applyAction(paused, { type: "next", itemId: "item-1", ended: true, duration: 600 }, 6000, ids())).toBeNull();
    const rewound = applyAction(state, { type: "seek", position: 10 }, 5000, ids())!;
    expect(applyAction(rewound, { type: "next", itemId: "item-1", ended: true, duration: 600 }, 6000, ids())).toBeNull();
    const nearEnd = applyAction(state, { type: "seek", position: 595 }, 5000, ids())!;
    expect(applyAction(nearEnd, { type: "next", itemId: "item-1", ended: true, duration: 600 }, 7000, ids())!.nowPlaying?.id).toBe("item-2");
    // A plain skip still works from anywhere.
    expect(applyAction(paused, { type: "next", itemId: "item-1" }, 6000, ids())!.nowPlaying?.id).toBe("item-2");
  });

  it("reads the video id on playback presses and the duration on end reports", () => {
    expect(readAction({ type: "seek", position: 4, itemId: "a-1" })).toEqual({ type: "seek", position: 4, itemId: "a-1" });
    expect(readAction({ type: "next", itemId: "a-1", ended: true, duration: 61.5 })).toEqual({ type: "next", itemId: "a-1", ended: true, duration: 61.5 });
    expect(() => readAction({ type: "pause", position: 4, itemId: "../x" })).toThrow();
  });

  it("strips control characters from names", () => {
    expect(cleanName("Max\u0000\u0007")).toBe("Max");
  });
});

describe("youtubeIdOf", () => {
  it("reads the id of YouTube items and of files named after a YouTube video", () => {
    const [youtube] = [parseVideoLink(YT)];
    expect(youtubeIdOf({ id: "a", url: youtube.url, title: youtube.title, source: youtube.source, addedAt: 0 })).toBe("dQw4w9WgXcQ");
    const file = parseVideoLink("https://tools.example.test/files/x/Folge%2014%20%EF%BD%9C%20MANHUNT%20%5BU9okKOlpFQY%5D.mp4");
    expect(youtubeIdOf({ id: "b", url: file.url, title: file.title, source: file.source, addedAt: 0 })).toBe("U9okKOlpFQY");
    const plain = parseVideoLink("https://tools.example.test/files/x/holiday.mp4");
    expect(youtubeIdOf({ id: "c", url: plain.url, title: plain.title, source: plain.source, addedAt: 0 })).toBeNull();
  });
});
