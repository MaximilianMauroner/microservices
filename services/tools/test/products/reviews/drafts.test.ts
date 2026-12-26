import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { NOTE, parseReviewAnswer, type Draft, type DraftWrite, type ReviewAnswer, type ReviewRound } from "../../../products/reviews/domain.js";
import { draftsOf, saveAllDrafts, type DraftServer } from "../../../products/reviews/drafts.js";

const said = (comment: string) => ({ picks: [], comment });
const item = { type: "text", options: [], multiple: false } as const;

/** Follows the rules of the repository: it normalizes, and a save replaces only the revision it names or a save without a reply of the same page. */
function fakeServer() {
  const stored = new Map<string, { draft: Draft; revision: string }>([[NOTE, { draft: "", revision: "" }]]), replies: ("lost" | "never arrived" | "refused")[] = [], writes: DraftWrite[] = [];
  let count = 0;
  const now = (key: string) => stored.get(key) ?? { draft: null, revision: "" };
  /** Another tab or device, which has seen what is saved. */
  const other = (key: string, draft: Draft) => stored.set(key, { draft, revision: `other-${++count}` });
  const server: DraftServer = {
    async save(_, key, value, write) {
      await new Promise((next) => setTimeout(next, 1));
      const reply = replies.shift();
      if (reply === "never arrived") throw new Error("offline");
      if (reply === "refused") return { refused: "This answer is not one of the options." };
      writes.push(write);
      const draft = key === NOTE ? (value as string).trim() : parseReviewAnswer(item, value) ?? null;
      if (write.base !== now(key).revision && !write.mine.includes(now(key).revision)) return { conflict: { [key]: now(key) } };
      if (!isDeepStrictEqual(now(key).draft, draft)) stored.set(key, { draft, revision: write.id });
      if (reply === "lost") throw new Error("offline");
      return { saved: now(key) };
    },
    addPicture: async () => "picture"
  };
  const load = (id: string, state = "open") => ({ id, state, note: now(NOTE).draft, revisions: Object.fromEntries([NOTE, "a", "b"].map((key) => [key, now(key).revision])), items: ["a", "b"].map((key) => ({ id: key, ...item, pictures: [], ...(now(key).draft ? { answer: now(key).draft as ReviewAnswer } : {}) })) }) as unknown as ReviewRound;
  return { now, other, replies, writes, server, load };
}

it("sees no conflict in fast typing, lost replies, lost requests and refusals of one page", async () => {
  const { now, replies, server, load } = fakeServer(), drafts = draftsOf(load("typing"), server);
  const troubles = ["lost", "never arrived", "refused"] as const;
  for (let length = 1; length <= 60; length++) {
    if (length % 3 === 0) replies.push(troubles[length / 3 % 3]!);
    // Every seventh time he deletes everything, and spaces at the end are not saved.
    drafts.save("a", said(length % 7 ? `${"x".repeat(length)} ` : ""), 0);
    if (length % 4 === 0) drafts.save(NOTE, "y".repeat(length), 0);
    if (length % 5 === 0) await new Promise((next) => setTimeout(next, 3));
  }
  for (let tries = 0; tries < 100 && (drafts.unsent().length || drafts.state().failed); tries++) await drafts.flush().catch(() => undefined);
  expect([drafts.state().failed, drafts.state().conflicts]).toEqual(["", {}]);
  expect([now("a").draft, now(NOTE).draft]).toEqual([said("x".repeat(60)), "y".repeat(60)]);
});

it("names its save without a reply, so that a newer one can replace it and nobody else's", async () => {
  const { other, now, replies, writes, server, load } = fakeServer();
  other("a", said("no"));
  const drafts = draftsOf(load("repeat"), server);
  replies.push("lost");
  drafts.save("a", said("yes"), 0);
  await drafts.flush().catch(() => undefined);
  drafts.save("a", said("yes, today"), 0);
  await drafts.flush();
  expect(writes[1]).toMatchObject({ base: writes[0]!.base, mine: [writes[0]!.id] });
  expect(now("a").draft).toEqual(said("yes, today"));

  replies.push("lost");
  drafts.save("a", said("yes"), 0);
  await drafts.flush().catch(() => undefined);
  // The other tab goes back to what was saved before. It looks the same, but it is newer.
  other("a", said("yes, today"));
  await expect(drafts.flush()).rejects.toThrow("another tab");
  expect(now("a").draft).toEqual(said("yes, today"));
});

