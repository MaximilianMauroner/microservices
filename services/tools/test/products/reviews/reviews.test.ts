import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { classifyRoute } from "#security";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { isStuck, parseReviewAnswer, parseReviewRound, readLine, ReviewConflict, ReviewInputError, sendProblems, withChange } from "../../../products/reviews/domain.js";
import { handleReview, handleReviews } from "../../../products/reviews/http.js";
import { reviewRepository, type ReviewRepository } from "../../../products/reviews/repository.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const approve = { id: "merge", type: "approve", title: "Merge PR 21?", approve: "Merges PR 21.", reject: "Closes PR 21." };
const rate = { id: "caption-1", type: "rate", title: "Leave it on low" };
const choice = { id: "room", type: "choice", title: "Which room?", options: [{ id: "study", label: "Study" }, { id: "lab", label: "Tiled lab" }], recommended: "study" };
const script = { id: "script", type: "document", title: "Script", document: { sections: [{ id: "intro", title: "Intro", lines: [{ id: "hook", text: "Two ducks argue.", aside: "Pond" }, { id: "end", versions: [{ id: "a", text: "Bye." }, { id: "b", text: "Goodbye." }] }] }] } };
const task = { id: "key", type: "task", title: "Sign in to the store" };
const round = (changes: Record<string, unknown> = {}) => ({
  key: "my-app:captions", project: "my-app", thread: "00000000-0000-4000-8000-000000000001", title: "Captions", next: "Posts the kept captions.", ifUnanswered: "Nothing is posted.", items: [rate], ...changes
});

describe("a round an agent asks for", () => {
  it("needs the asking thread, and reads the id from a T3 link", () => {
    for (const thread of [undefined, "", "https://app.devin.ai/"]) expect(() => parseReviewRound(round({ thread })), String(thread)).toThrow(ReviewInputError);
    expect(parseReviewRound(round({ thread: "t3-thread://v2/env-id/mcp:launch:05ef" })).thread).toBe("mcp:launch:05ef");
  });

  it("says what each decision does and what happens without an answer", () => {
    expect(() => parseReviewRound(round({ items: [{ ...approve, approve: undefined }] }))).toThrow("what approving does");
    expect(() => parseReviewRound(round({ items: [{ ...approve, reject: " " }] }))).toThrow("what rejecting does");
    expect(() => parseReviewRound(round({ next: "" }))).toThrow("next");
    expect(() => parseReviewRound(round({ ifUnanswered: "" }))).toThrow("ifUnanswered");
  });

  it("refuses items that Max could not answer or an agent could not match", () => {
    for (const items of [[], [rate, rate], Array.from({ length: 31 }, (_, index) => ({ ...rate, id: `c${index}` })), [{ ...choice, options: [choice.options[0]] }], [{ ...choice, recommended: "other" }], [{ ...choice, options: [...choice.options, { id: "none", label: "None" }] }], [{ ...rate, link: "javascript:alert(1)" }]]) {
      expect(() => parseReviewRound(round({ items }))).toThrow(ReviewInputError);
    }
  });

  it("accepts only real pictures, by their bytes", () => {
    expect(parseReviewRound(round({ items: [{ ...rate, image: PNG.toString("base64") }] })).items[0]!.image?.contentType).toBe("image/png");
    expect(() => parseReviewRound(round({ items: [{ ...rate, image: Buffer.from("<svg onload=alert(1)>").toString("base64") }] }))).toThrow("PNG");
  });
});

