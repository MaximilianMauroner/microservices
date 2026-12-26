import { ROUND, type ActionReply, type ReviewRound, type RoundAction } from "./domain.js";
import { resolveReviewAction } from "./server-functions.js";

const ASK_AGAIN_MS = 2000;

/** The reply was lost, and another tab or device did something before the page could ask. So it can have happened or not. */
export class Unclear extends Error {}

/** The title of an error message. It only says that something failed when that is known. */
export const failedOr = (failure: string, error: unknown) => error instanceof Unclear ? "This review changed in another tab or on another device" : failure;

/**
 * Does something with a whole round, after the last action that this page has seen. Without a reply it can have happened or not,
 * so this calls `onUnknown` and asks the server until that is known. It never says that something failed while nobody knows.
 */
export async function act(roundId: string, base: string, run: (action: RoundAction) => Promise<ActionReply>, onUnknown: () => void): Promise<Readonly<{ id: string; reply: ActionReply }>> {
  const action = { id: crypto.randomUUID(), base };
  /** The reply can take long, and that counts as time since the action. */
  const known = async (request: Promise<ActionReply>) => {
    const asked = performance.now(), reply = await request;
    if (!reply) throw new Error("Not a reply of this version of the server.");
    return { id: action.id, reply: "done" in reply ? { done: { agoMs: reply.done.agoMs + performance.now() - asked } } : reply };
  };
  try { return await known(run(action)); } catch { onUnknown(); }
  for (;;) {
    try { return await known(resolveReviewAction({ data: { roundId, action } })); }
    catch { await new Promise((next) => setTimeout(next, ASK_AGAIN_MS)); }
  }
}

export const lastAction = (round: ReviewRound) => round.revisions?.[ROUND] ?? "";
