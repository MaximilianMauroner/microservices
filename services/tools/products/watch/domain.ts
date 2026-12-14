/** Shared playback state of one Watch Together room. Every viewer's player follows it. */
export type VideoSource =
  | { kind: "youtube"; videoId: string }
  | { kind: "file"; url: string };

export type QueueItem = { id: string; url: string; title: string; addedAt: number; source: VideoSource };

export type Playback = {
  /** The queue item on screen, or null when nothing is loaded. */
  itemId: string | null;
  playing: boolean;
  /** Position in seconds at `updatedAt`. While playing, the position advances with the clock. */
  position: number;
  updatedAt: number;
};

export type RoomState = { nowPlaying: QueueItem | null; queue: QueueItem[]; playback: Playback };

export type RoomAction =
  /** `title` comes from the server's lookup, never from the browser. */
  | { type: "add"; url: string; title?: string }
  | { type: "remove"; itemId: string }
  | { type: "moveUp"; itemId: string }
  | { type: "playNow"; itemId: string }
  | { type: "play"; position: number }
  | { type: "pause"; position: number }
  | { type: "seek"; position: number }
  /** Skip or end of video. `itemId` names the video that finished, so repeated reports advance once. */
  | { type: "next"; itemId: string };

export const MAX_QUEUE = 100;
export const MAX_URL_LENGTH = 2048;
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
  if (url.protocol !== "https:") throw new WatchError("INVALID_LINK", "Video files must use an https link.");
  if (!FILE_EXTENSION.test(url.pathname)) throw new WatchError("INVALID_LINK", "Use a YouTube link or a direct link to an .mp4, .webm, .mov, .m4v or .ogv file.");
  url.hash = "";
  const name = decodeURIComponent(url.pathname.split("/").pop() ?? "").slice(0, 120) || url.hostname;
  return { source: { kind: "file", url: url.href }, url: url.href, title: name };
}

/** The position a viewer should show at `now`. */
export function positionAt(playback: Playback, now: number): number {
  if (!playback.playing) return playback.position;
  return playback.position + Math.max(0, now - playback.updatedAt) / 1000;
}

function cleanPosition(position: unknown): number {
  if (typeof position !== "number" || !Number.isFinite(position) || position < 0 || position > 7 * 24 * 3600) throw new WatchError("INVALID_ACTION", "Invalid playback position.");
  return position;
}

function start(state: RoomState, item: QueueItem | null, now: number): RoomState {
  return { ...state, nowPlaying: item, playback: { itemId: item?.id ?? null, playing: item !== null, position: 0, updatedAt: now } };
}

/** Applies one action. Returns null when the action changes nothing, so the caller skips the write. */
export function applyAction(state: RoomState, action: RoomAction, now: number, newId: () => string): RoomState | null {
  switch (action.type) {
    case "add": {
      if (state.queue.length >= MAX_QUEUE) throw new WatchError("QUEUE_FULL", `The queue holds at most ${MAX_QUEUE} videos.`);
      const parsed = parseVideoLink(typeof action.url === "string" ? action.url : "");
      const title = action.title?.trim().slice(0, 200) || parsed.title;
      const item: QueueItem = { id: newId(), url: parsed.url, title, addedAt: now, source: parsed.source };
      if (!state.nowPlaying) return start(state, item, now);
      return { ...state, queue: [...state.queue, item] };
    }
    case "remove": {
      if (state.nowPlaying?.id === action.itemId) {
        const [next = null, ...rest] = state.queue;
        return start({ ...state, queue: rest }, next, now);
      }
      const queue = state.queue.filter(item => item.id !== action.itemId);
      return queue.length === state.queue.length ? null : { ...state, queue };
    }
    case "moveUp": {
      const index = state.queue.findIndex(item => item.id === action.itemId);
      if (index <= 0) return null;
      const queue = [...state.queue];
      [queue[index - 1], queue[index]] = [queue[index]!, queue[index - 1]!];
      return { ...state, queue };
    }
    case "playNow": {
      const item = state.queue.find(entry => entry.id === action.itemId);
      if (!item) return null;
      return start({ ...state, queue: state.queue.filter(entry => entry.id !== item.id) }, item, now);
    }
    case "play":
    case "pause":
    case "seek": {
      if (!state.nowPlaying) return null;
      const position = cleanPosition(action.position);
      const playing = action.type === "seek" ? state.playback.playing : action.type === "play";
      return { ...state, playback: { itemId: state.nowPlaying.id, playing, position, updatedAt: now } };
    }
    case "next": {
      if (!state.nowPlaying || state.nowPlaying.id !== action.itemId) return null;
      const [next = null, ...rest] = state.queue;
      return start({ ...state, queue: rest }, next, now);
    }
    default:
      throw new WatchError("INVALID_ACTION", "Unknown room action.");
  }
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
      return { type: "add", url: body.url };
    case "remove": case "moveUp": case "playNow": case "next":
      return { type: body.type, itemId: id() };
    case "play": case "pause": case "seek":
      return { type: body.type, position: cleanPosition(body.position) };
    default:
      throw new WatchError("INVALID_ACTION", "Unknown room action.");
  }
}