describe("an answer", () => {
  const items = parseReviewRound(round({ items: [approve, rate, choice, { ...choice, id: "rooms", multiple: true }] })).items;
  const [approveItem, rateItem, choiceItem, manyItem] = items as [typeof items[0], typeof items[0], typeof items[0], typeof items[0]];

  it("is limited to what the item offers", () => {
    expect(parseReviewAnswer(rateItem, { picks: ["keep"], score: 4, comment: " too dry " })).toEqual({ picks: ["keep"], score: 4, comment: "too dry" });
    expect(parseReviewAnswer(manyItem, { picks: ["study", "lab"], comment: "" })?.picks).toEqual(["study", "lab"]);
    for (const [item, answer] of [[approveItem, { picks: ["keep"] }], [approveItem, { picks: ["approve"], score: 5 }], [rateItem, { picks: [], score: 11 }], [choiceItem, { picks: ["study", "lab"] }], [manyItem, { picks: ["study", "none"] }]] as const) {
      expect(() => parseReviewAnswer(item, answer)).toThrow(ReviewInputError);
    }
  });

  it("is cleared when nothing is left in it", () => expect(parseReviewAnswer(rateItem, { picks: [], comment: " " })).toBeUndefined());

  it("shares only what changed with other selected items", () => {
    const other = { picks: ["change"], score: 4, comment: "Too dark" };
    const before = { picks: [], comment: "" };
    expect(withChange(other, before, { picks: ["keep"], comment: "" })).toEqual({ picks: ["keep"], score: 4, comment: "Too dark" });
    expect(withChange(other, before, { picks: [], comment: "Shorter" })).toEqual(other);
    expect(withChange(before, before, { picks: [], comment: "Shorter" })).toEqual({ picks: [], comment: "Shorter" });
    expect(withChange(other, { ...before, score: 4 }, before)).toEqual({ picks: ["change"], comment: "Too dark" });
  });

  it("must say what to change", () => {
    expect(sendProblems([{ id: "a", answer: { picks: ["change"], comment: "" } }, { id: "b", answer: { picks: ["change"], comment: "shorter" } }, { id: "c" }])).toEqual({ a: "Say what to change, or put a note on it." });
    const note = { id: "n", x: .5, y: .5, comment: "" };
    expect(sendProblems([{ id: "a", answer: { picks: ["change"], comment: "", notes: [{ ...note, tag: "off" }] } }, { id: "b", answer: { picks: [], comment: "", notes: [{ ...note, tag: "question" }] } }])).toEqual({ b: expect.stringContaining("Write what you want to know") });
  });
});

describe("a text to review", () => {
  const item = (changes: Record<string, unknown> = {}) => parseReviewRound(round({ items: [{ ...script, ...changes }] })).items[0]!;
  const note = { id: "n1", line: "hook", version: "a", start: 4, end: 9, comment: "" };

  it("needs an id for every line, and at least two versions when it offers some", () => {
    const lines = (...entries: unknown[]) => ({ document: { sections: [{ id: "s", lines: entries }] } });
    for (const bad of [{ document: undefined }, lines(), lines({ text: "No id" }), lines({ id: "a", text: "One" }, { id: "a", text: "Two" }), lines({ id: "a", versions: [{ id: "a", text: "Alone" }] })]) expect(() => item(bad), JSON.stringify(bad)).toThrow(ReviewInputError);
  });

  it("quotes the stored words, whatever the browser sent", () => {
    expect(parseReviewAnswer(item(), { picks: [], comment: "", notes: [{ ...note, tag: "word", quote: "made up" }] })?.notes).toEqual([{ ...note, tag: "word", quote: "ducks" }]);
  });

  it("refuses notes and versions that point nowhere, and drops notes that say nothing", () => {
    const answer = (notes: unknown[], versions = {}) => parseReviewAnswer(item(), { picks: [], comment: "", notes, versions });
    for (const bad of [{ line: "gone" }, { version: "z" }, { end: 900 }, { start: 9 }, { tag: "off" }, { tag: "toString" }, { x: .5, y: .5, line: undefined }]) expect(() => answer([{ ...note, comment: "x", ...bad }]), JSON.stringify(bad)).toThrow(ReviewInputError);
    expect(() => answer([], { hook: "z" })).toThrow(ReviewInputError);
    expect(answer([note, { ...note, id: "n2", rewrite: "ducks" }])).toBeUndefined();
    expect(answer([], { end: "b" })).toEqual({ picks: [], comment: "", versions: { end: "b" } });
  });

  it("reads as Max would have it: picked versions, rewrites and cuts", () => {
    const [hook, end] = item().document!.sections[0]!.lines as [never, never];
    const answer = parseReviewAnswer(item(), { picks: [], comment: "", versions: { end: "b" }, notes: [{ ...note, rewrite: "geese" }, { ...note, id: "n2", start: 9, end: 15, tag: "cut" }] });
    expect(readLine(hook, answer)).toBe("Two geese.");
    expect(readLine(end, answer)).toBe("Goodbye.");
    expect(readLine(end, undefined)).toBe("Bye.");
  });
});

