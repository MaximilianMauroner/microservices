import { readBoundedBody, RequestBodyTooLargeError } from "../../platform/request-body.js";
import { clientAddress, createRateLimit } from "../../platform/security/rate-limit.js";
import { cleanName, MAX_NAME_LENGTH, parseVideoLink, readAction, WatchError, type RoomAction } from "./domain.js";
import { MAX_MESSAGE_LENGTH, type RoomSnapshot, type WatchRepository } from "./repository.js";

export const WATCH_API = "/api/watch/rooms";
export const ROOM_TOKEN = /^[0-9a-f]{48}$/;
const MAX_BODY_BYTES = 16 * 1024;
const SESSION_ID = /^[A-Za-z0-9-]{16,64}$/;

function viewerName(value: unknown): string {
  const name = cleanName(value);
  if (!name) throw new WatchError("INVALID_ACTION", `Use a name with 1 to ${MAX_NAME_LENGTH} characters.`);
  return name;
}
const ROOMS_PER_HOUR = 30;
const ACTIONS_PER_MINUTE = 240;

export type RoomChanges = {
  subscribe(token: string, signal?: AbortSignal): { ready: Promise<void>; promise: Promise<void>; cancel(): void };
};

/** Finds a display title for a link, or undefined when none is available. */
export type TitleLookup = (url: string) => Promise<string | undefined>;

/** Every room operation needs only the capability link. Changes must come from this site. */
export function createWatchHandler(repository: WatchRepository, changes: RoomChanges, publicOrigin: string, lookupTitle: TitleLookup = async () => undefined) {
  const allowCreate = createRateLimit({ limit: ROOMS_PER_HOUR, windowMs: 60 * 60 * 1000 });
  const allowAction = createRateLimit({ limit: ACTIONS_PER_MINUTE, windowMs: 60 * 1000 });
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
        return room(await repository.create());
      }
      if (!ROOM_TOKEN.test(token)) return unavailable();
      if (request.method === "GET" && action === undefined) {
        const found = await repository.open(token);
        return found ? room(found) : unavailable();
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
        const sessionId = body.sessionId;
        if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new WatchError("INVALID_ACTION", "Invalid viewer session.");
        if (action === "leave") await repository.leave(token, sessionId);
        else await repository.touch(token, sessionId, viewerName(body.name));
        return json(null);
      }
      if (request.method === "POST" && action === "messages") {
        if (!allowAction(`${clientAddress(request)}:${token}`)) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = await readBody(request);
        const text = typeof body.text === "string" ? body.text.replace(/\r\n?/g, "\n").trim() : "";
        if (!text || [...text].length > MAX_MESSAGE_LENGTH) throw new WatchError("INVALID_ACTION", `Messages hold 1 to ${MAX_MESSAGE_LENGTH} characters.`);
        return room(await repository.say(token, viewerName(body.name), text));
      }
      if (request.method === "POST" && action === "actions") {
        if (!allowAction(`${clientAddress(request)}:${token}`)) throw new WatchError("RATE_LIMITED", "Slow down a little and try again.");
        const body = await readBody(request);
        let roomAction: RoomAction = readAction(body);
        if (roomAction.type === "add") {
          const parsed = parseVideoLink(roomAction.url);
          roomAction = { ...roomAction, title: await lookupTitle(parsed.url).catch(() => undefined) };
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

function room(snapshot: RoomSnapshot) { return json({ ...snapshot, serverNow: Date.now() }); }
function unavailable() { return json({ error: { code: "ROOM_UNAVAILABLE", message: "This room does not exist or has expired." } }, 404); }
function methodNotAllowed() { return json({ error: { code: "METHOD_NOT_ALLOWED", message: "This operation is unavailable." } }, 405); }

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff",
  } });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  let bytes: Uint8Array | undefined;
  try { bytes = await readBoundedBody(request, MAX_BODY_BYTES); } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw new WatchError("INVALID_ACTION", "The request is too large.");
    throw error;
  }
  if (!bytes) throw new WatchError("INVALID_ACTION", "A JSON body is required.");
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new WatchError("INVALID_ACTION", "The request is not valid JSON."); }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new WatchError("INVALID_ACTION", "The request must be a JSON object.");
  return value as Record<string, unknown>;
}
