/**
 * Facts about YouTube videos and playlists, read the way youtube.com's own pages read them. This
 * needs no API key, but YouTube can change or refuse it at any time, so every failure simply means
 * "unknown": the video keeps the title from its link and has no length shown.
 */
export type VideoFacts = { title?: string; duration?: number };
export type PlaylistEntry = { videoId: string; title?: string; duration?: number };
export type Playlist = { title?: string; entries: PlaylistEntry[] };
export type YouTubeLookup = {
  video(videoId: string): Promise<VideoFacts>;
  /** The first page of a playlist, up to about a hundred videos, or null when it can't be read. */
  playlist(listId: string): Promise<Playlist | null>;
};

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Accept-Language": "en",
  "Content-Type": "application/json",
};
const CONTEXT = { client: { clientName: "WEB", clientVersion: "2.20261214.00.00", hl: "en" } };
const TIMEOUT_MS = 5000;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const PLAYLIST_ID = /^[A-Za-z0-9_-]{10,64}$/;

type Json = Record<string, unknown>;
const get = (node: unknown, ...path: string[]): unknown => path.reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Json)[key] : undefined), node);
const text = (value: unknown) => (typeof value === "string" ? value : "");

function findAll(node: unknown, match: (value: Json) => boolean, found: Json[] = []): Json[] {
  if (node && typeof node === "object") {
    if (!Array.isArray(node) && match(node as Json)) found.push(node as Json);
    for (const value of Object.values(node)) findAll(value, match, found);
  }
  return found;
}

/** "1:02:03" or "3:55" in seconds; undefined for anything else, such as "LIVE". */
export function readClock(value: string): number | undefined {
  if (!/^\d{1,3}(?::\d{2}){1,2}$/.test(value.trim())) return undefined;
  return value.trim().split(":").reduce((total, part) => total * 60 + Number(part), 0) || undefined;
}

/** Reads the videos out of a playlist page (`browse` response). */
export function readPlaylist(body: unknown): Playlist {
  const entries = findAll(body, value => get(value, "lockupViewModel", "contentType") === "LOCKUP_CONTENT_TYPE_VIDEO").map(value => {
    const lockup = value.lockupViewModel as Json;
    const videoId = text(lockup.contentId);
    const title = text(get(lockup, "metadata", "lockupMetadataViewModel", "title", "content")) || undefined;
    const badge = findAll(lockup.contentImage, item => typeof get(item, "thumbnailBadgeViewModel", "text") === "string")[0];
    const duration = readClock(text(get(badge, "thumbnailBadgeViewModel", "text")));
    return { videoId, ...(title ? { title } : {}), ...(duration ? { duration } : {}) };
  });
  // Older pages list videos as playlistVideoRenderer instead.
  const older = findAll(body, value => Boolean(get(value, "playlistVideoRenderer", "videoId"))).map(value => {
    const renderer = value.playlistVideoRenderer as Json;
    const title = text(get(renderer, "title", "runs", "0", "text")) || text(get(renderer, "title", "simpleText")) || undefined;
    const duration = Number(text(renderer.lengthSeconds)) || undefined;
    return { videoId: text(renderer.videoId), ...(title ? { title } : {}), ...(duration ? { duration } : {}) };
  });
  const seen = new Set<string>();
  const unique = [...entries, ...older].filter(entry => VIDEO_ID.test(entry.videoId) && !seen.has(entry.videoId) && seen.add(entry.videoId));
  const header = findAll(body, value => Boolean(value.pageHeaderViewModel))[0];
  const title = text(get(header, "pageHeaderViewModel", "title", "dynamicTextViewModel", "text", "content")) || undefined;
  return { ...(title ? { title } : {}), entries: unique };
}

export function createYouTubeLookup(fetcher: typeof fetch = fetch): YouTubeLookup {
  const call = async (endpoint: string, body: Json): Promise<unknown> => {
    const response = await fetcher(`https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST", headers: HEADERS, body: JSON.stringify({ context: CONTEXT, ...body }),
      signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error",
    });
    if (!response.ok) throw new Error(`YouTube answered ${response.status}`);
    return response.json();
  };
  const oembed = async (videoId: string) => {
    const response = await fetcher(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`, { signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!response.ok) return undefined;
    const body = await response.json() as { title?: unknown };
    return typeof body.title === "string" ? body.title : undefined;
  };
  return {
    async video(videoId) {
      if (!VIDEO_ID.test(videoId)) return {};
      // The player page knows the title and length even of videos it won't play here.
      const details = await call("player", { videoId }).then(body => get(body, "videoDetails")).catch(() => undefined);
      const duration = Number(text(get(details, "lengthSeconds"))) || undefined;
      const title = text(get(details, "title")) || await oembed(videoId).catch(() => undefined);
      return { ...(title ? { title } : {}), ...(duration ? { duration } : {}) };
    },
    async playlist(listId) {
      if (!PLAYLIST_ID.test(listId)) return null;
      const body = await call("browse", { browseId: `VL${listId}` }).catch(() => null);
      if (!body) return null;
      const playlist = readPlaylist(body);
      return playlist.entries.length ? playlist : null;
    },
  };
}

/** The playlist a link names, as in youtube.com/playlist?list=…, or null. Watch links stay single videos. */
export function playlistIdOf(input: string): string | null {
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(input.trim()) ? input.trim() : `https://${input.trim()}`); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|music)\./, "");
  if (host !== "youtube.com" || url.pathname !== "/playlist") return null;
  const list = url.searchParams.get("list");
  return list && PLAYLIST_ID.test(list) ? list : null;
}
