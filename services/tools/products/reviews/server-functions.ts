import { notFound } from "@tanstack/react-router";
import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import { parseOwnImage, ReviewAnswersChanged, ReviewConflict, ReviewInputError, type ActionReply, type DraftWrite, type ReviewAnswer, type RoundAction, type SavedDrafts } from "./domain.js";
import type { SaveReply } from "./drafts.js";

function reviews() {
  const runtime = getGlobalStartContext()?.runtime;
  if (!runtime) throw new Error("Reviews runtime is unavailable.");
  return runtime.reviews;
}

/** An answer or a dismissal starts the asking thread, once it can no longer be taken back. */
async function answer(run: () => Promise<void>): Promise<void> {
  await run();
  getGlobalStartContext()?.runtime?.reviewDelivery?.check();
}

/**
 * The page shows a conflict with both versions, so it gets the saved one as a result. An error would only carry its message.
 * A refusal is a result too: after an error, the page has to assume that it may have happened.
 */
async function reply<Result>(run: () => Promise<Result>): Promise<Result | Readonly<{ conflict: SavedDrafts }> | Readonly<{ refused: string }>> {
  try { return await run(); }
  catch (error) {
    if (error instanceof ReviewAnswersChanged) return { conflict: error.saved };
    if (error instanceof ReviewInputError || error instanceof ReviewConflict) return { refused: error.message };
    throw error;
  }
}

const act = (run: () => Promise<void>): Promise<ActionReply> => reply(async () => { await run(); return { done: { agoMs: 0 } }; });

/** A page from before revisions cannot say what it has seen, so it changes nothing. It shows this error. */
function parseAction(value: RoundAction | undefined): RoundAction {
  if (!value) throw new ReviewConflict("This page is older than the last update. Copy what you wrote, then reload the page.");
  return { id: String(value.id), base: String(value.base) };
}

const parseWrite = (value: DraftWrite | undefined): DraftWrite => ({ ...parseAction(value), mine: Array.isArray(value?.mine) ? value.mine.map(String) : [] });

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
  .validator((input: { roundId: string; itemId: string; answer: ReviewAnswer; write: DraftWrite }) => ({ roundId: String(input.roundId), itemId: String(input.itemId), answer: input.answer, write: parseWrite(input.write) }))
  .handler(({ data }): Promise<SaveReply> => reply(async () => ({ saved: await reviews().saveDraft(data.roundId, data.itemId, data.answer, data.write) })));

export const saveReviewNote = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; write: DraftWrite }) => ({ roundId: String(input.roundId), note: input.note, write: parseWrite(input.write) }))
  .handler(({ data }): Promise<SaveReply> => reply(async () => ({ saved: await reviews().saveNote(data.roundId, data.note, data.write) })));

export const addReviewPicture = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: FormData) => {
    const file = input instanceof FormData ? input.get("file") : undefined;
    if (!(file instanceof File)) throw new Error("Choose a picture or video.");
    return { roundId: String(input.get("roundId")), itemId: String(input.get("itemId")), file };
  })
  .handler(async ({ data }) => ({ id: await reviews().addPicture(data.roundId, data.itemId, parseOwnImage(new Uint8Array(await data.file.arrayBuffer()))) }));

export const sendReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; answers: Readonly<Record<string, ReviewAnswer>>; action: RoundAction }) => ({ roundId: String(input.roundId), note: input.note, answers: input.answers, action: parseAction(input.action) }))
  .handler(({ data }) => act(() => answer(() => reviews().send(data.roundId, data.note, data.answers ?? {}, data.action))));

/** `until` is when a snoozed round comes back. */
export const postponeReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; later: boolean; until?: string; action: RoundAction }) => ({ roundId: String(input.roundId), later: input.later === true, until: input.until, action: parseAction(input.action) }))
  .handler(({ data }) => act(async () => reviews().postpone(data.roundId, data.later, parseUntil(data.until), data.action)));

/** Takes back the Send, the dismissal or the snooze that is the `base` of `action`. */
export const undoReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; action: RoundAction }) => ({ roundId: String(input.roundId), action: parseAction(input.action) }))
  .handler(({ data }) => act(() => reviews().undo(data.roundId, data.action)));

/** Says whether an action happened that got no reply. */
export const resolveReviewAction = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; action: RoundAction }) => ({ roundId: String(input.roundId), action: parseAction(input.action) }))
  .handler(({ data }): Promise<ActionReply> => reply(async () => {
    const result = await reviews().resolve(data.roundId, data.action);
    if ("agoMs" in result) return { done: result };
    if (!result.last) return { unclear: "The connection was lost, so it is not known whether this happened. Look at the review again." };
    return { ...result, refused: "The connection was lost before it reached the server. Try again." };
  }));

/** The page calls this once it shows a report. Loading is not enough, because hovering over a link already loads the round. */
export const markReviewRead = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string }) => ({ roundId: String(input.roundId) }))
  .handler(({ data }) => reviews().markRead(data.roundId));

/** Max does not want to answer this round. */
export const dismissReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; note: string; action: RoundAction }) => ({ roundId: String(input.roundId), note: input.note, action: parseAction(input.action) }))
  .handler(({ data }) => act(() => answer(() => reviews().dismiss(data.roundId, data.note, data.action))));

/** Ends a sent round that no agent will finish. */
export const settleReview = createServerFn({ method: "POST" })
  .middleware([requirePlatformSession])
  .validator((input: { roundId: string; action: RoundAction }) => ({ roundId: String(input.roundId), action: parseAction(input.action) }))
  .handler(({ data }) => act(() => reviews().settle(data.roundId, data.action)));

function parseUntil(value: unknown) {
  if (value === undefined) return undefined;
  const until = new Date(String(value));
  if (!(until.getTime() > Date.now())) throw new ReviewInputError("Choose a time in the future.");
  return until;
}
