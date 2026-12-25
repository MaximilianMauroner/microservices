import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import type { ReviewRound } from "../../../products/reviews/domain.js";
import { draftsOf, NOTE, saveAllDrafts, type Draft, type SaveDraft } from "../../../products/reviews/drafts.js";

const said = (comment: string) => ({ picks: [], comment });
const round = (id: string) => ({ id, state: "open", note: "", items: [{ id: "a" }, { id: "b" }] }) as unknown as ReviewRound;

/** Follows the rule of the repository: a save replaces only what the page knows of, and a repeated one changes nothing. */
function fakeServer() {
  const stored = new Map<string, Draft>([[NOTE, ""]]), replies: ("lost" | "refused")[] = [];
  const save: SaveDraft = async (_, key, draft, bases) => {
    await new Promise((next) => setTimeout(next, 1));
    const reply = replies.shift(), saved = stored.get(key) ?? null;
    if (reply === "refused") throw new Error("offline");
    if (!isDeepStrictEqual(saved, draft) && !bases.some((base) => isDeepStrictEqual(base, saved))) return { conflict: key === NOTE ? { answers: {}, note: saved as string } : { answers: { [key]: saved as never } } };
    stored.set(key, draft);
    if (reply === "lost") throw new Error("offline");
    return { saved: draft };
  };
  return { stored, replies, save };
}

it("sees no conflict in fast typing, lost replies and refused saves of one page", async () => {
  const { stored, replies, save } = fakeServer(), drafts = draftsOf(round("typing"), save);
  for (let length = 1; length <= 60; length++) {
    if (length % 3 === 0) replies.push(length % 2 ? "lost" : "refused");
    drafts.save("a", said("x".repeat(length)), 0);
    if (length % 4 === 0) drafts.save(NOTE, "y".repeat(length), 0);
    if (length % 5 === 0) await new Promise((next) => setTimeout(next, 3));
  }
  while (drafts.unsaved.size || drafts.state().failed) await drafts.flush().catch(() => undefined);
  expect(drafts.state()).toEqual({ failed: false, conflicts: new Map() });
  expect([stored.get("a"), stored.get(NOTE)]).toEqual([said("x".repeat(60)), "y".repeat(60)]);
});

it("keeps both versions of a conflict, and saves the other drafts", async () => {
  const { stored, save } = fakeServer(), drafts = draftsOf(round("conflict"), save);
  stored.set("a", said("from the phone"));
  drafts.save("a", said("from here"), 0);
  drafts.save("b", said("other"), 0);
  await expect(drafts.flush()).rejects.toThrow("another tab");
  expect(stored.get("a")).toEqual(said("from the phone"));
  expect(stored.get("b")).toEqual(said("other"));
  expect(drafts.unsaved.get("a")).toEqual(said("from here"));
  // The phone writes again before Max chooses. That answer is new to him, so he is asked again.
  stored.set("a", said("the phone again"));
  drafts.choose("a", "here");
  await expect(drafts.flush()).rejects.toThrow("another tab");
  expect(drafts.state().conflicts.get("a")).toEqual(said("the phone again"));
  drafts.choose("a", "here");
  await drafts.flush();
  expect(stored.get("a")).toEqual(said("from here"));
});

it("saves a waiting draft before a page loads again, and gives a failed one to the next page", async () => {
  const { stored, replies, save } = fakeServer(), value = round("leaving"), drafts = draftsOf(value, save);
  drafts.save("a", said("typed"), 60_000);
  await saveAllDrafts();
  expect(stored.get("a")).toEqual(said("typed"));
  expect(draftsOf(value, save)).not.toBe(drafts);
  replies.push("refused");
  drafts.save("a", said("typed more"), 60_000);
  await saveAllDrafts();
  expect(draftsOf(value, save).unsaved.get("a")).toEqual(said("typed more"));
  await saveAllDrafts();
  expect(stored.get("a")).toEqual(said("typed more"));
});
