import { createHash, timingSafeEqual } from "node:crypto";
import { readBoundedBody, RequestBodyTooLargeError } from "../../platform/request-body.js";
import type { FeedCopyBucket } from "./bucket.js";

export type FeedCopyTokens = Readonly<{ write: string; read: string }>;
export type FeedCopyApi = Readonly<{ bucket: FeedCopyBucket; tokens: FeedCopyTokens | undefined; readOnly: boolean }>;

const BASE = "/api/feed-copy", ROOT = "arnulf-feed", STATE = `${ROOT}/state.json`;
const MAX_STATE_BYTES = 2 * 1024 * 1024, MAX_MEDIA_BYTES = 32 * 1024 * 1024, MAX_MEDIA = 200;
/** The answers the app may read from the copy. Anything else, such as private notes, is refused. */
const ANSWERS = ["feed", "value", "edits", "shorts", "weekly", "replies", "brief", "activity"];
/** The app accepts the same media paths. */
const MEDIA = /^\/m\/[mst]\/[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|mp4)$/;
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", mp4: "video/mp4" };

type State = { saved: string; answers: Record<string, unknown>; media: string[] };
class InvalidInput extends Error {}

export async function handleFeedCopy(request: Request, { bucket, tokens, readOnly }: FeedCopyApi): Promise<Response> {
  if (!tokens) return reply(503, { error: "not_configured" });
  const reading = request.method === "GET";
  if (!sameSecret(request.headers.get("authorization") ?? "", `Bearer ${reading ? tokens.read : tokens.write}`)) {
    return reply(401, { error: "invalid_token" }, { "WWW-Authenticate": "Bearer" });
  }
  const path = new URL(request.url).pathname.slice(BASE.length), action = `${request.method} ${path}`;
  try {
    if (reading) return MEDIA.test(path) ? await media(bucket, path) : await answer(bucket, path);
    if (readOnly) return reply(405, { error: "read_only" });
    if (action === "POST /missing") {
      const wanted = mediaList((await readJson(request)).media), stored = new Set(await bucket.list(`${ROOT}/m/`));
      return reply(200, { missing: wanted.filter((one) => !stored.has(ROOT + one)) });
    }
    if (action === "PUT /state") return await replace(bucket, parseState(await readJson(request)));
    if (request.method === "PUT" && MEDIA.test(path)) {
      const body = await readBoundedBody(request, MAX_MEDIA_BYTES);
      if (!body?.length) throw new InvalidInput("The file is empty.");
      await bucket.put(ROOT + path, body, typeOf(path));
      return reply(200, { ok: true });
    }
    return reply(404, { error: "not_found" });
  } catch (error) {
    if (error instanceof InvalidInput) return reply(400, { error: "invalid_input", message: error.message });
    if (error instanceof RequestBodyTooLargeError) return reply(413, { error: "too_large" });
    console.error(JSON.stringify({ event: "feed_copy.failed", errorType: error instanceof Error ? error.name : "UnknownError" }));
    return reply(503, { error: "storage_unavailable" });
  }
}

async function answer(bucket: FeedCopyBucket, path: string) {
  const name = /^\/api\/([a-z]+)$/.exec(path)?.[1];
  if (!name || !ANSWERS.includes(name)) return reply(404, { error: "not_found" });
  const stored = await bucket.get(STATE);
  if (!stored) return reply(404, { error: "no_copy" });
  const { saved, answers } = await new Response(stored.body).json() as State;
  return Object.hasOwn(answers, name) ? reply(200, answers[name], { "X-Feed-Saved": saved }) : reply(404, { error: "not_found" });
}

async function media(bucket: FeedCopyBucket, path: string) {
  const stored = await bucket.get(ROOT + path);
  if (!stored) return reply(404, { error: "not_found" });
  return new Response(stored.body, {
    headers: { "Cache-Control": "private, no-store", "Content-Type": typeOf(path), ...(stored.bytes !== undefined && { "Content-Length": String(stored.bytes) }) }
  });
}

/** The new state is stored before old media goes, so a failure in between only leaves files that the next state deletes. */
async function replace(bucket: FeedCopyBucket, state: State) {
  const stored = await bucket.list(`${ROOT}/m/`), used = new Set(state.media.map((one) => ROOT + one));
  await bucket.put(STATE, new TextEncoder().encode(JSON.stringify(state)), "application/json");
  const unused = stored.filter((key) => !used.has(key));
  if (unused.length) await bucket.remove(unused);
  return reply(200, { ok: true, removed: unused.length });
}

function parseState(input: Record<string, unknown>): State {
  const { saved, answers } = input;
  if (typeof saved !== "string" || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(saved) || Number.isNaN(Date.parse(saved))) throw new InvalidInput("saved must be a UTC time.");
  if (!isRecord(answers) || !isRecord(answers.feed)) throw new InvalidInput("answers must contain the feed.");
  for (const [name, value] of Object.entries(answers)) if (!ANSWERS.includes(name) || !isRecord(value)) throw new InvalidInput(`Unexpected answer: ${name.slice(0, 40)}`);
  return { saved, answers, media: mediaList(input.media) };
}

function mediaList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_MEDIA || !value.every((one) => typeof one === "string" && MEDIA.test(one))) {
    throw new InvalidInput(`media must be a list of at most ${MAX_MEDIA} media paths.`);
  }
  return value as string[];
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const bytes = await readBoundedBody(request, MAX_STATE_BYTES);
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (isRecord(value)) return value;
  } catch { /* Reported below. */ }
  throw new InvalidInput("The body must be a JSON object.");
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function typeOf(path: string) { return TYPES[path.slice(path.lastIndexOf(".") + 1)]!; }
function sameSecret(left: string, right: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}
function reply(status: number, body: unknown, headers?: Record<string, string>) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store", ...headers } });
}
