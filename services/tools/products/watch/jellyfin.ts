import { useSyncExternalStore } from "react";
import { jellyfinLink } from "./domain.js";
import { jellyfinServer, DEFAULT_JELLYFIN_SERVER } from "./jellyfin-servers.js";

/**
 * Talks to Jellyfin straight from the browser. Each viewer signs in with their own account, and the
 * sign-in stays on their device: the room only stores which item plays, never a token.
 */
export type JellyfinSession = { server: string; userId: string; userName: string; token: string };

const SERVER_KEY = "watch-together:jellyfin-server";

export function preferredServer() {
  return jellyfinServer(storage()?.getItem(SERVER_KEY) ?? "") ?? DEFAULT_JELLYFIN_SERVER;
}

export function saveServer(server: string) {
  storage()?.setItem(SERVER_KEY, server);
}
const SESSION_KEY = "watch-together:jellyfin";
const DEVICE_KEY = "watch-together:jellyfin-device";
const CHANGE_EVENT = "watch-together:jellyfin-change";
const CLIENT = "Watch Together";
const VERSION = "1.0.0";
/** What one viewer may pull from home. Higher-bitrate files are converted down by Jellyfin. */
const MAX_BITRATE = 20_000_000;
const QUALITY_KEY = "watch-together:jellyfin-quality";
export const CONVERSION_RATES = [4, 6, 8, 12, 20] as const;
type ConversionRate = typeof CONVERSION_RATES[number];
const DEFAULT_RATE = 8;

function readRate(): ConversionRate {
  const saved = Number(storage()?.getItem(QUALITY_KEY));
  return CONVERSION_RATES.find(rate => rate === saved) ?? DEFAULT_RATE;
}

const LIMIT_PREFIX = "watch-together:jellyfin-limit:";
const limitKey = (session: JellyfinSession) => LIMIT_PREFIX + session.server + ":" + session.userId;

export function readStreamLimit(session: JellyfinSession | null): ConversionRate | null {
  const saved = session && storage()?.getItem(limitKey(session));
  return CONVERSION_RATES.find(rate => String(rate) === saved) ?? null;
}

export function useStreamLimit(session: JellyfinSession | null) {
  return useSyncExternalStore(subscribe, () => readStreamLimit(session), () => null);
}

export function setStreamLimit(session: JellyfinSession, value: string) {
  if (value === "auto") storage()?.removeItem(limitKey(session));
  else if (CONVERSION_RATES.some(rate => String(rate) === value)) storage()?.setItem(limitKey(session), value);
  else return;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

const TICKS_PER_SECOND = 10_000_000;

export class JellyfinError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "JellyfinError";
    this.status = status;
  }
}

// ── Sign-in, kept per device ────────────────────────────────────────────────────────────────

function storage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

let cachedRaw: string | null | undefined;
let cachedSession: JellyfinSession | null = null;

export function readSession(): JellyfinSession | null {
  const raw = storage()?.getItem(SESSION_KEY) ?? null;
  if (raw === cachedRaw) return cachedSession;
  cachedRaw = raw;
  cachedSession = null;
  if (raw) {
    try {
      const value = JSON.parse(raw) as Partial<JellyfinSession>;
      if (typeof value.server === "string" && jellyfinServer(value.server) === value.server && typeof value.userId === "string" && typeof value.token === "string" && typeof value.userName === "string") {
        cachedSession = { server: value.server, userId: value.userId, userName: value.userName, token: value.token };
      }
    } catch { /* a broken entry counts as signed out */ }
  }
  return cachedSession;
}

function writeSession(session: JellyfinSession | null) {
  const store = storage();
  if (session) store?.setItem(SESSION_KEY, JSON.stringify(session));
  else store?.removeItem(SESSION_KEY);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === SESSION_KEY || event.key?.startsWith(LIMIT_PREFIX) || event.key === null) onChange(); };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => { window.removeEventListener(CHANGE_EVENT, onChange); window.removeEventListener("storage", onStorage); };
}

/** This device's Jellyfin sign-in, updated when it signs in or out, in this tab or another. */
export function useJellyfinSession(): JellyfinSession | null {
  return useSyncExternalStore(subscribe, readSession, () => null);
}

/** Jellyfin lists every device that signed in; a stable id keeps this browser one entry. */
function deviceId(): string {
  const store = storage();
  let id = store?.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID().replaceAll("-", "");
    store?.setItem(DEVICE_KEY, id);
  }
  return id;
}