it("sorts a round by what it needs, unless the agent says so", () => {
  const category = (changes: Record<string, unknown>) => parseReviewRound(round(changes)).category;
  expect([category({}), category({ items: [approve] }), category({ items: [script] }), category({ items: [task] }), category({ items: [rate, approve] })]).toEqual(["look", "go", "read", "do", "decide"]);
  expect(category({ category: "go" })).toBe("go");
  expect(() => category({ category: "misc" })).toThrow(ReviewInputError);
});

it("calls a round stuck only after a day without a report", () => {
  const sentAt = "2026-12-11T10:00:00Z", at = (hours: number) => Date.parse(sentAt) + hours * 3_600_000;
  expect(isStuck({ state: "delivered", sentAt }, at(25))).toBe(true);
  expect(isStuck({ state: "delivered", sentAt }, at(23))).toBe(false);
  expect(isStuck({ state: "done", sentAt }, at(99))).toBe(false);
});

it("keeps the pages and pictures behind the admin session and the API behind its own token", async () => {
  for (const path of ["/reviews", "/reviews/some-id", "/reviews/images/some-id/item"]) expect(classifyRoute(path, "GET"), path).toEqual({ kind: "human-session" });
  expect(classifyRoute("/api/reviews/some-id", "POST")).toEqual({ kind: "machine", service: "reviews" });
  const reviews = {} as ReviewRepository, request = (authorization?: string) => new Request("https://tools.example/api/reviews", authorization ? { headers: { authorization } } : {});
  expect((await handleReviews(request("Bearer "), { reviews, agentToken: undefined, publicOrigin: "" })).status).toBe(503);
  for (const header of [undefined, "Bearer wrong", "secret"]) expect((await handleReviews(request(header), { reviews, agentToken: "secret", publicOrigin: "" })).status).toBe(401);
});

