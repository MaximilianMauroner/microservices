import { notFound } from "@tanstack/react-router";
import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import { parseOwnImage, ReviewAnswersChanged, ReviewConflict, ReviewInputError, type DraftWrite, type ReviewAnswer, type SavedDraft, type SavedDrafts } from "./domain.js";
import type { SaveReply } from "./drafts.js";

function reviews() {
  const runtime = getGlobalStartContext()?.runtime;
  if (!runtime) throw new Error("Reviews runtime is unavailable.");
  return runtime.reviews;
}

/**
 * The page shows a conflict with both versions, so it gets the saved one as a result. An error would only carry its message.
 * A refusal is a result too: after an error, the page has to assume that the draft may have been saved.
 */
async function reply(save: () => Promise<SavedDraft>): Promise<SaveReply> {
  try { return { saved: await save() }; }
  catch (error) {
    if (error instanceof ReviewAnswersChanged) return { conflict: error.saved };
    if (error instanceof ReviewInputError || error instanceof ReviewConflict) return { refused: error.message };
    throw error;
  }
}

function parseWrite(value: DraftWrite | undefined): DraftWrite | undefined {
  return value && { id: String(value.id), base: String(value.base) };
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

/** A page from before drafts had revisions sends no `write`. It may only fill in what nobody has written yet, and gets an error otherwise, because it cannot show a conflict. */
export const saveReviewDraft = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; itemId: string; answer: ReviewAnswer; write?: DraftWrite }) => ({ roundId: String(input.roundId), itemId: String(input.itemId), answer: input.answer, write: parseWrite(input.write) }))
  .handler(async ({ data }): Promise<SaveReply> => {
    const save = () => reviews().saveDraft(data.roundId, data.itemId, data.answer, data.write ?? "old page");
    return data.write ? reply(save) : { saved: await save() };
  });

export const saveReviewNote = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; write: DraftWrite }) => ({ roundId: String(input.roundId), note: parseNote(input.note), write: parseWrite(input.write) }))
  .handler(({ data }) => reply(() => reviews().saveNote(data.roundId, data.note, data.write ?? "old page")));

export const addReviewPicture = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: FormData) => {
    const file = input instanceof FormData ? input.get("file") : undefined;
    if (!(file instanceof File)) throw new Error("Choose a picture.");
    return { roundId: String(input.get("roundId")), itemId: String(input.get("itemId")), file };
  })
  .handler(async ({ data }) => ({ id: await reviews().addPicture(data.roundId, data.itemId, parseOwnImage(new Uint8Array(await data.file.arrayBuffer()))) }));

/** `noteIsDraft` comes from a page that saves its note as a draft and can show a conflict. */
export const sendReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; answers: Readonly<Record<string, ReviewAnswer>>; noteIsDraft?: boolean }) => ({ roundId: String(input.roundId), note: parseNote(input.note), answers: input.answers, noteIsDraft: input.noteIsDraft === true }))
  .handler(async ({ data }): Promise<Readonly<{ conflict?: SavedDrafts }>> => {
    try { await reviews().send(data.roundId, data.note, data.answers ?? {}, data.noteIsDraft); return {}; }
    catch (error) { if (data.noteIsDraft && error instanceof ReviewAnswersChanged) return { conflict: error.saved }; throw error; }
  });

/** `until` is when a snoozed round comes back, and `id` names this snooze for its Undo. Only a page from before notes were drafts sends a `note`. */
export const postponeReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note?: string; later: boolean; until?: string; id?: string }) => ({ roundId: String(input.roundId), note: input.note === undefined ? undefined : parseNote(input.note), later: input.later === true, until: parseUntil(input.until), id: input.id === undefined ? undefined : String(input.id) }))
  .handler(({ data }) => reviews().postpone(data.roundId, data.later, data.note, data.until, data.id));

/** Takes back the snooze with this `id`, and no later one. */
export const undoSnooze = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; id: string }) => ({ roundId: String(input.roundId), id: String(input.id) }))
  .handler(({ data }) => reviews().undoSnooze(data.roundId, data.id));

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
  .validator((input: { roundId: string; note?: string }) => ({ roundId: String(input.roundId), note: input.note === undefined ? undefined : parseNote(input.note) }))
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
