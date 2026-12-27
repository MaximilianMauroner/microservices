import { readBoundedBody, RequestBodyTooLargeError } from "../../platform/request-body.js";
import { clientAddress, createRateLimit } from "../../platform/security/rate-limit.js";
import { cleanName, MAX_NAME_LENGTH, parseVideoLink, readAction, WatchError, type RoomAction } from "./domain.js";
import { MAX_PAGE_TOKEN_LENGTH, type CommentLookup } from "./comments.js";
import { PUBLIC_STUN, type IceLookup } from "./relay.js";
import { MAX_MESSAGE_LENGTH, MAX_SIGNAL_LENGTH, signalKey, viewerId, type CallState, type RoomSnapshot, type ViewerStatus, type WatchRepository } from "./repository.js";
import { playlistIdOf, type Playlist, type VideoFacts } from "./youtube.js";

export const WATCH_API = "/api/watch/rooms";
export const ROOM_TOKEN = /^[0-9a-f]{48}$/;
const MAX_BODY_BYTES = 16 * 1024;
const SESSION_ID = /^[A-Za-z0-9-]{16,64}$/;
const VIEWER_ID = /^[0-9a-f]{16}$/;
/** Setting up one call connection takes a burst of small messages, so calls get their own allowance. */
const SIGNALS_PER_MINUTE = 900;

function callState(value: unknown): CallState | null {
  if (typeof value !== "object" || value === null) return null;
  const { audio, video } = value as Record<string, unknown>;
  return { audio: audio === true, video: video === true };
}
function viewerStatus(value: unknown): ViewerStatus {
  if (typeof value !== "object" || value === null) return {};
  const { buffering, typing, away } = value as Record<string, unknown>;
  return { buffering: buffering === true, typing: typing === true, away: away === true };
}
function sessionOf(body: Record<string, unknown>): string {
  const sessionId = body.sessionId;
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new WatchError("INVALID_ACTION", "Invalid viewer session.");
  return sessionId;
}

function viewerName(value: unknown): string {
  const name = cleanName(value);
  if (!name) throw new WatchError("INVALID_ACTION", `Use a name with 1 to ${MAX_NAME_LENGTH} characters.`);
  return name;
}
const ROOMS_PER_HOUR = 30;
const COMMENT_PAGES_PER_MINUTE = 30;
const ICE_REQUESTS_PER_MINUTE = 30;
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const PAGE_TOKEN = /^[A-Za-z0-9_%=-]+$/;
const ACTIONS_PER_MINUTE = 240;

export type RoomChanges = {
  subscribe(token: string, signal?: AbortSignal): { ready: Promise<void>; promise: Promise<void>; cancel(): void };
};

/** Finds a display title, and the length where known, for a link. Undefined when nothing is known. */
export type TitleLookup = (url: string) => Promise<string | VideoFacts | undefined>;
/** Reads a YouTube playlist, or null when it can't be read. */
export type PlaylistLookup = (listId: string) => Promise<Playlist | null>;
/** Checks whether the caller has an active signed-in session. */
export type SessionCheck = (request: Request) => Promise<boolean>;
/** Room creation fails with a retryable error if the session check takes longer than this. */
export const SESSION_CHECK_TIMEOUT_MS = 8000;

