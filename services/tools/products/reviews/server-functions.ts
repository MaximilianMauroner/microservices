import { notFound } from "@tanstack/react-router";
import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import type { ReviewAnswer } from "./domain.js";

function reviews() {
  const runtime = getGlobalStartContext()?.runtime;
  if (!runtime) throw new Error("Reviews runtime is unavailable.");
  return runtime.reviews;
}

/** Only the admin reads and answers reviews, because they hold private project work. */
export const getReviewInbox = createServerFn({ method: "GET" })
  .middleware([requirePlatformSession])
  .handler(() => reviews().inbox());

export const getReviewRound = createServerFn({ method: "GET" })
  .middleware([requirePlatformSession])
  .validator((input: { id: string }) => ({ id: String(input.id) }))
  .handler(async ({ data }) => {
    const round = await reviews().get(data.id);
    if (!round) throw notFound();
    return { round, history: await reviews().history(round) };
  });

export const saveReviewDraft = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; itemId: string; answer: ReviewAnswer }) => ({ roundId: String(input.roundId), itemId: String(input.itemId), answer: input.answer }))
  .handler(({ data }) => reviews().saveDraft(data.roundId, data.itemId, data.answer));

export const sendReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string }) => ({ roundId: String(input.roundId), note: String(input.note ?? "").trim().slice(0, 4000) }))
  .handler(({ data }) => reviews().send(data.roundId, data.note));

/** Ends a round that no agent will finish. */
export const settleReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string }) => ({ roundId: String(input.roundId) }))
  .handler(({ data }) => reviews().end(data.roundId, "max"));
