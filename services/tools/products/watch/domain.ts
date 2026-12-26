import { jellyfinServer } from "./jellyfin-servers.js";
/** Shared playback state of one Watch Together room. Every viewer's player follows it. */
export type VideoSource =
  | { kind: "youtube"; videoId: string }
  | { kind: "file"; url: string }
  /** A video in a Jellyfin library. Every viewer streams it with their own Jellyfin sign-in. */
  | { kind: "jellyfin"; server: string; itemId: string };

export type QueueItem = {
  id: string; url: string; title: string; addedAt: number; source: VideoSource; addedBy?: string;
  /** Length in seconds, when the server could look it up. */
  duration?: number;
  /** Names of the viewers who want this one next. More votes move it up the queue. */
  votes?: string[];
};

export type Playback = {
  /** The queue item on screen, or null when nothing is loaded. */
  itemId: string | null;
  playing: boolean;
  /**
   * Position in seconds at `updatedAt`. While playing, the position advances with the clock after
   * `updatedAt`. A start or resume sets `updatedAt` slightly ahead, so every player can buffer first.
   */
  position: number;
  updatedAt: number;
  /** Shared playback speed, such as 2 while someone holds the video. Absent means 1. */
  rate?: number;
  /**
   * Set while the room paused by itself because this viewer's video was buffering. Their player
   * resumes the room once it caught up; anyone may resume it sooner.
   */
  waitingFor?: string;
};

export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** Lead times give every viewer a moment to buffer before playback moves. */
export const START_LEAD_MS = 3000;
export const RESUME_LEAD_MS = 1000;
export const SEEK_LEAD_MS = 1500;
/** After a pause this long, pressing play counts down from three again, as at the start. */
export const LONG_PAUSE_MS = 60_000;

/** The last change, shown to everyone as "Anna paused". */
export type RoomEvent = { by: string | null; text: string; at: number };

/** A video that was on screen earlier: when it left the screen and why. */
export type PlayedItem = { item: QueueItem; at: number; how: "finished" | "skipped" | "removed" | "replaced" };
export const MAX_HISTORY = 50;

/** `history` lists what was played, newest first. Rooms saved before it existed have none. */
export type RoomState = { nowPlaying: QueueItem | null; queue: QueueItem[]; playback: Playback; lastEvent?: RoomEvent; history?: PlayedItem[] };

export type RoomAction =
  /**
   * `title` comes from the server's lookup, never from the browser, except for Jellyfin videos: only
   * a signed-in viewer can read their names. `playNext` puts the video first in the queue.
   */
  | { type: "add"; url: string; title?: string; duration?: number; playNext?: boolean }
  | { type: "remove"; itemId: string }
  | { type: "moveUp"; itemId: string }
  /** Moves a queued video to `to`, its new place counted from 0. */
  | { type: "move"; itemId: string; to: number }
  /** Adds or takes back this viewer's vote for a queued video. */
  | { type: "vote"; itemId: string }
  /** Several videos at once, such as a playlist. Only the server builds it, with looked-up titles. */
  | { type: "addMany"; items: { url: string; title?: string; duration?: number }[]; playNext?: boolean }
  | { type: "clear" }
  /** Puts Up next in a random order. Videos with votes stay first. */
  | { type: "shuffle" }
  | { type: "playNow"; itemId: string }
  /**
   * `itemId` names the video the viewer saw when they pressed the button. A press that reaches the
   * room after it moved on to another video is ignored instead of landing on the new one.
   */
  | { type: "play"; position: number; itemId?: string }
  | { type: "pause"; position: number; itemId?: string }
  | { type: "seek"; position: number; itemId?: string }
  | { type: "rate"; rate: number; position: number; itemId?: string }
  /** The sender's video is buffering: the room pauses until it caught up. */
  | { type: "wait"; position: number; itemId?: string }
  /** Ends a wait started by "wait". A plain pause stays paused. */
  | { type: "resume"; position: number; itemId?: string }
  /**
   * Skip or end of video. `itemId` names the video that finished, so repeated reports advance once.
   * `duration` is how long the reporting viewer's player says the video is.
   */
  | { type: "next"; itemId: string; ended?: boolean; duration?: number };