async function checkSession(hasSession: SessionCheck, request: Request): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lookup = Promise.resolve().then(() => hasSession(request)).then(Boolean);
  lookup.catch(() => {});
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Session check timed out.")), SESSION_CHECK_TIMEOUT_MS);
    });
    return await Promise.race([lookup, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Every room operation needs only the capability link. Changes must come from this site. */
export function createWatchHandler(repository: WatchRepository, changes: RoomChanges, publicOrigin: string, lookupTitle: TitleLookup = async () => undefined, lookupComments: CommentLookup = async () => null, lookupIce: IceLookup = async () => [], lookupPlaylist: PlaylistLookup = async () => null, hasSession: SessionCheck = async () => false) {
  const allowComments = createRateLimit({ limit: COMMENT_PAGES_PER_MINUTE, windowMs: 60 * 1000 });
  const allowIce = createRateLimit({ limit: ICE_REQUESTS_PER_MINUTE, windowMs: 60 * 1000 });
  const allowCreate = createRateLimit({ limit: ROOMS_PER_HOUR, windowMs: 60 * 60 * 1000 });
  const allowAction = createRateLimit({ limit: ACTIONS_PER_MINUTE, windowMs: 60 * 1000 });
  const allowSignal = createRateLimit({ limit: SIGNALS_PER_MINUTE, windowMs: 60 * 1000 });
  // Waiting for messages has its own allowance, so a busy call cannot starve sending them.
  const allowInbox = createRateLimit({ limit: SIGNALS_PER_MINUTE, windowMs: 60 * 1000 });
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      if (!url.pathname.startsWith(WATCH_API)) return unavailable();
      const [token, action, ...rest] = url.pathname.slice(WATCH_API.length).split("/").filter(Boolean);
      if (rest.length) return unavailable();
      if (request.method === "POST") {
        if (request.headers.get("Origin") !== publicOrigin || request.headers.get("Sec-Fetch-Site") === "cross-site") {
          return json({ error: { code: "FORBIDDEN", message: "Use the room's own site to make changes." } }, 403);
        }
        if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
          return json({ error: { code: "INVALID_REQUEST", message: "Send a JSON request." } }, 415);
        }
      }
      if (!token) {
        if (request.method !== "POST") return methodNotAllowed();
        if (!allowCreate(clientAddress(request))) throw new WatchError("RATE_LIMITED", "Too many new rooms from this network. Try again in an hour.");
        let relayAllowed: boolean;
        try {
          relayAllowed = await checkSession(hasSession, request);
        } catch {
          return json({ error: { code: "SERVICE_UNAVAILABLE", message: "The room could not be created." } }, 503);
        }
        return room(await repository.create({ relayAllowed }));
      }
      if (!ROOM_TOKEN.test(token)) return unavailable();
      if (request.method === "GET" && action === undefined) {
        const found = await repository.open(token);
        return found ? room(found) : unavailable();
      }
      // YouTube comments for a video in this room, a page at a time. Only rooms can ask, so this is
      // not an open proxy, and pages are cached so a full room asks YouTube once.
      // The first page is a GET. Later pages are POSTs: each page's token is longer than the last,
      // and after a few hundred comments it no longer fits in a URL.
      if ((request.method === "GET" || request.method === "POST") && action === "comments") {
        if (!allowComments(clientAddress(request))) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = request.method === "POST" ? await readBody(request, MAX_PAGE_TOKEN_LENGTH + 1024) : null;
        const video = body ? (typeof body.video === "string" ? body.video : "") : url.searchParams.get("video") ?? "";
        const page = body ? (typeof body.page === "string" ? body.page : null) : url.searchParams.get("page");
        if (!YOUTUBE_VIDEO_ID.test(video)) throw new WatchError("INVALID_ACTION", "Invalid video.");
        if (page !== null && (page.length > MAX_PAGE_TOKEN_LENGTH || !PAGE_TOKEN.test(page))) throw new WatchError("INVALID_ACTION", "Invalid comments page.");
        if (!await repository.open(token)) return unavailable();
        const found = await lookupComments(video, page);
        return json(found ?? { comments: [], next: null, total: null, unavailable: true });
      }
      // ICE servers for this room's callers: public STUN, plus relay access when enabled for the room.
      if (request.method === "GET" && action === "ice") {
        if (!allowIce(clientAddress(request))) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const found = await repository.open(token);
        if (!found) return unavailable();
        if (!found.relayAllowed) return json({ iceServers: [PUBLIC_STUN] });
        const answer = await lookupIce();
        return json(Array.isArray(answer) ? { iceServers: answer } : answer);
      }
      if (request.method === "GET" && action === "updates") {
        const version = Number(url.searchParams.get("version"));
        if (!url.searchParams.has("version") || !Number.isSafeInteger(version) || version < 0) throw new WatchError("INVALID_ACTION", "Invalid room version.");
        const subscription = changes.subscribe(token, request.signal);
        try {
          await subscription.ready;
          const current = await repository.open(token);
          if (!current) return unavailable();
          if (current.version !== version) return room(current);
          await subscription.promise;
          if (request.signal.aborted) return new Response(null, { status: 499 });
          const latest = await repository.open(token);
          return latest ? room(latest) : unavailable();
        } finally {
          subscription.cancel();
        }
      }
      if (request.method === "POST" && (action === "presence" || action === "leave")) {
        if (!allowAction(`${clientAddress(request)}:${token}`)) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = await readBody(request);
        const sessionId = sessionOf(body);
        if (action === "leave") await repository.leave(token, sessionId);
        else await repository.touch(token, sessionId, viewerName(body.name), callState(body.call), viewerStatus(body.status));
        return json(null);
      }
      if (request.method === "POST" && action === "signal") {
        if (!allowSignal(`${clientAddress(request)}:${token}`)) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = await readBody(request);
        const sessionId = sessionOf(body);
        if (typeof body.to !== "string" || !VIEWER_ID.test(body.to)) throw new WatchError("INVALID_ACTION", "Invalid call recipient.");
        if (typeof body.body !== "string" || !body.body || body.body.length > MAX_SIGNAL_LENGTH) throw new WatchError("INVALID_ACTION", "Invalid call message.");
        await repository.signal(token, sessionId, body.to, body.body);
        return json(null);
      }
      // Waits for call setup messages addressed to this viewer, like the room's own update wait.
      if (request.method === "POST" && action === "inbox") {
        if (!allowInbox(`${clientAddress(request)}:${token}`)) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = await readBody(request);
        const sessionId = sessionOf(body);
        const ack = body.ack ?? [];
        if (!Array.isArray(ack) || ack.length > 200 || !ack.every(id => Number.isSafeInteger(id) && (id as number) > 0)) {
          throw new WatchError("INVALID_ACTION", "Invalid inbox acknowledgement.");
        }
        const subscription = changes.subscribe(signalKey(token, viewerId(sessionId)), request.signal);
        try {
          await subscription.ready;
          const waiting = await repository.signals(token, sessionId, ack as number[]);
          if (waiting.length) return json({ signals: waiting });
          await subscription.promise;
          if (request.signal.aborted) return new Response(null, { status: 499 });
          return json({ signals: await repository.signals(token, sessionId, []) });
        } finally {
          subscription.cancel();
        }
      }
      if (request.method === "POST" && action === "messages") {
        if (!allowAction(`${clientAddress(request)}:${token}`)) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = await readBody(request);
        const text = typeof body.text === "string" ? body.text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim() : "";
        if (!text || [...text].length > MAX_MESSAGE_LENGTH) throw new WatchError("INVALID_ACTION", `Messages hold 1 to ${MAX_MESSAGE_LENGTH} characters.`);
        const replyTo = body.replyTo === undefined || body.replyTo === null ? null : body.replyTo;
        if (replyTo !== null && !(Number.isSafeInteger(replyTo) && (replyTo as number) > 0)) throw new WatchError("INVALID_ACTION", "Invalid reply.");
        return room(await repository.say(token, viewerName(body.name), text, replyTo as number | null));
      }
      if (request.method === "POST" && action === "actions") {
        if (!allowAction(`${clientAddress(request)}:${token}`)) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = await readBody(request);
        let roomAction: RoomAction = readAction(body);
        if (roomAction.type === "add") {
          // A playlist link queues the whole playlist, with the titles and lengths YouTube lists.
          const list = playlistIdOf(roomAction.url);
          if (list) {
            const playlist = await lookupPlaylist(list).catch(() => null);
            if (!playlist) throw new WatchError("INVALID_LINK", "That playlist could not be read. Private playlists and mixes don't work.");
            roomAction = {
              type: "addMany", ...(roomAction.playNext ? { playNext: true } : {}),
              items: playlist.entries.map(entry => ({ url: `https://www.youtube.com/watch?v=${entry.videoId}`, ...(entry.title ? { title: entry.title } : {}), ...(entry.duration ? { duration: entry.duration } : {}) })),
            };
          } else {
            const { title: sentTitle, duration: sentDuration, ...link } = roomAction;
            const parsed = parseVideoLink(link.url);
            if (parsed.source.kind === "jellyfin") {
              // Only a signed-in viewer can read a Jellyfin video's name, so theirs is the one there is.
              roomAction = { ...link, ...(sentTitle?.trim() ? { title: sentTitle } : {}), ...(sentDuration ? { duration: sentDuration } : {}) };
            } else {
              const facts = await lookupTitle(parsed.url).catch(() => undefined);
              const known = typeof facts === "string" ? { title: facts } : facts ?? {};
              roomAction = { ...link, ...(known.title ? { title: known.title } : {}), ...(known.duration ? { duration: known.duration } : {}) };
            }
          }
        }
        return room(await repository.act(token, roomAction, cleanName(body.by)));
      }
      return methodNotAllowed();
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 499 });
      if (error instanceof WatchError) {
        const status = error.code === "ROOM_UNAVAILABLE" ? 404 : error.code === "RATE_LIMITED" ? 429 : 400;
        return json({ error: { code: error.code, message: error.message } }, status);
      }
      console.error(JSON.stringify({ event: "watch.request_failed", errorType: error instanceof Error ? error.name : "UnknownError" }));
      return json({ error: { code: "SERVICE_UNAVAILABLE", message: "The room is temporarily unavailable. Your browser will retry." } }, 503);
    }
  };
}

function room(snapshot: RoomSnapshot) {
  const { relayAllowed: _, ...wire } = snapshot;
  return json({ ...wire, serverNow: Date.now() });
}
function unavailable() { return json({ error: { code: "ROOM_UNAVAILABLE", message: "This room does not exist or has expired." } }, 404); }
function methodNotAllowed() { return json({ error: { code: "METHOD_NOT_ALLOWED", message: "This operation is unavailable." } }, 405); }

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff",
  } });
}

async function readBody(request: Request, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  let bytes: Uint8Array | undefined;
  try { bytes = await readBoundedBody(request, limit); } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw new WatchError("INVALID_ACTION", "The request is too large.");
    throw error;
  }
  if (!bytes) throw new WatchError("INVALID_ACTION", "A JSON body is required.");
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new WatchError("INVALID_ACTION", "The request is not valid JSON."); }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new WatchError("INVALID_ACTION", "The request must be a JSON object.");
  return value as Record<string, unknown>;
}
