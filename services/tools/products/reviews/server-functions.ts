import { notFound } from "@tanstack/react-router";
import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import { parseOwnImage, ReviewInputError, type ReviewAnswer } from "./domain.js";

function reviews() {
  const runtime = getGlobalStartContext()?.runtime;
  if (!runtime) throw new Error("Reviews runtime is unavailable.");
  return runtime.reviews;
}

/** Only the admin reads and answers reviews, because they hold private project work. */
export const getReviewInbox = createServerFn({ method: "GET" })
  .middleware([requirePlatformSession])
  .handler(() => reviews().inbox());

/** The inbox, and every waiting round complete, because Max answers them all on one page. */
export const getReviewFeed = createServerFn({ method: "GET" })
  .middleware([requirePlatformSession])
  .handler(async () => {
    const [rounds, waiting] = await Promise.all([reviews().inbox(), reviews().waiting()]);
    return { rounds, waiting: await Promise.all(waiting.map(async (round) => ({ round, history: round.round > 1 ? await reviews().history(round) : {} }))) };
  });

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

export const sendReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; answers: Readonly<Record<string, ReviewAnswer>> }) => ({ roundId: String(input.roundId), note: parseNote(input.note), answers: input.answers }))
  .handler(({ data }) => reviews().send(data.roundId, data.note, data.answers ?? {}));

/** `until` is when a snoozed round comes back. */
export const postponeReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; later: boolean; until?: string }) => ({ roundId: String(input.roundId), note: parseNote(input.note), later: input.later === true, until: parseUntil(input.until) }))
  .handler(({ data }) => reviews().postpone(data.roundId, data.later, data.note, data.until));

/** Takes back a Send or a dismissal for a few seconds after it. */
export const undoReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string }) => ({ roundId: String(input.roundId) }))
  .handler(({ data }) => reviews().undo(data.roundId));

/** The page calls this once it shows a report. Loading is not enough, because hovering over a link already loads the round. */
export const markReviewRead = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string }) => ({ roundId: String(input.roundId) }))
  .handler(({ data }) => reviews().markRead(data.roundId));

/** Max does not want to answer this round. */
export const dismissReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string }) => ({ roundId: String(input.roundId), note: parseNote(input.note) }))
  .handler(({ data }) => reviews().dismiss(data.roundId, data.note));

/** Ends a sent round that no agent will finish. */
export const settleReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string }) => ({ roundId: String(input.roundId) }))
  .handler(({ data }) => reviews().settle(data.roundId));

function parseNote(value: unknown) {
  return String(value ?? "").trim().slice(0, 4000);
}

function parseUntil(value: unknown) {
  if (value === undefined) return undefined;
  const until = new Date(String(value));
  if (!(until.getTime() > Date.now())) throw new ReviewInputError("Choose a time in the future.");
  return until;
}