/** How close to the end the room must be before a viewer's "it ended" counts. */
const END_TOLERANCE_SECONDS = 15;

export const MAX_QUEUE = 100;
export const MAX_URL_LENGTH = 2048;
export const MAX_NAME_LENGTH = 32;
const FILE_EXTENSION = /\.(?:mp4|m4v|webm|mov|ogv|ogg)$/i;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

export class WatchError extends Error {
  readonly code: "INVALID_LINK" | "INVALID_ACTION" | "QUEUE_FULL" | "ROOM_UNAVAILABLE" | "RATE_LIMITED";
  constructor(code: WatchError["code"], message: string) {
    super(message);
    this.name = "WatchError";
    this.code = code;
  }
}

export function emptyRoom(now: number): RoomState {
  return { nowPlaying: null, queue: [], playback: { itemId: null, playing: false, position: 0, updatedAt: now } };
}

/** Accepts YouTube links and direct https links to video files. */
export function parseVideoLink(input: string): { source: VideoSource; url: string; title: string } {
  const text = input.trim();
  if (!text || text.length > MAX_URL_LENGTH) throw new WatchError("INVALID_LINK", "Paste a video link.");
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`); } catch { throw new WatchError("INVALID_LINK", "That is not a valid link."); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new WatchError("INVALID_LINK", "Use an http or https link.");
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|music)\./, "");
  let videoId: string | undefined;
  if (host === "youtu.be") videoId = url.pathname.split("/")[1];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const [, first, second] = url.pathname.split("/");
    videoId = first === "watch" ? url.searchParams.get("v") ?? undefined : ["embed", "shorts", "live", "v"].includes(first ?? "") ? second : undefined;
  }
  if (videoId !== undefined) {
    if (!YOUTUBE_ID.test(videoId)) throw new WatchError("INVALID_LINK", "That YouTube link does not name a video.");
    return { source: { kind: "youtube", videoId }, url: `https://www.youtube.com/watch?v=${videoId}`, title: `YouTube · ${videoId}` };
  }
  if (host === "youtube.com" || host === "youtube-nocookie.com") throw new WatchError("INVALID_LINK", "That YouTube link does not name a video.");
  const jellyfinItem = jellyfinItemOf(url);
  if (jellyfinItem !== undefined) {
    if (url.protocol !== "https:") throw new WatchError("INVALID_LINK", "Jellyfin links must use https.");
    if (!jellyfinItem) throw new WatchError("INVALID_LINK", "That Jellyfin link does not name a video.");
    const server = jellyfinServer(url.origin + url.pathname);
    if (!server || url.username || url.password) throw new WatchError("INVALID_LINK", "Use a Jellyfin link without credentials.");
    return { source: { kind: "jellyfin", server, itemId: jellyfinItem }, url: jellyfinLink(server, jellyfinItem), title: "Jellyfin video" };
  }
  if (url.protocol !== "https:") throw new WatchError("INVALID_LINK", "Video files must use an https link.");
  if (!FILE_EXTENSION.test(url.pathname)) throw new WatchError("INVALID_LINK", "Use a YouTube link or a direct link to an .mp4, .webm, .mov, .m4v or .ogv file.");
  url.hash = "";
  let name = url.pathname.split("/").pop() ?? "";
  try { name = decodeURIComponent(name); } catch { /* keep the encoded name */ }
  name = name.replace(FILE_EXTENSION, "").replace(/\s+/g, " ").trim().slice(0, 200) || url.hostname;
  return { source: { kind: "file", url: url.href }, url: url.href, title: name };
}

const JELLYFIN_ITEM = /^[0-9a-f]{32}$/;

/**
 * The item a Jellyfin web link names, as in `https://jellyfin.example/web/#/details?id=…`. Undefined
 * when the link is not a Jellyfin details page, null when it is one without a valid item.
 */