/** The database suite runs only against a confirmed, disposable loopback PostgreSQL. */
function loopbackDatabaseUrl(url: string | undefined) {
  if (!url) return undefined;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
  return url;
}
const databaseUrl = loopbackDatabaseUrl(process.env.TEST_DATABASE_URL);
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.review_rounds cascade`; });
});

afterAll(async () => { await sql?.end(); });

describe.skipIf(!sql)("the life of a round", () => {
  const reviews = sql ? reviewRepository(sql) : undefined as never;
  const api = { reviews, agentToken: "secret", publicOrigin: "https://tools.example" };
  const call = async (path: string, body?: unknown) => {
    const request = new Request(`https://tools.example/api/reviews${path}`, { headers: { authorization: "Bearer secret" }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    const id = /^\/([^?]+)/.exec(path)?.[1];
    const response = await (id ? handleReview(request, id, api) : handleReviews(request, api));
    return { status: response.status, body: await response.json() as any };
  };

  it("hides drafts from the agent, hands over sent answers, and ends with what was done", async () => {
    const asked = await call("", round({ items: [{ ...rate, image: PNG.toString("base64") }, { ...rate, id: "caption-2" }] }));
    expect(asked).toMatchObject({ status: 201, body: { round: 1, replaced: false } });
    const id = asked.body.id as string;
    expect(Buffer.from((await reviews.image(id, "caption-1"))!.bytes).equals(PNG)).toBe(true);
    await expect(reviews.send(id, "")).rejects.toThrow("at least one");

    await reviews.saveDraft(id, "caption-1", { picks: ["change"], comment: "" });
    const draft = await call(`/${id}`);
    expect(JSON.stringify(draft.body)).not.toMatch(/"answer"|answeredCount/);
    await expect(reviews.send(id, "")).rejects.toThrow("Say what to change");
    await reviews.saveDraft(id, "caption-1", { picks: ["change"], score: 4, comment: "too dry" });
    await reviews.send(id, "better than last time");
    await expect(reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" })).rejects.toThrow(ReviewConflict);

    const sent = await call("?state=sent&project=my-app");
    expect(sent.body.rounds).toHaveLength(1);
    expect(sent.body.rounds[0]).toMatchObject({ note: "better than last time", items: [{ id: "caption-1", answer: { picks: ["change"], score: 4, comment: "too dry" } }, { id: "caption-2" }] });
    expect(sent.body.rounds[0].items[1].answer).toBeUndefined();

    expect((await call(`/${id}`, { action: "delivered" })).body.state).toBe("delivered");
    expect((await call(`/${id}`, { action: "delivered" })).status).toBe(200);
    expect(await call(`/${id}`, { action: "close", outcomes: {} })).toMatchObject({ status: 400, body: { message: "Say what you did with: caption-1." } });
    expect((await call(`/${id}`, { action: "close", outcomes: { "caption-1": "Rewrote it." } })).body.state).toBe("done");
  });

  it("opens the next round with the last answers, and only after the previous one is finished", async () => {
    const first = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(first.id, "caption-1", { picks: ["drop"], comment: "forced joke" });
    await reviews.send(first.id, "");
    expect((await call("", round())).status).toBe(409);
    await reviews.finish(first.id, { "caption-1": "Dropped." });
    const second = await reviews.ask(parseReviewRound(round()));
    expect(second.round).toBe(2);
    expect(await reviews.history((await reviews.get(second.id))!)).toMatchObject({ "caption-1": { round: 1, answer: { picks: ["drop"], comment: "forced joke" } } });
  });

  it("keeps a text with its notes, and shows both beside the next round", async () => {
    const { id } = await reviews.ask(parseReviewRound(round({ items: [script, { ...rate, image: PNG.toString("base64") }] })));
    await reviews.saveDraft(id, "script", { picks: ["change"], comment: "", versions: { end: "b" }, notes: [{ id: "n1", line: "hook", version: "a", start: 4, end: 9, quote: "", tag: "word", comment: "" }] });
    await reviews.saveDraft(id, "caption-1", { picks: [], comment: "", notes: [{ id: "n2", x: .25, y: .5, tag: "off", comment: "" }] });
    await reviews.send(id, "");
    const sent = (await call(`/${id}`)).body;
    expect(sent).toMatchObject({ category: "decide", items: [{ document: { sections: [{ title: "Intro" }] }, answer: { versions: { end: "b" }, notes: [{ quote: "ducks", tag: "word" }] } }, { answer: { notes: [{ x: .25, y: .5 }] } }] });
    await reviews.finish(id, { script: "Swapped the word.", "caption-1": "Moved it." });
    const next = await reviews.ask(parseReviewRound(round({ items: [script] })));
    expect((await reviews.history((await reviews.get(next.id))!)).script).toMatchObject({ round: 1, outcome: "Swapped the word.", document: { sections: [{ id: "intro" }] }, answer: { notes: [{ quote: "ducks" }] } });
  });

  it("replaces an untouched round on a retry, but never one that Max has started", async () => {
    const first = await reviews.ask(parseReviewRound(round()));
    const again = await reviews.ask(parseReviewRound(round({ title: "Better title" })));
    expect(again).toMatchObject({ round: 1, replaced: true });
    expect(await reviews.get(first.id)).toBeUndefined();
    await reviews.saveDraft(again.id, "caption-1", { picks: ["keep"], comment: "" });
    await expect(reviews.ask(parseReviewRound(round()))).rejects.toThrow(ReviewConflict);
    expect((await call(`/${again.id}`, { action: "cancel" })).status).toBe(409);
    expect(await reviews.countOpen()).toBe(1);
  });

  it("lets Max settle a round no agent will finish", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    await reviews.send(id, "");
    await reviews.end(id, "max");
    expect((await reviews.inbox())[0]).toMatchObject({ id, state: "done", answeredCount: 1 });
  });
});
