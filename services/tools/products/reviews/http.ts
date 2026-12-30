import { createHash, timingSafeEqual } from "node:crypto";
import { readBoundedBody, RequestBodyTooLargeError } from "../../platform/request-body.js";
import { MAX_IMAGE_BYTES, parseReviewRound, REVIEW_STATES, ReviewConflict, ReviewInputError, type ReviewRound, type ReviewState } from "./domain.js";
import { mediaResponse } from "./media-response.js";
import type { ReviewRepository } from "./repository.js";

/** Room for about eight images or two videos at their limit, or thirty ordinary screenshots. */
const MAX_BODY_BYTES = 8 * Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 1024 * 1024;

export type ReviewApi = Readonly<{ reviews: ReviewRepository; agentToken: string | undefined; publicOrigin: string }>;

function reply(status: number, body: unknown, headers?: Record<string, string>) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** `GET` finds rounds by state, project, key or dismissal. An empty project finds rounds without one. `POST` asks for a review. */
export function handleReviews(request: Request, api: ReviewApi) {
  return asAgent(request, api, async () => {
    if (request.method === "POST") {
      const { id, round, replaced } = await api.reviews.ask(parseReviewRound(await readJson(request)));
      return reply(replaced ? 200 : 201, { id, round, replaced, url: `${api.publicOrigin}/reviews/${id}` });
    }
    const query = new URL(request.url).searchParams;
    const state = query.get("state") ?? undefined;
    if (state && !REVIEW_STATES.includes(state as ReviewState)) throw new ReviewInputError(`state must be one of ${REVIEW_STATES.join(", ")}.`);
    const dismissal = query.get("dismissal") ?? undefined;
    if (dismissal !== undefined && dismissal !== "pending" && dismissal !== "delivered") throw new ReviewInputError("dismissal must be pending or delivered.");
    const project = query.has("project") ? query.get("project") || null : undefined, key = query.get("key") ?? undefined;
    const rounds = await api.reviews.find({ ...(state ? { state: state as ReviewState } : {}), ...(project === undefined ? {} : { project }), ...(key ? { key } : {}), ...(dismissal ? { dismissal } : {}) });
    return reply(200, { rounds: rounds.map((round) => agentView(round, api.publicOrigin)) });
  });
}

/** `GET` reads one round, or one of its pictures with `?picture=<item>/<picture>`. `POST` moves it on: delivered, close or cancel. */
export function handleReview(request: Request, id: string, api: ReviewApi) {
  return asAgent(request, api, async () => {
    if (request.method === "POST") {
      const body = await readJson(request) as { action?: unknown; outcomes?: unknown; replies?: unknown } | null;
      if (body?.action === "delivered") await api.reviews.markDelivered(id);
      else if (body?.action === "cancel") await api.reviews.cancel(id);
      else if (body?.action === "close") await api.reviews.finish(id, parseOutcomes(body.outcomes), parseReplies(body.replies));
      else throw new ReviewInputError("action must be delivered, close or cancel.");
    }
    const picture = new URL(request.url).searchParams.get("picture");
    const round = await api.reviews.forAgent(id);
    if (picture !== null) {
      const [itemId = "", pictureId = ""] = picture.split("/");
      // Pictures are part of the answer, so they stay hidden like the rest of a draft.
      const image = round && round.state !== "open" && round.state !== "cancelled" ? await api.reviews.image(id, itemId, pictureId) : undefined;
      return image ? mediaResponse(request, image, { "Cache-Control": "no-store" }) : reply(404, { error: "not_found" });
    }
    return round ? reply(200, agentView(round, api.publicOrigin)) : reply(404, { error: "not_found" });
  });
}

/** Answers in an open or dismissed round are drafts, so agents see neither them nor how many there are. The note on a dismissal is for the agent. */
export function agentView(round: ReviewRound, publicOrigin: string) {
  const { answeredCount, items, note, unread: _unread, revisions: _revisions, ...rest } = round;
  const url = `${publicOrigin}/reviews/${round.id}`;
  if (round.state === "open" || round.state === "cancelled") return { ...rest, url, ...(round.dismissal ? { note } : {}), items: items.map(({ answer: _draft, ...item }) => ({ ...item, pictures: item.pictures.filter((picture) => !picture.own) })) };
  return { ...rest, url, answeredCount, note, items };
}

async function asAgent(request: Request, api: ReviewApi, serve: () => Promise<Response>): Promise<Response> {
  if (!api.agentToken) return reply(503, { error: "reviews_not_configured", message: "REVIEWS_AGENT_TOKEN is not set on the server." });
  if (!sameSecret(request.headers.get("authorization") ?? "", `Bearer ${api.agentToken}`)) return reply(401, { error: "invalid_token" }, { "WWW-Authenticate": "Bearer" });
  try {
    return await serve();
  } catch (error) {
    if (error instanceof ReviewInputError) return reply(400, { error: "invalid_request", message: error.message });
    if (error instanceof ReviewConflict) return reply(409, { error: "conflict", message: error.message });
    if (error instanceof RequestBodyTooLargeError) return reply(413, { error: "request_too_large", message: "The round is too large. Use smaller images or videos, or split it." });
    throw error;
  }
}

function sameSecret(actual: string, expected: string) {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(actual), hash(expected));
}

async function readJson(request: Request): Promise<unknown> {
  const bytes = await readBoundedBody(request, MAX_BODY_BYTES);
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new ReviewInputError("The request body must be JSON."); }
}

function parseReplies(value: unknown): Record<string, Record<string, string>> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReviewInputError("replies must map each item id to its replies by comment id.");
  return Object.fromEntries(Object.entries(value).map(([item, texts]) => [item, parseOutcomes(texts)]));
}

function parseOutcomes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ReviewInputError("outcomes must map each item id to what you did.");
  return Object.fromEntries(Object.entries(value).map(([id, outcome]) => {
    if (typeof outcome !== "string" || !outcome.trim() || outcome.length > 1000) throw new ReviewInputError(`The outcome of ${id} must be 1 to 1000 characters.`);
    return [id, outcome.trim()];
  }));
}