function deviceName(): string {
  if (typeof navigator === "undefined") return "Browser";
  const agent = navigator.userAgent;
  const device = /iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1) ? "iPad"
    : /iPhone/.test(agent) ? "iPhone" : /Android/.test(agent) ? "Android" : /Mac/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : "Linux";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "Browser";
  return `${browser} on ${device}`;
}

/** Jellyfin's own sign-in header. Quotes would break it, so names never contain any. */
export function authorizationHeader(token?: string, device = deviceName(), id = deviceId()): string {
  const clean = (value: string) => value.replace(/["\\,]/g, "");
  const parts = [`Client="${CLIENT}"`, `Device="${clean(device)}"`, `DeviceId="${clean(id)}"`, `Version="${VERSION}"`];
  if (token) parts.push(`Token="${clean(token)}"`);
  return `MediaBrowser ${parts.join(", ")}`;
}

type CallOptions = { token?: string; method?: string; body?: unknown; signal?: AbortSignal; keepalive?: boolean };

async function call<T>(server: string, path: string, options: CallOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${server}${path}`, {
      method: options.method ?? "GET", redirect: "error", credentials: "omit",
      headers: { Authorization: authorizationHeader(options.token), Accept: "application/json", ...(options.body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.keepalive ? { keepalive: true } : {}),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new JellyfinError("Jellyfin can't be reached right now. Check your connection and try again.");
  }
  if (response.status === 401 && options.token) {
    // The server forgot the sign-in (signed out elsewhere, or the device was removed in Jellyfin).
    if (readSession()?.token === options.token) writeSession(null);
    throw new JellyfinError("Your Jellyfin sign-in ended. Connect again.", 401);
  }
  if (!response.ok) throw new JellyfinError(response.status === 401 ? "Wrong user name or password." : `Jellyfin answered ${response.status}.`, response.status);
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

type AuthenticationResult = { AccessToken?: string; User?: { Id?: string; Name?: string } };

function keep(server: string, result: AuthenticationResult): JellyfinSession {
  if (!result.AccessToken || !result.User?.Id) throw new JellyfinError("Jellyfin didn't confirm the sign-in. Try again.");
  const session = { server, token: result.AccessToken, userId: result.User.Id, userName: result.User.Name ?? "Jellyfin user" };
  writeSession(session);
  return session;
}

export async function signInWithPassword(server: string, username: string, password: string): Promise<JellyfinSession> {
  return keep(server, await call<AuthenticationResult>(server, "/Users/AuthenticateByName", { method: "POST", body: { Username: username, Pw: password } }));
}

export async function quickConnectEnabled(server: string): Promise<boolean> {
  return call<boolean>(server, "/QuickConnect/Enabled").catch(() => false);
}

/** Starts a Quick Connect request. The viewer approves `code` in any signed-in Jellyfin app. */
export async function startQuickConnect(server: string): Promise<{ code: string; secret: string }> {
  const result = await call<{ Code?: string; Secret?: string }>(server, "/QuickConnect/Initiate", { method: "POST" });
  if (!result.Code || !result.Secret) throw new JellyfinError("Jellyfin didn't start Quick Connect.");
  return { code: result.Code, secret: result.Secret };
}

/** Null while the code waits for approval, the session once it was approved. */
export async function finishQuickConnect(server: string, secret: string, signal?: AbortSignal): Promise<JellyfinSession | null> {
  const state = await call<{ Authenticated?: boolean }>(server, `/QuickConnect/Connect?secret=${encodeURIComponent(secret)}`, signal ? { signal } : {});
  if (!state.Authenticated) return null;
  return keep(server, await call<AuthenticationResult>(server, "/Users/AuthenticateWithQuickConnect", { method: "POST", body: { Secret: secret }, ...(signal ? { signal } : {}) }));
}

export async function signOut(session: JellyfinSession): Promise<void> {
  writeSession(null);
  await call(session.server, "/Sessions/Logout", { method: "POST", token: session.token }).catch(() => {});
}

// ── Library ─────────────────────────────────────────────────────────────────────────────────

export type JellyfinItem = {
  Id: string; Name?: string; Type?: string; MediaType?: string;
  SeriesName?: string; SeriesId?: string; SeasonName?: string; ParentIndexNumber?: number; IndexNumber?: number;
  ProductionYear?: number; RunTimeTicks?: number;
  ImageTags?: { Primary?: string }; SeriesPrimaryImageTag?: string;
  UserData?: { PlayedPercentage?: number; Played?: boolean };
};

const PLAYABLE = new Set(["Movie", "Episode", "Video", "MusicVideo"]);
const LIST = "enableUserData=true&imageTypeLimit=1&enableImageTypes=Primary";

export const isPlayable = (item: JellyfinItem) => PLAYABLE.has(item.Type ?? "") || (item.MediaType === "Video" && item.Type !== "Series");
export const isSeries = (item: JellyfinItem) => item.Type === "Series";

export async function searchLibrary(session: JellyfinSession, term: string, signal?: AbortSignal): Promise<JellyfinItem[]> {
  const query = `userId=${session.userId}&searchTerm=${encodeURIComponent(term)}&recursive=true&includeItemTypes=Movie,Series,Episode,Video,MusicVideo&limit=40&${LIST}`;
  return (await call<{ Items?: JellyfinItem[] }>(session.server, `/Items?${query}`, { token: session.token, ...(signal ? { signal } : {}) })).Items ?? [];
}

export async function continueWatching(session: JellyfinSession, signal?: AbortSignal): Promise<JellyfinItem[]> {
  return (await call<{ Items?: JellyfinItem[] }>(session.server, `/UserItems/Resume?userId=${session.userId}&mediaTypes=Video&limit=12&${LIST}`, { token: session.token, ...(signal ? { signal } : {}) })).Items ?? [];
}

export async function recentlyAdded(session: JellyfinSession, signal?: AbortSignal): Promise<JellyfinItem[]> {
  return call<JellyfinItem[]>(session.server, `/Items/Latest?userId=${session.userId}&includeItemTypes=Movie,Episode,Video&limit=16&${LIST}`, { token: session.token, ...(signal ? { signal } : {}) });
}

export async function seriesEpisodes(session: JellyfinSession, seriesId: string, signal?: AbortSignal): Promise<JellyfinItem[]> {
  return (await call<{ Items?: JellyfinItem[] }>(session.server, `/Shows/${encodeURIComponent(seriesId)}/Episodes?userId=${session.userId}&${LIST}`, { token: session.token, ...(signal ? { signal } : {}) })).Items ?? [];
}

export async function libraryItem(session: JellyfinSession, itemId: string): Promise<JellyfinItem> {
  return call<JellyfinItem>(session.server, `/Items/${encodeURIComponent(itemId)}?userId=${session.userId}`, { token: session.token });
}

/** "Show · S1E2 · Episode" for episodes, "Film (2024)" for films. */
export function itemTitle(item: JellyfinItem): string {
  const name = item.Name?.trim() || "Untitled";
  if (item.Type === "Episode") {
    const number = item.ParentIndexNumber !== undefined && item.IndexNumber !== undefined ? `S${item.ParentIndexNumber}E${item.IndexNumber}` : null;
    return [item.SeriesName, number, name].filter(Boolean).join(" · ");
  }
  return item.ProductionYear && item.Type === "Movie" ? `${name} (${item.ProductionYear})` : name;
}

export function itemSeconds(item: JellyfinItem): number | undefined {
  return item.RunTimeTicks ? Math.round(item.RunTimeTicks / TICKS_PER_SECOND) : undefined;
}

/** Posters need no sign-in, so queue rows show them for everyone in the room. */
export function posterUrl(server: string, itemId: string, height: number, tag?: string): string {
  return `${server}/Items/${encodeURIComponent(itemId)}/Images/Primary?fillHeight=${height}&quality=80${tag ? `&tag=${encodeURIComponent(tag)}` : ""}`;
}

export function itemPoster(server: string, item: JellyfinItem, height: number): string | null {
  if (item.ImageTags?.Primary) return posterUrl(server, item.Id, height, item.ImageTags.Primary);
  if (item.SeriesId && item.SeriesPrimaryImageTag) return posterUrl(server, item.SeriesId, height, item.SeriesPrimaryImageTag);
  return null;
}

/** What the room needs to queue an item: its link, and the name only a signed-in viewer can read. */
export function queueEntry(session: JellyfinSession, item: JellyfinItem): { url: string; title: string; duration?: number } {
  const duration = itemSeconds(item);
  return { url: jellyfinLink(session.server, item.Id), title: itemTitle(item), ...(duration ? { duration } : {}) };
}

// ── Playback ────────────────────────────────────────────────────────────────────────────────

type Profile = Record<string, unknown>;

/**
 * What this browser plays, so Jellyfin sends files as they are where it can and converts the rest
 * to H.264 over HLS. `canPlay` is the video element's canPlayType, passed in for tests.
 */
export function deviceProfile(canPlay: (type: string) => boolean): Profile {
  const video = ["h264"];
  if (canPlay('video/mp4; codecs="hvc1.1.6.L93.B0"') || canPlay('video/mp4; codecs="hev1.1.6.L93.B0"')) video.push("hevc");
  if (canPlay('video/mp4; codecs="av01.0.05M.08"')) video.push("av1");
  const audio = ["aac", "mp3"];
  if (canPlay('audio/mp4; codecs="ac-3"')) audio.push("ac3");
  if (canPlay('audio/mp4; codecs="ec-3"')) audio.push("eac3");
  if (canPlay('audio/mp4; codecs="flac"')) audio.push("flac");
  if (canPlay('audio/mp4; codecs="opus"')) audio.push("opus");
  const webm = canPlay('video/webm; codecs="vp9"');
  return {
    Name: CLIENT,
    MaxStreamingBitrate: MAX_BITRATE,
    MaxStaticBitrate: MAX_BITRATE,
    DirectPlayProfiles: [
      { Type: "Video", Container: "mp4,m4v,mov", VideoCodec: video.join(","), AudioCodec: audio.join(",") },
      ...(webm ? [{ Type: "Video", Container: "webm", VideoCodec: "vp8,vp9,av1", AudioCodec: "vorbis,opus" }] : []),
    ],
    TranscodingProfiles: [
      { Type: "Video", Container: "ts", Protocol: "hls", Context: "Streaming", VideoCodec: "h264", AudioCodec: "aac", MaxAudioChannels: "2", MinSegments: 1, BreakOnNonKeyFrames: true },
    ],
    ContainerProfiles: [],
    CodecProfiles: [],
    // Text subtitles arrive as WebVTT files beside the video. Picture subtitles are not shown.
    SubtitleProfiles: [{ Format: "vtt", Method: "External" }],
  };
}

type MediaStream = { Type?: string; Index?: number; DeliveryMethod?: string; DeliveryUrl?: string; DisplayTitle?: string; Language?: string; IsDefault?: boolean; IsForced?: boolean };
type MediaSource = {
  Id?: string; Container?: string; ETag?: string;
  SupportsDirectPlay?: boolean; SupportsDirectStream?: boolean;
  TranscodingUrl?: string; TranscodingSubProtocol?: string;
  MediaStreams?: MediaStream[]; DefaultSubtitleStreamIndex?: number;
};
export type PlaybackInfo = { MediaSources?: MediaSource[]; PlaySessionId?: string; ErrorCode?: string };

export type Subtitle = { src: string; label: string; language?: string; preferred: boolean };
export type JellyfinStream = {
  url: string;
  /** An HLS playlist: Safari plays it natively, other browsers through hls.js. */
  hls: boolean;
  method: "DirectStream" | "Transcode";
  mediaSourceId: string;
  playSessionId: string;
  subtitles: Subtitle[];
};

/** Adds the sign-in to a server path, unless Jellyfin already put it there. */
function signed(server: string, path: string, token: string): string {
  const base = new URL(server);
  const url = new URL(path, server + "/");
  if (url.origin !== base.origin) throw new JellyfinError("Jellyfin returned a stream on another server.");
  if (base.pathname !== "/" && !url.pathname.startsWith(base.pathname + "/")) {
    url.pathname = base.pathname + url.pathname;
  }
  if (!url.searchParams.has("ApiKey") && !url.searchParams.has("api_key")) url.searchParams.set("ApiKey", token);
  return url.href;
}

/** Picks how to play what Jellyfin offered. Pure, so it is tested without a server. */
export function chooseStream(session: JellyfinSession, itemId: string, info: PlaybackInfo, device = deviceId()): JellyfinStream {
  if (info.ErrorCode) {
    throw new JellyfinError(info.ErrorCode === "NotAllowed" ? "Your Jellyfin account may not play this video." : `Jellyfin can't play this video (${info.ErrorCode}).`);
  }
  const sources = info.MediaSources?.filter(source => source.Id) ?? [];
  const source = sources.find(source => source.SupportsDirectPlay)
    ?? sources.find(source => source.SupportsDirectStream)
    ?? sources.find(source => source.TranscodingUrl)
    ?? sources[0];
  if (!source?.Id) throw new JellyfinError("Jellyfin has no playable file for this video.");
  const playSessionId = info.PlaySessionId ?? "";
  const subtitles = (source.MediaStreams ?? [])
    .filter(stream => stream.Type === "Subtitle" && stream.DeliveryMethod === "External" && stream.DeliveryUrl)
    .map(stream => ({
      src: signed(session.server, stream.DeliveryUrl!, session.token),
      label: stream.DisplayTitle || stream.Language || `Subtitles ${stream.Index ?? ""}`.trim(),
      ...(stream.Language ? { language: stream.Language } : {}),
      preferred: stream.Index === source.DefaultSubtitleStreamIndex || Boolean(stream.IsDefault),
    }));
  if (source.SupportsDirectPlay || source.SupportsDirectStream) {
    const container = (source.Container ?? "mp4").split(",")[0]!.trim() || "mp4";
    const query = new URLSearchParams({ static: "true", mediaSourceId: source.Id, deviceId: device, ...(playSessionId ? { playSessionId } : {}), ...(source.ETag ? { tag: source.ETag } : {}), ApiKey: session.token });
    return { url: `${session.server}/Videos/${encodeURIComponent(itemId)}/stream.${encodeURIComponent(container)}?${query}`, hls: false, method: "DirectStream", mediaSourceId: source.Id, playSessionId, subtitles };
  }
  if (source.TranscodingUrl) {
    const url = signed(session.server, source.TranscodingUrl, session.token);
    const hls = source.TranscodingSubProtocol?.toLowerCase() === "hls" || new URL(url).pathname.toLowerCase().endsWith(".m3u8");
    return { url, hls, method: "Transcode", mediaSourceId: source.Id, playSessionId, subtitles };
  }
  throw new JellyfinError("This device can't play this video, and Jellyfin can't convert it.");
}

/**
 * Asks Jellyfin how this device plays the item. `convert` skips the original and asks for a full
 * H.264/AAC conversion, for when the browser claimed it could play the file but then couldn't.
 */
export async function resolveStream(session: JellyfinSession, itemId: string, profile: Profile, signal?: AbortSignal, rate: ConversionRate = readRate(), convert = false, streamLimit: ConversionRate | null = null): Promise<JellyfinStream> {
  const request = (limit: number) => call<PlaybackInfo>(session.server, `/Items/${encodeURIComponent(itemId)}/PlaybackInfo?userId=${session.userId}`, {
    method: "POST", token: session.token, ...(signal ? { signal } : {}),
    body: {
      UserId: session.userId, DeviceProfile: { ...profile, MaxStaticBitrate: limit, MaxStreamingBitrate: limit }, MaxStreamingBitrate: limit, AutoOpenLiveStream: true,
      EnableDirectPlay: !convert, EnableDirectStream: !convert, EnableTranscoding: true, AllowVideoStreamCopy: !convert, AllowAudioStreamCopy: !convert,
    },
  });
  const limit = (streamLimit ?? rate) * 1_000_000;
  if (convert) {
    const stream = chooseStream(session, itemId, await request(limit));
    if (stream.method !== "Transcode") throw new JellyfinError("Jellyfin can't convert this video for this device.");
    return stream;
  }
  // Explicit caps apply to originals too. Auto preserves direct play and the saved conversion rate.
  if (streamLimit !== null) return chooseStream(session, itemId, await request(limit));
  // A low conversion limit on the first request can force a compatible original to transcode.
  // PlaybackInfo negotiates a URL. Only opening it starts the conversion.
  const first = chooseStream(session, itemId, await request(MAX_BITRATE));
  if (first.method !== "Transcode" || limit === MAX_BITRATE) return first;
  return chooseStream(session, itemId, await request(limit));
}

/**
 * Tells Jellyfin what this viewer is watching. That keeps a conversion running while it is needed,
 * ends it when the viewer leaves, and fills in Continue Watching and watched marks.
 */
export function reportPlayback(session: JellyfinSession, itemId: string, stream: JellyfinStream, kind: "start" | "progress" | "stop", seconds: number, paused: boolean): void {
  const path = kind === "start" ? "/Sessions/Playing" : kind === "progress" ? "/Sessions/Playing/Progress" : "/Sessions/Playing/Stopped";
  const body = {
    ItemId: itemId, MediaSourceId: stream.mediaSourceId, PlaySessionId: stream.playSessionId, CanSeek: true,
    PositionTicks: Math.max(0, Math.round(seconds * TICKS_PER_SECOND)), IsPaused: paused,
    PlayMethod: stream.method === "Transcode" ? "Transcode" : "DirectStream",
  };
  void call(session.server, path, { method: "POST", token: session.token, body, keepalive: kind === "stop" }).catch(() => {});
}