it("keeps both versions of a conflict, and saves the other drafts", async () => {
  const { now, other, server, load } = fakeServer(), drafts = draftsOf(load("conflict"), server);
  other("a", said("from the phone"));
  drafts.save("a", said("from here"), 0);
  drafts.save("b", said("other"), 0);
  await expect(drafts.flush()).rejects.toThrow("another tab");
  expect(now("a").draft).toEqual(said("from the phone"));
  expect(now("b").draft).toEqual(said("other"));
  expect(drafts.answer("a")).toEqual(said("from here"));
  // The phone writes again before Max chooses. That answer is new to him, so he is asked again.
  other("a", said("the phone again"));
  drafts.choose("a", "here");
  await expect(drafts.flush()).rejects.toThrow("another tab");
  expect(drafts.state().conflicts.a!.draft).toEqual(said("the phone again"));
  drafts.choose("a", "here");
  await drafts.flush();
  expect(now("a").draft).toEqual(said("from here"));
});

it("saves a waiting draft before a page loads again, and gives a failed one to the next page", async () => {
  const { now, replies, server, load } = fakeServer(), drafts = draftsOf(load("leaving"), server);
  drafts.save("a", said("typed"), 60_000);
  await saveAllDrafts();
  expect(now("a").draft).toEqual(said("typed"));
  expect(draftsOf(load("leaving"), server)).not.toBe(drafts);
  replies.push("never arrived");
  drafts.save("a", said("typed more"), 60_000);
  await saveAllDrafts();
  expect(draftsOf(load("leaving"), server).answer("a")).toEqual(said("typed more"));
  await saveAllDrafts();
  expect(now("a").draft).toEqual(said("typed more"));
});

it("keeps only what was not sent when the review went out in another tab", async () => {
  const { replies, server, load } = fakeServer(), drafts = draftsOf(load("sent"), server);
  replies.push("lost");
  drafts.save("a", said("arrived "), 0);
  await drafts.flush().catch(() => undefined);
  replies.push("never arrived", "never arrived");
  drafts.save("b", said("did not arrive"), 60_000);
  await saveAllDrafts();
  const later = draftsOf(load("sent", "sent"), server);
  expect(later.unsent()).toEqual(["b"]);
  expect(later.answer("b")).toEqual(said("did not arrive"));
  later.discard();
  expect(draftsOf(load("sent", "sent"), server).unsent()).toEqual([]);
});

it("says that a new change was refused, also when an earlier save got no reply", async () => {
  const { replies, server, load } = fakeServer(), drafts = draftsOf(load("refused"), server);
  const fail = async () => { await drafts.flush().catch(() => undefined); return [drafts.state().failed, drafts.uncertain()]; };
  replies.push("lost");
  drafts.save("a", said("yes"), 60_000);
  expect(await fail()).toEqual([expect.stringContaining("not known"), true]);
  // The same words again: the first save can have arrived, so nobody knows.
  replies.push("refused");
  expect(await fail()).toEqual([expect.stringMatching(/not known.*not one of the options/), true]);
  replies.push("refused");
  drafts.save("a", said("no"), 60_000);
  expect(await fail()).toEqual(["Not saved: This answer is not one of the options.", false]);
  await drafts.flush();
  expect([drafts.state().failed, drafts.unsent()]).toEqual(["", []]);
});

it("brings back nothing that Max deleted while a screenshot still uploads", async () => {
  const { now, other, replies, server, load } = fakeServer();
  other("a", said("no"));
  let arrive = () => undefined as void;
  const drafts = draftsOf(load("deleted"), { ...server, addPicture: () => new Promise((next) => { arrive = () => next("picture"); }) });
  replies.push("never arrived");
  drafts.save("a", said("yes"), 0);
  await drafts.flush().catch(() => undefined);
  const upload = drafts.upload("a", [new File([], "a.png"), new File([], "b.png")]);
  // The other tab sent the rejection. Max deletes what was not sent, and the other tab takes the Send back.
  expect(draftsOf(load("deleted", "sent"), server)).toBe(drafts);
  drafts.discard();
  expect(drafts.answer("a")).toEqual(said("no"));
  other("a", said("no, really"));
  const later = draftsOf(load("deleted"), server);
  expect(later.answer("a")).toEqual(said("no, really"));
  arrive();
  await upload;
  await saveAllDrafts();
  expect(later.answer("a")).toEqual(said("no, really"));
  expect(now("a").draft).toEqual(said("no, really"));
});

it("takes no change while it is frozen, and cannot freeze during an upload", async () => {
  const { now, server, load } = fakeServer(), drafts = draftsOf(load("frozen"), server);
  drafts.save("a", said("seen"), 60_000);
  expect(drafts.freeze()).toBe(true);
  expect(drafts.freeze()).toBe(false);
  drafts.save("a", said("too late"), 0);
  await drafts.upload("a", [new File(["x"], "x.png")]);
  await drafts.flush();
  expect(now("a").draft).toEqual(said("seen"));
  expect(drafts.snapshot()).toEqual({ answers: { a: said("seen") }, note: "" });
  drafts.thaw();
  const upload = drafts.upload("a", [new File(["x"], "x.png")]);
  expect(drafts.freeze()).toBe(false);
  await upload;
  expect(drafts.answer("a").pictures).toEqual(["picture"]);
  expect(drafts.freeze()).toBe(true);
  drafts.thaw();
});
