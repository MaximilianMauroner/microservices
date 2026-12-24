import { notFound } from "@tanstack/react-router";
import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import { nextOpenRound, parseOwnImage, type ReviewAnswer } from "./domain.js";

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

export const addReviewPicture = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: FormData) => {
    const file = input instanceof FormData ? input.get("file") : undefined;
    if (!(file instanceof File)) throw new Error("Choose a picture.");
    return { roundId: String(input.get("roundId")), itemId: String(input.get("itemId")), file };
  })
  .handler(async ({ data }) => ({ id: await reviews().addPicture(data.roundId, data.itemId, parseOwnImage(new Uint8Array(await data.file.arrayBuffer()))) }));

/** The round to answer next. What Max did is saved by then, so a failed lookup only means that none opens. */
async function nextRound(after: string) {
  const next = await reviews().inbox().then((rounds) => nextOpenRound(rounds, after), () => undefined);
  return next && { id: next.id, title: next.title };
}

export const sendReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string }) => ({ roundId: String(input.roundId), note: parseNote(input.note) }))
  .handler(async ({ data }) => {
    await reviews().send(data.roundId, data.note);
    return { next: await nextRound(data.roundId) };
  });

export const postponeReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; later: boolean }) => ({ roundId: String(input.roundId), note: parseNote(input.note), later: input.later === true }))
  .handler(async ({ data }) => {
    await reviews().postpone(data.roundId, data.later, data.note);
    return { next: await nextRound(data.roundId) };
  });

/** The page calls this once it shows a report. Loading is not enough, because hovering over a link already loads the round. */
export const markReviewRead = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string }) => ({ roundId: String(input.roundId) }))
  .handler(({ data }) => reviews().markRead(data.roundId));

/** Ends a round that no agent will finish. */
export const settleReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string }) => ({ roundId: String(input.roundId) }))
  .handler(({ data }) => reviews().end(data.roundId, "max"));

function parseNote(value: unknown) {
  return String(value ?? "").trim().slice(0, 4000);
}