function jellyfinItemOf(url: URL): string | null | undefined {
  if (!/\/web(?:\/(?:index\.html)?)?$/.test(url.pathname)) return undefined;
  const [route = "", query = ""] = url.hash.replace(/^#!?/, "").split("?");
  if (!/^\/?details$/.test(route)) return undefined;
  const id = new URLSearchParams(query).get("id")?.replaceAll("-", "").toLowerCase() ?? "";
  return JELLYFIN_ITEM.test(id) ? id : null;
}

/** The item's page in Jellyfin's own web app, the canonical link a room stores. */
export function jellyfinLink(server: string, itemId: string): string {
  return `${server}/web/#/details?id=${itemId}`;
}

/** Splits pasted text into links, so several videos can be queued at once. */
export function splitLinks(text: string): string[] {
  return text.split(/\s+/).map(part => part.trim()).filter(Boolean);
}

/** The position a viewer should show at `now`. */
export function positionAt(playback: Playback, now: number): number {
  if (!playback.playing) return playback.position;
  return playback.position + ((playback.rate ?? 1) * Math.max(0, now - playback.updatedAt)) / 1000;
}

export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** The video's own page at a position, so a viewer whose player is stuck can watch it there. */
export function originalLink(item: QueueItem, seconds: number): string {
  if (item.source.kind !== "youtube") return item.url;
  const at = Math.max(0, Math.floor(seconds));
  return `https://www.youtube.com/watch?v=${encodeURIComponent(item.source.videoId)}${at ? `&t=${at}s` : ""}`;
}

/** Normalizes a display name, or returns null when it is unusable. */
export function cleanName(value: unknown): string | null {
  // Control characters (a NUL most of all) cannot be stored and would fail every later save.
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  return name && [...name].length <= MAX_NAME_LENGTH ? name : null;
}

function cleanPosition(position: unknown): number {
  if (typeof position !== "number" || !Number.isFinite(position) || position < 0 || position > 7 * 24 * 3600) throw new WatchError("INVALID_ACTION", "Invalid playback position.");
  return position;
}

/** Puts `item` on screen. The video it replaces moves to the history, marked with `how` it left. */
function selectVideo(state: RoomState, item: QueueItem | null, now: number, how: PlayedItem["how"] = "replaced"): RoomState {
  const previous = state.nowPlaying;
  const history = previous && previous.id !== item?.id
    ? [{ item: previous, at: now, how }, ...(state.history ?? [])].slice(0, MAX_HISTORY)
    : state.history;
  // The first item waits for Play. Skip and remove preserve a pause unless the viewer chose Play now.
  const playing = item !== null && previous !== null && (state.playback.playing || how === "replaced");
  return { ...state, ...(history ? { history } : {}), nowPlaying: item, playback: { itemId: item?.id ?? null, playing, position: 0, updatedAt: playing ? now + START_LEAD_MS : now } };
}

/**
 * Applies one action by `by` (a display name, or null). Returns null when the action changes
 * nothing, so the caller skips the write.
 */
export function applyAction(state: RoomState, action: RoomAction, now: number, newId: () => string, by: string | null = null): RoomState | null {
  // A video that ends on its own is nobody's doing.
  const actor = action.type === "next" && action.ended ? null : by;
  const next = transition(state, action, now, newId, actor);
  if (!next) return null;
  return { ...next.state, lastEvent: { by: actor, text: next.text, at: now } };
}

function transition(state: RoomState, action: RoomAction, now: number, newId: () => string, by: string | null): { state: RoomState; text: string } | null {
  switch (action.type) {
    case "add": {
      if (state.queue.length >= MAX_QUEUE) throw new WatchError("QUEUE_FULL", `The queue holds at most ${MAX_QUEUE} videos.`);
      const item = newItem(action, now, newId, by);
      if (!state.nowPlaying) return { state: selectVideo(state, item, now), text: `added ${item.title}` };
      const queue = action.playNext ? [item, ...state.queue] : [...state.queue, item];
      return { state: { ...state, queue }, text: `${action.playNext ? "queued next" : "added"} ${item.title}` };
    }
    case "addMany": {
      const room = MAX_QUEUE - state.queue.length;
      if (room <= 0) throw new WatchError("QUEUE_FULL", `The queue holds at most ${MAX_QUEUE} videos.`);
      const items = action.items.slice(0, room + (state.nowPlaying ? 0 : 1)).map(entry => newItem(entry, now, newId, by));
      if (!items.length) return null;
      const [first, ...rest] = items;
      const base = state.nowPlaying ? state : selectVideo(state, first!, now);
      const added = state.nowPlaying ? items : rest;
      const queue = action.playNext ? [...added, ...base.queue] : [...base.queue, ...added];
      return { state: { ...base, queue }, text: `added ${items.length === 1 ? items[0]!.title : `${items.length} videos`}` };
    }
    case "move": {
      const index = state.queue.findIndex(item => item.id === action.itemId);
      const to = Math.max(0, Math.min(state.queue.length - 1, Math.floor(action.to)));
      if (index < 0 || index === to) return null;
      const queue = [...state.queue];
      const [moved] = queue.splice(index, 1);
      queue.splice(to, 0, moved!);
      return { state: { ...state, queue }, text: `moved ${moved!.title} to place ${to + 1}` };
    }
    case "shuffle": {
      if (state.queue.length < 2) return null;
      const queue = [...state.queue];
      for (let index = queue.length - 1; index > 0; index--) {
        const other = Math.floor(Math.random() * (index + 1));
        [queue[index], queue[other]] = [queue[other]!, queue[index]!];
      }
      // What people voted for still comes first, most votes first.
      queue.sort((a, b) => (b.votes?.length ?? 0) - (a.votes?.length ?? 0));
      return { state: { ...state, queue }, text: "shuffled Up next" };
    }
    case "vote": {
      if (!by) return null;
      const target = state.queue.find(item => item.id === action.itemId);
      if (!target) return null;
      const had = target.votes?.includes(by) ?? false;
      const votes = had ? (target.votes ?? []).filter(name => name !== by) : [...(target.votes ?? []), by].slice(-50);
      const voted = { ...target, ...(votes.length ? { votes } : {}) };
      if (!votes.length) delete voted.votes;
      // More votes play sooner. Equal votes keep their order, so a manual move still holds among them.
      const queue = state.queue.map(item => (item === target ? voted : item))
        .map((item, index) => ({ item, index }))
        .sort((a, b) => (b.item.votes?.length ?? 0) - (a.item.votes?.length ?? 0) || a.index - b.index)
        .map(entry => entry.item);
      return { state: { ...state, queue }, text: `${had ? "took back a vote for" : "voted for"} ${target.title}` };
    }
    case "remove": {
      if (state.nowPlaying?.id === action.itemId) {
        const [following = null, ...rest] = state.queue;
        return { state: selectVideo({ ...state, queue: rest }, following, now, "removed"), text: `removed ${state.nowPlaying.title}` };
      }
      const removed = state.queue.find(item => item.id === action.itemId);
      if (!removed) return null;
      return { state: { ...state, queue: state.queue.filter(item => item !== removed) }, text: `removed ${removed.title}` };
    }
    case "moveUp": {
      const index = state.queue.findIndex(item => item.id === action.itemId);
      if (index <= 0) return null;
      const queue = [...state.queue];
      [queue[index - 1], queue[index]] = [queue[index]!, queue[index - 1]!];
      return { state: { ...state, queue }, text: `moved ${queue[index - 1]!.title} up` };
    }
    case "clear": {
      if (!state.queue.length) return null;
      return { state: { ...state, queue: [] }, text: `cleared ${state.queue.length === 1 ? "1 video" : `${state.queue.length} videos`} from the queue` };
    }
    case "playNow": {
      const item = state.queue.find(entry => entry.id === action.itemId);
      if (!item) return null;
      return { state: selectVideo({ ...state, queue: state.queue.filter(entry => entry.id !== item.id) }, item, now), text: `started ${item.title}` };
    }
    case "play":
    case "pause":
    case "seek":
    case "wait":
    case "resume": {
      if (!state.nowPlaying || (action.itemId && action.itemId !== state.nowPlaying.id)) return null;
      // A second press of play (two people at once, or a retry) must not restart the lead-in.
      if ((action.type === "play" || action.type === "resume") && state.playback.playing) return null;
      if ((action.type === "pause" || action.type === "wait") && !state.playback.playing) return null;
      // Only a wait ends with "resume", so a buffering player never undoes someone's pause.
      if (action.type === "resume" && !state.playback.waitingFor) return null;
      const position = cleanPosition(action.position);
      const playing = action.type === "seek" ? state.playback.playing : action.type === "play" || action.type === "resume";
      const text = action.type === "seek" ? `jumped to ${formatTime(position)}`
        : action.type === "play" ? "pressed play"
        : action.type === "wait" ? "is catching up, so the room waits"
        : action.type === "resume" ? "caught up" : "paused";
      // After a long pause everyone gets the three-second countdown again.
      const pausedFor = state.playback.playing ? 0 : now - state.playback.updatedAt;
      const lead = !playing ? 0 : action.type === "play" ? (pausedFor >= LONG_PAUSE_MS ? START_LEAD_MS : RESUME_LEAD_MS) : action.type === "resume" ? RESUME_LEAD_MS : SEEK_LEAD_MS;
      const rate = state.playback.rate;
      const playback: Playback = { itemId: state.nowPlaying.id, playing, position, updatedAt: now + lead, ...(rate && rate !== 1 ? { rate } : {}) };
      // A seek during a wait keeps waiting; anything else ends it.
      if (action.type === "wait") playback.waitingFor = by ?? "Someone";
      else if (action.type === "seek" && state.playback.waitingFor) playback.waitingFor = state.playback.waitingFor;
      return { state: { ...state, playback }, text };
    }
    case "rate": {
      if (!state.nowPlaying || !(RATES as readonly number[]).includes(action.rate)) return null;
      if (action.itemId && action.itemId !== state.nowPlaying.id) return null;
      if ((state.playback.rate ?? 1) === action.rate) return null;
      // While the room waits, only the speed changes. Everyone still resumes from the same place, and the wait still ends by itself.
      const waiting = !state.playback.playing && state.playback.waitingFor;
      const position = waiting ? state.playback.position : cleanPosition(action.position);
      const playback: Playback = waiting ? { itemId: state.nowPlaying.id, playing: false, position, updatedAt: state.playback.updatedAt, waitingFor: waiting }
        : { itemId: state.nowPlaying.id, playing: state.playback.playing, position, updatedAt: Math.max(now, state.playback.playing ? state.playback.updatedAt : now) };
      if (action.rate !== 1) playback.rate = action.rate;
      return { state: { ...state, playback }, text: action.rate === 1 ? "went back to normal speed" : `is watching at ${action.rate}×` };
    }
    case "next": {
      if (!state.nowPlaying || state.nowPlaying.id !== action.itemId) return null;
      // "It ended" from a viewer whose view is out of date (a laptop waking up) must not skip a
      // video the room paused or rewound. Only a playing room near the reported end moves on.
      if (action.ended && !state.playback.playing) return null;
      if (action.ended && action.duration && positionAt(state.playback, now) < action.duration - END_TOLERANCE_SECONDS) return null;
      const [following = null, ...rest] = state.queue;
      const text = action.ended
        ? following ? `${state.nowPlaying.title} finished` : "The queue finished"
        : `skipped ${state.nowPlaying.title}`;
      return { state: selectVideo({ ...state, queue: rest }, following, now, action.ended ? "finished" : "skipped"), text };
    }
    default:
      throw new WatchError("INVALID_ACTION", "Unknown room action.");
  }
}

function newItem(entry: { url: string; title?: string; duration?: number }, now: number, newId: () => string, by: string | null): QueueItem {
  const parsed = parseVideoLink(typeof entry.url === "string" ? entry.url : "");
  const title = entry.title?.trim().slice(0, 200) || parsed.title;
  const duration = typeof entry.duration === "number" && Number.isFinite(entry.duration) && entry.duration > 0 && entry.duration < 7 * 24 * 3600 ? Math.round(entry.duration) : undefined;
  return { id: newId(), url: parsed.url, title, addedAt: now, source: parsed.source, ...(by ? { addedBy: by } : {}), ...(duration ? { duration } : {}) };
}

/**
 * Pauses a room nobody is watching any more, at the moment the last viewer was seen. Without this a
 * room left playing runs on by itself, and the next visit finds the video long over.
 */
export function pauseUnwatched(state: RoomState, lastSeen: number, now: number): RoomState | null {
  if (!state.nowPlaying || !state.playback.playing) return null;
  const position = Math.max(0, positionAt(state.playback, Math.max(lastSeen, state.playback.updatedAt)));
  const rate = state.playback.rate;
  return {
    ...state,
    playback: { itemId: state.nowPlaying.id, playing: false, position, updatedAt: now, ...(rate && rate !== 1 ? { rate } : {}) },
    lastEvent: { by: null, text: `Paused at ${formatTime(position)} when everyone left`, at: now },
  };
}

/**
 * The YouTube video a queue item comes from: its own id, or for a file downloaded from YouTube the
 * `[id]` that download tools put at the end of the file name, as in `Episode 14 [U9okKOlpFQY].mp4`.
 */
export function youtubeIdOf(item: QueueItem): string | null {
  if (item.source.kind === "youtube") return item.source.videoId;
  if (item.source.kind === "jellyfin") return null;
  let name = item.title;
  try { name = `${decodeURIComponent(new URL(item.source.url).pathname)} ${item.title}`; } catch { /* keep the title */ }
  const match = name.match(/\[([A-Za-z0-9_-]{11})\](?:\.[a-z0-9]+)?(?:\s|$)/i);
  return match ? match[1]! : null;
}

/**
 * A title for people to read: files downloaded from YouTube end in their video id, as in
 * `Episode 14 [U9okKOlpFQY]`, which matters to the comments but not to the viewers.
 */
export function displayTitle(title: string): string {
  return title.replace(/\s*\[[A-Za-z0-9_-]{11}\]\s*$/, "").trim() || title;
}

/** Reads an untrusted action body. */
export function readAction(body: Record<string, unknown>): RoomAction {
  const id = () => {
    if (typeof body.itemId !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(body.itemId)) throw new WatchError("INVALID_ACTION", "Invalid queue item.");
    return body.itemId;
  };
  switch (body.type) {
    case "add":
      if (typeof body.url !== "string") throw new WatchError("INVALID_LINK", "Paste a video link.");
      // The server keeps a browser's title and length only for Jellyfin videos; see the action type.
      return {
        type: "add", url: body.url, ...(body.playNext === true ? { playNext: true } : {}),
        ...(typeof body.title === "string" ? { title: body.title.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200) } : {}),
        ...(typeof body.duration === "number" && Number.isFinite(body.duration) && body.duration > 0 ? { duration: body.duration } : {}),
      };
    case "remove": case "moveUp": case "playNow": case "vote":
      return { type: body.type, itemId: id() };
    case "move":
      if (typeof body.to !== "number" || !Number.isSafeInteger(body.to) || body.to < 0 || body.to >= MAX_QUEUE) throw new WatchError("INVALID_ACTION", "Invalid queue place.");
      return { type: "move", itemId: id(), to: body.to };
    case "next":
      return {
        type: "next", itemId: id(), ...(body.ended === true ? { ended: true } : {}),
        ...(typeof body.duration === "number" && Number.isFinite(body.duration) && body.duration > 0 ? { duration: body.duration } : {}),
      };
    case "play": case "pause": case "seek": case "wait": case "resume":
      return { type: body.type, position: cleanPosition(body.position), ...(body.itemId === undefined ? {} : { itemId: id() }) };
    case "clear": case "shuffle":
      return { type: body.type };
    case "rate":
      if (typeof body.rate !== "number" || !(RATES as readonly number[]).includes(body.rate)) throw new WatchError("INVALID_ACTION", "Unsupported playback speed.");
      return { type: "rate", rate: body.rate, position: cleanPosition(body.position), ...(body.itemId === undefined ? {} : { itemId: id() }) };
    default:
      throw new WatchError("INVALID_ACTION", "Unknown room action.");
  }
}
