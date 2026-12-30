import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyRoute } from "#security";
import { mediaResponse } from "../../../products/reviews/media-response.js";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { answerLabel, askText, isOwnVideo, isStuck, parseOwnImage, parseReviewAnswer, parseReviewRound, readLine, ReviewConflict, ReviewInputError, sendProblems, withChange, ReviewAnswersChanged } from "../../../products/reviews/domain.js";
import { handleReview, handleReviews } from "../../../products/reviews/http.js";
import { migrateReviewProjects } from "../../../products/reviews/migrate-projects.js";
import { reviewRepository, type ReviewRepository } from "../../../products/reviews/repository.js";
import { formatAgo, snoozeTimes } from "../../../products/reviews/time.js";

/** The server functions as a browser calls them, on the repository of the database suite. */
const server = vi.hoisted(() => ({ reviews: undefined as unknown }));
vi.mock("@tanstack/react-start", async (original) => {
  const createServerFn = () => {
    let check = (input: unknown) => input;
    const chain = { middleware: () => chain, validator: (validator: typeof check) => { check = validator; return chain; }, handler: (handler: (call: { data: unknown }) => unknown) => async (call?: { data: unknown }) => handler({ data: check(call?.data) }) };
    return chain;
  };
  return { ...await original<object>(), createServerFn, getGlobalStartContext: () => ({ runtime: { reviews: server.reviews } }) };
});
const pages = await import("../../../products/reviews/server-functions.js");
const { takeBack } = await import("../../../products/reviews/round.js");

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

  it("names its project, or says that there is none", () => {
    expect(() => parseReviewRound(round({ project: undefined }))).toThrow("null for no project");
    expect(() => parseReviewRound(round({ project: "" }))).toThrow(ReviewInputError);
    expect(() => parseReviewRound(round({ project: "My App" }))).toThrow("lowercase");
    expect(parseReviewRound(round()).project).toBe("my-app");
    expect(parseReviewRound(round({ project: null })).project).toBeNull();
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

  it("refuses an item id that every object already has", () => expect(() => parseReviewRound(round({ items: [{ ...rate, id: "constructor" }] }))).toThrow("cannot be constructor"));

  it("accepts only real pictures, by their bytes", () => {
    expect(parseReviewRound(round({ items: [{ ...rate, image: PNG.toString("base64") }] })).items[0]!.pictures[0]?.image.contentType).toBe("image/png");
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
    expect(sendProblems([{ id: "a", answer: { picks: ["change"], comment: "" } }, { id: "b", answer: { picks: ["change"], comment: "shorter" } }, { id: "c" }])).toEqual({ a: "Say what to change, or put a comment on it." });
    const note = { id: "n", picture: "main", x: .5, y: .5, comment: "" };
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

  it("takes a comment that runs over several lines", () => {
    const over = { ...note, start: 4, end: 3, to: { line: "end", version: "a" }, comment: "Slow", rewrite: "ignored" };
    const answer = parseReviewAnswer(item(), { picks: [], comment: "", notes: [over, { ...over, id: "n2", tag: "cut" }] })!;
    expect(answer.notes![0]).toMatchObject({ quote: "ducks argue.\nBye", to: { line: "end", version: "a" } });
    expect(answer.notes![0]).not.toHaveProperty("rewrite");
    const document = item().document!;
    expect(document.sections[0]!.lines.map((line) => readLine(document, line, answer))).toEqual(["Two", "."]);
    for (const bad of [{ to: { line: "gone", version: "a" } }, { line: "end", end: 5, to: { line: "hook", version: "a" } }, { end: 99 }]) expect(() => parseReviewAnswer(item(), { picks: [], comment: "", notes: [{ ...over, ...bad }] }), JSON.stringify(bad)).toThrow(ReviewInputError);
  });

  it("refuses notes and versions that point nowhere, and drops notes that say nothing", () => {
    const answer = (notes: unknown[], versions = {}) => parseReviewAnswer(item(), { picks: [], comment: "", notes, versions });
    for (const bad of [{ line: "gone" }, { version: "z" }, { end: 900 }, { start: 9 }, { tag: "off" }, { tag: "toString" }, { picture: "main", x: .5, y: .5, line: undefined }]) expect(() => answer([{ ...note, comment: "x", ...bad }]), JSON.stringify(bad)).toThrow(ReviewInputError);
    expect(() => answer([], { hook: "z" })).toThrow(ReviewInputError);
    expect(answer([note, { ...note, id: "n2", rewrite: "ducks" }])).toBeUndefined();
    expect(answer([], { end: "b" })).toEqual({ picks: [], comment: "", versions: { end: "b" } });
  });

  it("keeps a suggested edit that only adds a space", () => {
    const notes = [{ ...note, rewrite: " ducks" }], saved = parseReviewAnswer(item(), { picks: [], comment: "", notes })!;
    expect(saved.notes).toEqual([{ ...note, quote: "ducks", rewrite: " ducks" }]);
    // Opening the round again and sending it checks the saved answer once more.
    expect(parseReviewAnswer(item(), saved)).toEqual(saved);
    expect(() => parseReviewAnswer(item(), { picks: [], comment: "", notes: [{ ...note, rewrite: " ".repeat(4001) }] })).toThrow("longer than 4000");
  });

  it("reads as Max would have it: picked versions, rewrites and cuts", () => {
    const [hook, end] = item().document!.sections[0]!.lines as [never, never];
    const answer = parseReviewAnswer(item(), { picks: [], comment: "", versions: { end: "b" }, notes: [{ ...note, rewrite: "geese" }, { ...note, id: "n2", start: 9, end: 15, tag: "cut" }] });
    expect(readLine(item().document!, hook, answer)).toBe("Two geese.");
    expect(readLine(item().document!, end, answer)).toBe("Goodbye.");
    expect(readLine(item().document!, end, undefined)).toBe("Bye.");
  });
});

describe("videos", () => {
  const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from("ftypisom0000")]), WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("\x42\x82\x84webm")]);
  const typeOf = (file: Buffer) => parseReviewRound(round({ items: [{ ...rate, image: file.toString("base64") }] })).items[0]!.pictures[0]!.image.contentType;

  it("takes MP4 and WebM by their bytes, and larger than a picture", () => {
    expect([typeOf(MP4), typeOf(WEBM), typeOf(Buffer.concat([MP4, Buffer.alloc(3 * 1024 * 1024)]))]).toEqual(["video/mp4", "video/webm", "video/mp4"]);
    const start = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from(`ftyp${brand}0000`)]);
    for (const bad of [start("heic"), start("avif"), start("qt  "), WEBM.subarray(0, 6), Buffer.concat([MP4, Buffer.alloc(8 * 1024 * 1024)])]) expect(() => typeOf(bad)).toThrow(ReviewInputError);
  });

  it("serves the part that a player asks for", async () => {
    const get = async (range?: string) => { const response = mediaResponse(new Request("https://tools.example/", range ? { headers: { range } } : {}), { bytes: Buffer.from("0123456789"), contentType: "video/mp4" }, {}); return [response.status, response.headers.get("content-range"), response.headers.get("content-length"), await response.text()]; };
    expect(await get()).toEqual([200, null, "10", "0123456789"]);
    expect(await get("bytes=5-2")).toEqual([200, null, "10", "0123456789"]);
    expect(await get("bytes=0-1")).toEqual([206, "bytes 0-1/10", "2", "01"]);
    expect(await get("bytes=7-")).toEqual([206, "bytes 7-9/10", "3", "789"]);
    expect(await get("bytes=-3")).toEqual([206, "bytes 7-9/10", "3", "789"]);
    expect(await get("bytes=5-99")).toEqual([206, "bytes 5-9/10", "5", "56789"]);
    expect(await get("bytes=10-")).toEqual([416, "bytes */10", null, ""]);
    expect(await get("bytes=0-1,4-5")).toEqual([200, null, "10", "0123456789"]);
  });
});

describe("comparisons, orders and go-aheads", () => {
  const image = PNG.toString("base64"), one = (item: Record<string, unknown>) => parseReviewRound(round({ items: [item] })).items[0]!;
  const compare = { id: "cover", type: "compare", title: "Which cover?", options: [{ id: "a", label: "A", image }, { id: "b", label: "B" }], parts: [{ id: "words", label: "Words" }] };
  const order = { id: "next", type: "order", title: "What first?", options: [{ id: "a", label: "Search" }, { id: "b", label: "Export" }, { id: "c", label: "Themes" }] };

  it("mixes the parts of different versions", () => {
    expect(one(compare).pictures.map((picture) => picture.id)).toEqual(["option-a"]);
    const answer = parseReviewAnswer(one(compare), { picks: ["b"], comment: "", versions: { words: "a" } })!;
    expect(answerLabel(one(compare), answer)).toBe("B · Words: A");
    for (const versions of [{ words: "z" }, { layout: "a" }]) expect(() => parseReviewAnswer(one(compare), { picks: [], comment: "", versions })).toThrow(ReviewInputError);
  });

  it("takes an order only when it names every option once", () => {
    const answer = parseReviewAnswer(one(order), { picks: [], comment: "", order: ["c", "a"], later: ["b"] })!;
    expect(answerLabel(one(order), answer)).toBe("1. Themes, 2. Search · Not now: Export");
    for (const bad of [{ order: ["a", "b"] }, { order: ["a", "a", "b"] }, { order: ["a", "b", "z"] }, { later: ["a", "b", "c"] }]) expect(() => parseReviewAnswer(one(order), { picks: [], comment: "", ...bad }), JSON.stringify(bad)).toThrow(ReviewInputError);
    expect(() => parseReviewAnswer(one(rate), { picks: [], comment: "", order: [] })).toThrow(ReviewInputError);
  });

  it("asks for the risk and the way back in a go-ahead", () => {
    const brief = { changes: ["Merges the release."], risk: "Sign-in could break.", undo: "Deploy the last version.", before: image };
    expect(one({ ...approve, brief })).toMatchObject({ brief: { undo: "Deploy the last version." }, pictures: [{ id: "before", label: "Before" }] });
    for (const missing of ["changes", "risk", "undo"]) expect(() => one({ ...approve, brief: { ...brief, [missing]: undefined } }), missing).toThrow(ReviewInputError);
  });

  it("shows before and after on any question that has no pictures of its own to compare", () => {
    const pair = { before: image, after: image }, brief = { changes: ["Merges."], risk: "None.", undo: "Revert." };
    for (const item of [rate, approve, task, script, order, { ...approve, brief }]) expect(one({ ...item, ...pair }).pictures.map(({ id, label }) => [id, label]), item.type).toEqual([["before", "Before"], ["after", "After"]]);
    for (const bad of [{ ...rate, before: image }, { ...rate, after: image }, { ...compare, ...pair }, { ...approve, ...pair, brief: { ...brief, after: image } }]) expect(() => one(bad)).toThrow(ReviewInputError);
  });
});

it("sorts a round by what it needs, unless the agent says so", () => {
  const category = (changes: Record<string, unknown>) => parseReviewRound(round(changes)).category;
  expect([category({}), category({ items: [approve] }), category({ items: [script] }), category({ items: [task] }), category({ items: [rate, approve] })]).toEqual(["look", "go", "read", "do", "decide"]);
  expect(category({ category: "go" })).toBe("go");
  expect(() => category({ category: "misc" })).toThrow(ReviewInputError);
});

it("says in a few words what a round asks for", () => {
  const item = (type: "choice" | "rate" | "text" | "approve", options = 0, multiple = false) => ({ type, options, multiple });
  expect(askText([item("choice", 3)])).toBe("Pick 1 of 3");
  expect(askText([item("choice", 3, true)])).toBe("Pick any of 3");
  expect(askText([item("rate"), item("rate")])).toBe("Keep or drop 2");
  expect(askText([item("approve"), item("text"), item("text")])).toBe("Yes or no, answer 2 questions");
  expect(askText([item("approve"), item("text"), item("rate")])).toBe("3 things to answer");
});

it("shortens a time to its largest unit", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  expect(["2026-01-10T11:59:30Z", "2026-01-10T11:01:00Z", "2026-01-10T10:00:00Z", "2026-01-09T11:00:00Z", "2026-01-01T12:00:00Z"].map((value) => formatAgo(value, now))).toEqual(["now", "59 min", "2 h", "1 day", "9 days"]);
});

it("offers snooze times that are never in the past", () => {
  const times = (now: Date) => snoozeTimes(now).map(({ label, until }) => [label, until.getTime()]);
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
  expect(times(new Date(2026, 11, 25, 10))).toEqual([["Later today", at(25, 18)], ["Tomorrow", at(26, 9)], ["Next week", at(28, 9)]]);
  expect(times(new Date(2026, 11, 25, 23))[0]).toEqual(["In 2 hours", at(26, 1)]);
  // On a Monday, next week is not today. On a Sunday, it is tomorrow.
  expect(times(new Date(2026, 11, 28, 8))[2]).toEqual(["Next week", new Date(2027, 0, 4, 9).getTime()]);
  expect(times(new Date(2026, 11, 27, 8))[2]).toEqual(["Next week", at(28, 9)]);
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
  // Without the time to undo, so the agent sees answers right away.
  const reviews = sql ? reviewRepository(sql, 0) : undefined as never;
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
    expect(Buffer.from((await reviews.image(id, "caption-1", "main"))!.bytes).equals(PNG)).toBe(true);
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

  it("knows its videos, from the agent and from Max", async () => {
    const video = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from("ftypisom0000")]), encoded = video.toString("base64");
    const { id } = (await call("", round({ items: [{ ...rate, before: PNG.toString("base64"), after: encoded }] }))).body;
    const own = await reviews.addPicture(id, "caption-1", parseOwnImage(video));
    expect(isOwnVideo(own)).toBe(true);
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "", pictures: [own] });
    expect((await reviews.get(id))!.items[0]!.pictures).toEqual([{ id: "before", label: "Before", own: false }, { id: "after", label: "After", own: false, video: true }, { id: own, label: "", own: true, video: true }]);
    await reviews.send(id, "");
    const sent = await handleReview(new Request(`https://tools.example/api/reviews/${id}?picture=caption-1/${own}`, { headers: { authorization: "Bearer secret" } }), id, api);
    expect(sent.headers.get("content-type")).toBe("video/mp4");
    expect(Buffer.from(await sent.arrayBuffer()).equals(video)).toBe(true);
  });

  it("finds the rounds of a project, and those without one", async () => {
    await call("", round());
    expect((await call("", round({ key: "birthday", project: null }))).status).toBe(201);
    const keys = async (query: string) => (await call(query)).body.rounds.map((found: { key: string }) => found.key).sort();
    expect(await keys("?project=my-app")).toEqual(["my-app:captions"]);
    expect(await keys("?project=")).toEqual(["birthday"]);
    expect(await keys("?state=open")).toEqual(["birthday", "my-app:captions"]);
    expect((await reviews.inbox()).find((found) => found.key === "birthday")).toMatchObject({ project: null });
  });

  it("corrects the projects of older rounds once", async () => {
    const birthday = { key: "birthday", project: "kraehenpfad", thread: "mcp:launch:7c0207e3cb5656fbc511869c40912a60302f6c3329d532b569ded2fd5caa6e8e" };
    await reviews.ask(parseReviewRound(round()));
    await reviews.ask(parseReviewRound(round({ key: "try-out", project: "gamba", thread: "011cb8d0-9f4e-44de-a7cb-dc3f0f7fbae6" })));
    await reviews.ask(parseReviewRound(round(birthday)));
    const projects = async () => Object.fromEntries((await reviews.find({})).map((found) => [found.key, found.project]));
    await sql!`alter table tools.review_rounds alter column project set not null`;
    await migrateReviewProjects(sql!);
    expect(await projects()).toEqual({ "my-app:captions": "my-app", "try-out": "microservices", birthday: null });
    await reviews.ask(parseReviewRound(round(birthday)));
    await migrateReviewProjects(sql!);
    expect(await projects()).toMatchObject({ birthday: "kraehenpfad" });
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
    await reviews.saveDraft(id, "caption-1", { picks: [], comment: "", notes: [{ id: "n2", picture: "main", x: .25, y: .5, tag: "off", comment: "" }] });
    await reviews.send(id, "");
    const sent = (await call(`/${id}`)).body;
    expect(sent).toMatchObject({ category: "decide", items: [{ document: { sections: [{ title: "Intro" }] }, answer: { versions: { end: "b" }, notes: [{ quote: "ducks", tag: "word" }] } }, { answer: { notes: [{ x: .25, y: .5 }] } }] });
    await reviews.finish(id, { script: "Swapped the word.", "caption-1": "Moved it." });
    const next = await reviews.ask(parseReviewRound(round({ items: [script] })));
    expect((await reviews.history((await reviews.get(next.id))!)).script).toMatchObject({ round: 1, outcome: "Swapped the word.", document: { sections: [{ id: "intro" }] }, answer: { notes: [{ quote: "ducks" }] } });
  });

  it("hands over the screenshots an answer names, and only after it was sent", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    const kept = await reviews.addPicture(id, "caption-1", parseOwnImage(PNG)), removed = await reviews.addPicture(id, "caption-1", parseOwnImage(PNG));
    const answer = { picks: ["change"], comment: "", pictures: [kept], notes: [{ id: "n1", picture: kept, x: .1, y: .2, tag: "question", comment: "Why here?" }] };
    await expect(reviews.saveDraft(id, "caption-1", { ...answer, pictures: ["other"] })).rejects.toThrow(ReviewInputError);
    await expect(reviews.saveDraft(id, "caption-1", { ...answer, pictures: [] })).rejects.toThrow("does not point into the picture");
    await reviews.saveDraft(id, "caption-1", answer);
    const picture = (name: string) => handleReview(new Request(`https://tools.example/api/reviews/${id}?picture=caption-1/${name}`, { headers: { authorization: "Bearer secret" } }), id, api);
    expect((await picture(kept)).status).toBe(404);
    expect(JSON.stringify((await call(`/${id}`)).body)).not.toContain(kept);
    await reviews.send(id, "");
    expect(Buffer.from(await (await picture(kept)).arrayBuffer()).equals(PNG)).toBe(true);
    expect((await picture(removed)).status).toBe(404);
    await expect(reviews.addPicture(id, "caption-1", parseOwnImage(PNG))).rejects.toThrow(ReviewConflict);

    const close = (replies?: unknown) => call(`/${id}`, { action: "close", outcomes: { "caption-1": "Moved it." }, replies });
    expect(await close()).toMatchObject({ status: 400, body: { message: "Answer Max's question: caption-1#1." } });
    expect((await close({ "caption-1": { nobody: "Because." } })).status).toBe(400);
    expect((await close({ "caption-1": { n1: "The badge was in the way." } })).body.items[0].replies).toEqual({ n1: "The badge was in the way." });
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

  it("keeps a report new until Max opens it, and says nothing of that to the agent", async () => {
    const { id } = await reviews.ask(parseReviewRound(round({ items: [rate, { ...rate, id: "caption-2" }] })));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    expect((await reviews.inbox())[0]).toMatchObject({ unread: false, ask: "Keep or drop 2", answered: [true, false], result: "" });
    await reviews.send(id, "");
    const closed = await call(`/${id}`, { action: "close", outcomes: { "caption-1": "Posted it." } });
    expect(closed.body).not.toHaveProperty("unread");
    expect((await reviews.inbox())[0]).toMatchObject({ unread: true, result: "Posted it." });
    await reviews.markRead(id);
    expect((await reviews.inbox())[0]).toMatchObject({ unread: false });
  });

  it("puts a round off with its note, hides the note from the agent, and takes it back", async () => {
    const first = await reviews.ask(parseReviewRound(round()));
    await reviews.postpone(first.id, true);
    const { id } = await reviews.ask(parseReviewRound(round({ title: "Better title" })));
    expect(await reviews.get(id)).toMatchObject({ later: true });
    await reviews.saveNote(id, "after lunch");
    await reviews.postpone(id, true);
    expect(await reviews.countOpen()).toBe(0);
    expect(await reviews.get(id)).toMatchObject({ state: "open", later: true, note: "after lunch" });
    const seen = await call(`/${id}`);
    expect(seen.body).toMatchObject({ state: "open", later: true });
    expect(JSON.stringify(seen.body)).not.toContain("after lunch");
    expect((await call("", round())).status).toBe(409);
    await reviews.postpone(id, false);
    expect(await reviews.countOpen()).toBe(1);
    await reviews.send(id, "done");
    await expect(reviews.postpone(id, true)).rejects.toThrow(ReviewConflict);
  });

  it("brings a snoozed round back by itself, with its draft", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    const until = new Date(Date.now() + 60_000);
    await reviews.postpone(id, true, until);
    expect(await reviews.countOpen()).toBe(0);
    expect(await reviews.waiting()).toEqual([]);
    expect((await reviews.inbox())[0]).toMatchObject({ later: true, snoozedUntil: until.toISOString() });
    await sql!`update tools.review_rounds set snoozed_until = now() - interval '1 second'`;
    expect(await reviews.countOpen()).toBe(1);
    const [back] = await reviews.waiting();
    expect(back).toMatchObject({ id, later: false, items: [{ answer: { picks: ["keep"] } }] });
    expect(back).not.toHaveProperty("snoozedUntil");
  });

  it("takes back a Send before the agent can see it, but not later", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    await reviews.send(id, "secret note");
    const holding = { ...api, reviews: reviewRepository(sql!) }, headers = { authorization: "Bearer secret" }, address = "https://tools.example/api/reviews";
    expect(await (await handleReviews(new Request(`${address}?state=sent`, { headers }), holding)).json()).toEqual({ rounds: [] });
    expect(await (await handleReviews(new Request(`${address}?state=open`, { headers }), holding)).json()).toMatchObject({ rounds: [{ id, state: "open" }] });
    const seen = JSON.stringify(await (await handleReview(new Request(`${address}/${id}`, { headers }), id, holding)).json());
    expect(seen).toContain('"state":"open"');
    expect(seen).not.toMatch(/secret note|"answer"|sentAt/);
    expect((await handleReview(new Request(`${address}/${id}`, { method: "POST", headers, body: JSON.stringify({ action: "delivered" }) }), id, holding)).status).toBe(409);

    await reviews.undo(id);
    expect(await reviews.get(id)).toMatchObject({ state: "open", note: "secret note", items: [{ answer: { picks: ["keep"] } }] });
    await reviews.send(id, "");
    await sql!`update tools.review_rounds set sent_at = now() - interval '11 seconds'`;
    await expect(reviews.undo(id)).rejects.toThrow("too late");
    await reviews.markDelivered(id);
    await expect(reviews.undo(id)).rejects.toThrow(ReviewConflict);
  });

  it("refuses an agent action when Max sends while its body still arrives", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    const holding = { ...api, reviews: reviewRepository(sql!) };
    for (const action of [{ action: "delivered" }, { action: "close", outcomes: { "caption-1": "Posted." } }, { action: "cancel" }]) {
      const body = new ReadableStream({ async pull(stream) { await reviews.send(id, ""); stream.enqueue(new TextEncoder().encode(JSON.stringify(action))); stream.close(); } }, { highWaterMark: 0 });
      const request = new Request(`https://tools.example/api/reviews/${id}`, { method: "POST", headers: { authorization: "Bearer secret" }, body, duplex: "half" } as RequestInit);
      expect((await handleReview(request, id, holding)).status, action.action).toBe(409);
      await reviews.undo(id);
    }
    expect(await reviews.get(id)).toMatchObject({ state: "open", items: [{ answer: { picks: ["keep"] } }] });
  });

  it("waits for an Undo that is still being saved before an agent reads", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    await reviews.send(id, "");
    await sql!`update tools.review_rounds set sent_at = now() - interval '5 seconds'`;
    const other = postgres(databaseUrl!, { max: 3 }), agent = reviewRepository(other, 1000);
    const blocked = async (kind: string, count: number) => {
      for (let tries = 0; (await other`select 1 from pg_locks where not granted and locktype = ${kind}`).length < count; tries++) {
        if (tries > 200) throw new Error(`Nothing waits for a ${kind} lock.`);
        await new Promise((next) => setTimeout(next, 10));
      }
    };
    try {
      let undo: Promise<void> | undefined, reads: Promise<unknown> | undefined;
      await sql!.begin(async (tx) => {
        await tx`select 1 from tools.review_rounds where id = ${id} for update`;
        undo = reviews.undo(id);
        await blocked("transactionid", 1);
        reads = Promise.all([agent.forAgent(id), agent.find({ state: "sent" })]);
        await blocked("advisory", 2);
      });
      await undo;
      expect(await reads).toMatchObject([{ state: "open" }, []]);
    } finally { await other.end(); }
  });

  it("sends only the answers that Max sees", async () => {
    const { id } = await reviews.ask(parseReviewRound(round({ items: [rate, script] })));
    const keep = { picks: ["keep"], comment: "" }, text = { picks: [], comment: "", versions: { end: "b" }, notes: [{ id: "n1", line: "hook", version: "a", start: 4, end: 9, tag: "question", comment: "Why ducks?" }] };
    await reviews.saveDraft(id, "caption-1", keep);
    await reviews.saveDraft(id, "script", text);
    const seen = Object.fromEntries((await reviews.get(id))!.items.map((item) => [item.id, item.answer]));
    await reviews.saveDraft(id, "caption-1", { picks: ["drop"], comment: "" });
    await expect(reviews.send(id, "", seen)).rejects.toThrow("another tab");
    await expect(reviews.send(id, "", { script: text })).rejects.toThrow("another tab");
    expect(await reviews.get(id)).toMatchObject({ state: "open" });
    await reviews.saveDraft(id, "caption-1", keep);
    // Both the saved form and what the page still holds from typing count as the same answer.
    await reviews.send(id, "", seen);
    await reviews.undo(id);
    await reviews.send(id, "", { "caption-1": { ...keep, comment: " " }, script: text });
    expect(await reviews.get(id)).toMatchObject({ state: "sent" });
  });

  describe("open in two tabs", () => {
    const approval = { picks: ["approve"], comment: "" }, rejection = { picks: ["reject"], comment: "" }, both = { picks: ["approve"], comment: "after lunch" }, cleared = { picks: [], comment: "" };
    const answer = async (id: string) => (await reviews.get(id))!.items[0]!.answer;
    const open = async () => (await reviews.ask(parseReviewRound(round({ items: [approve, { ...approve, id: "deploy" }] })))).id;
    const base = async (id: string, key = "merge") => (await reviews.get(id))!.revisions![key]!;
    const save = async (roundId: string, answer: unknown, base: string, id = randomUUID(), mine: string[] = []) => (await pages.saveReviewDraft({ data: { roundId, itemId: "merge", answer, write: { id, base, mine } } as never })) as { saved?: { draft: unknown; revision: string; unseen?: true }; conflict?: Record<string, { draft: unknown; revision: string }>; refused?: string };
    const action = async (id: string) => ({ id: randomUUID(), base: await base(id, ":round") });
    const saveNote = async (roundId: string, note: string, base: string, mine: string[] = []) => (await pages.saveReviewNote({ data: { roundId, note, write: { id: randomUUID(), base, mine } } })) as Awaited<ReturnType<typeof save>>;
    beforeEach(() => { server.reviews = reviews; });

    it("never replaces a newer answer with one from a tab that has not seen it", async () => {
      const id = await open(), first = (await save(id, approval, await base(id))).saved!;
      const second = (await save(id, rejection, first.revision)).saved!;
      // The other tab still shows the approval, and only its comment changed.
      const refused = await save(id, both, first.revision);
      expect(await answer(id)).toEqual(rejection);
      expect(refused).toEqual({ conflict: { merge: { draft: rejection, revision: second.revision } } });
      expect(await pages.sendReview({ data: { roundId: id, note: "", answers: { merge: both }, action: await action(id) } })).toEqual(refused);
      expect(await reviews.get(id)).toMatchObject({ state: "open" });
      // Max saw the rejection and chose the other one.
      expect((await save(id, both, second.revision)).saved!.draft).toEqual(both);
    });

    it("gives the same answer a new revision each time it is saved again", async () => {
      const id = await open(), before = (await save(id, rejection, await base(id))).saved!;
      const between = (await save(id, approval, before.revision)).saved!;
      const after = (await save(id, rejection, between.revision)).saved!;
      expect(after.revision).not.toBe(before.revision);
      expect((await save(id, both, before.revision)).conflict).toEqual({ merge: after });
    });

    it("lets only one of two saves at the same moment through", async () => {
      const id = await open(), start = await base(id);
      const results = await Promise.all([save(id, approval, start), save(id, rejection, start)]);
      expect(results.filter((result) => result.conflict)).toHaveLength(1);
      expect(results.find((result) => result.saved)!.saved!.draft).toEqual(await answer(id));
    });

    it("knows this page's own saves without a reply, and lets none arrive after a newer one", async () => {
      const id = await open(), start = await base(id), first = randomUUID(), again = randomUUID(), second = randomUUID();
      await save(id, approval, start, first);
      // The page got no reply. The same again changes nothing, and a newer one replaces it.
      expect((await save(id, { ...approval, comment: "  " }, start, again, [first])).saved).toEqual({ draft: approval, revision: await base(id) });
      const { saved } = await save(id, cleared, start, second, [first, again]);
      expect(saved!.draft).toBeNull();
      expect((await save(id, approval, start, first)).conflict).toEqual({ merge: saved });
      expect((await save(id, { picks: ["nothing like this"], comment: "" }, saved!.revision)).refused).toContain("not one of the options");
    });

    it("never lets a save arrive after the correction that takes it back, also when that says what is already saved", async () => {
      const id = await open(), late = randomUUID();
      const { revision: start } = (await save(id, rejection, await base(id))).saved!;
      // An approval is still on its way when Max goes back to the rejection.
      const corrected = (await save(id, rejection, start, randomUUID(), [late])).saved!;
      expect((await save(id, approval, start, late)).conflict).toEqual({ merge: corrected });
      expect(await answer(id)).toEqual(rejection);
      const note = (await saveNote(id, "Not on Friday.", await base(id, ":note"))).saved!;
      const kept = (await saveNote(id, "Not on Friday.", note.revision, [late])).saved!;
      expect((await saveNote(id, "", note.revision)).conflict).toEqual({ ":note": kept });
      expect(await pages.sendReview({ data: { roundId: id, note: "Not on Friday.", answers: { merge: rejection }, action: await action(id) } })).toMatchObject({ done: {} });
      expect(await reviews.get(id)).toMatchObject({ note: "Not on Friday.", items: [{ answer: rejection }, {}] });
    });

    it("protects the same answer from a tab that had not seen the saved one", async () => {
      const id = await open(), start = await base(id), { revision: seen } = (await save(id, rejection, start)).saved!;
      const own = randomUUID(), { unseen, ...again } = (await save(id, rejection, start, own)).saved!;
      expect([again.draft, unseen]).toEqual([rejection, true]);
      // The approval was sent when only the first rejection was there.
      expect((await save(id, approval, seen)).conflict).toEqual({ merge: again });
      // It is not this tab's own save, so another tab's newer answer is not taken for one.
      expect((await save(id, approval, start, randomUUID(), [own])).conflict).toEqual({ merge: again });
      const note = (await saveNote(id, "Not on Friday.", await base(id, ":note"))).saved!, { unseen: _, ...same } = (await saveNote(id, "Not on Friday.", "an older one")).saved!;
      expect((await saveNote(id, "Fine.", note.revision)).conflict).toEqual({ ":note": same });
    });

    it("lets no save from another tab replace an answer that this one has just confirmed", async () => {
      const id = await open(), { revision: start } = (await save(id, rejection, await base(id))).saved!;
      const confirmed = (await save(id, rejection, start)).saved!;
      expect((await save(id, approval, start)).conflict).toEqual({ merge: confirmed });
      const note = (await saveNote(id, "Not on Friday.", await base(id, ":note"))).saved!, again = (await saveNote(id, "Not on Friday.", note.revision)).saved!;
      expect((await saveNote(id, "Fine.", note.revision)).conflict).toEqual({ ":note": again });
      expect(await reviews.get(id)).toMatchObject({ note: "Not on Friday.", items: [{ answer: rejection }, {}] });
    });

    it.each(["a\0b", "half \ud83e"])("refuses text that the database cannot store: %j", async (text) => {
      const id = await open();
      expect((await save(id, { ...approval, comment: text }, await base(id))).refused).toContain("a character that cannot be saved");
      expect((await saveNote(id, text, await base(id, ":note"))).refused).toContain("a character that cannot be saved");
      expect((await save(id, { ...approval, comment: "\ud83e\udd86" }, await base(id))).saved!.draft).toEqual({ ...approval, comment: "\ud83e\udd86" });
    });

    it("works with rounds from before revisions, and with a server that writes without them during a deploy", async () => {
      const id = await open();
      await sql!`update tools.review_items set answer = ${sql!.json(approval)} where id = 'merge'`;
      await sql!`update tools.review_rounds set note = 'Old note.', revisions = null`;
      const seen = (await reviews.get(id))!;
      await sql!`update tools.review_items set answer = ${sql!.json(rejection)} where id = 'merge'`;
      expect((await save(id, both, seen.revisions!.merge!)).conflict).toMatchObject({ merge: { draft: rejection } });
      expect((await save(id, both, await base(id))).saved!.draft).toEqual(both);
      expect((await saveNote(id, "New note.", seen.revisions![":note"]!)).saved!.draft).toBe("New note.");
    });

    it("lets a page from before the update change nothing, and tells it to reload", async () => {
      const id = await open(), before = await reviews.get(id), old = (data: object) => ({ data: { roundId: id, ...data } }) as never;
      for (const change of [
        () => pages.saveReviewDraft(old({ itemId: "merge", answer: approval })), () => pages.saveReviewNote(old({ note: "Any day." })), () => pages.sendReview(old({ note: "Any day.", answers: {} })),
        () => pages.postponeReview(old({ note: "", later: true })), () => pages.postponeReview(old({ note: "", later: false })), () => pages.dismissReview(old({ note: "" })), () => pages.undoReview(old({}))
      ]) await expect(change()).rejects.toThrow("Copy what you wrote, then reload the page.");
      expect(await reviews.get(id)).toEqual(before);
    });

    it("keeps a newer note, and the round of a note alone", async () => {
      const id = await open(), start = await base(id, ":note");
      const { saved } = await saveNote(id, "Not on Friday.", start);
      expect(await saveNote(id, "Fine.", start)).toEqual({ conflict: { ":note": saved } });
      expect(await pages.sendReview({ data: { roundId: id, note: "", answers: {}, action: await action(id) } })).toEqual({ conflict: { ":note": saved } });
      expect((await call("", round())).status).toBe(409);
      await pages.postponeReview({ data: { roundId: id, later: true, until: new Date(Date.now() + 60_000).toISOString(), action: await action(id) } });
      expect(await reviews.get(id)).toMatchObject({ later: true, note: "Not on Friday." });
    });

    it("takes back only the snooze that the Undo belongs to", async () => {
      const id = await open(), until = new Date(Date.now() + 3_600_000);
      const snooze = async () => { const next = await action(id); await pages.postponeReview({ data: { roundId: id, later: true, until: until.toISOString(), action: next } }); return { kind: "snoozed", until, agoMs: 0, id: next.id } as const; };
      const first = await snooze();
      await reviews.saveNote(id, "ask Sam first");
      const second = await snooze();
      await expect(takeBack(id, first)).rejects.toThrow("Look at it again");
      expect(await reviews.get(id)).toMatchObject({ later: true, snoozedUntil: until.toISOString(), note: "ask Sam first" });
      await takeBack(id, second);
      expect(await reviews.get(id)).toMatchObject({ later: false, note: "ask Sam first" });
    });

    it("never opens a round again that the agent withdrew after a snooze", async () => {
      const id = await open(), next = await action(id);
      await reviews.postpone(id, true, undefined, next);
      await reviews.cancel(id);
      await expect(takeBack(id, { kind: "snoozed", until: new Date(), agoMs: 0, id: next.id })).rejects.toThrow("Look at it again");
      expect((await reviews.get(id))!.state).toBe("cancelled");
    });

    it("says how long ago a Send was that got no reply", async () => {
      const id = await open(), next = await action(id);
      await reviews.saveDraft(id, "merge", approval);
      await reviews.send(id, "", undefined, next);
      await sql!`update tools.review_rounds set sent_at = now() - interval '5 seconds'`;
      expect((await reviews.resolve(id, next) as { agoMs: number }).agoMs).toBeGreaterThanOrEqual(5000);
      // Another tab took it back, so it no longer counts.
      await reviews.undo(id);
      expect(await reviews.resolve(id, next)).toEqual({ last: undefined });
    });

    it("counts the time since the Send, not since the round was finished", async () => {
      const id = await open(), next = await action(id);
      await reviews.saveDraft(id, "merge", approval);
      await reviews.send(id, "", undefined, next);
      await sql!`update tools.review_rounds set sent_at = now() - interval '1 minute', state = 'done', closed_at = now()`;
      expect((await reviews.resolve(id, next) as { agoMs: number }).agoMs).toBeGreaterThanOrEqual(60_000);
    });

    it("says the same again when its own reply about a lost action was lost too", async () => {
      const id = await open(), next = await action(id), first = await reviews.resolve(id, next);
      expect(first).toEqual({ last: expect.any(String) });
      expect(await reviews.resolve(id, next)).toEqual(first);
      await reviews.postpone(id, true);
      expect(await reviews.resolve(id, next)).toEqual({ last: undefined });
    });

    it("marks only the Send finished that Max saw", async () => {
      const id = await open();
      await reviews.saveDraft(id, "merge", approval);
      await reviews.send(id, "");
      const late = await action(id);
      await reviews.undo(id);
      await reviews.send(id, "");
      expect(await pages.settleReview({ data: { roundId: id, action: late } })).toMatchObject({ refused: expect.stringContaining("Look at it again") });
      expect(await reviews.get(id)).toMatchObject({ state: "sent" });
      await expect(pages.settleReview({ data: { roundId: id } } as never)).rejects.toThrow("reload the page");
      expect(await pages.settleReview({ data: { roundId: id, action: await action(id) } })).toMatchObject({ done: {} });
      expect(await reviews.get(id)).toMatchObject({ state: "done" });
    });

    it("tells the agent the answers in the same form as before, and nothing of revisions", async () => {
      const id = await open();
      const known = Object.keys((await call(`/${id}`)).body);
      await save(id, both, await base(id));
      await saveNote(id, "Not on Friday.", await base(id, ":note"));
      const seen = async () => { const [listed, single] = [(await call("?key=my-app:captions")).body.rounds[0], (await call(`/${id}`)).body]; expect(listed).toEqual(single); return single; };
      expect(Object.keys(await seen())).toEqual(known);
      expect(JSON.stringify(await seen())).not.toMatch(/revision|after lunch|Friday/);
      await pages.sendReview({ data: { roundId: id, note: "Not on Friday.", answers: { merge: both }, action: await action(id) } });
      const sent = await seen();
      expect(Object.keys(sent).filter((key) => !known.includes(key)).sort()).toEqual(["answeredCount", "note", "sentAt"]);
      expect(sent).toMatchObject({ state: "sent", note: "Not on Friday.", answeredCount: 1 });
      expect(sent.items.map((item: { answer?: unknown }) => item.answer)).toEqual([both, undefined]);
      expect(JSON.stringify(sent)).not.toContain("revision");
    });

    it("sends a suggested edit that only adds a space", async () => {
      const { id } = await reviews.ask(parseReviewRound(round({ items: [script] })));
      const text = { picks: [], comment: "", notes: [{ id: "n1", line: "hook", version: "a", start: 4, end: 9, comment: "", rewrite: " ducks" }] };
      await reviews.saveDraft(id, "script", text);
      await reviews.send(id, "", { script: (await reviews.get(id))!.items[0]!.answer });
      expect((await call(`/${id}`)).body.items[0].answer.notes[0]).toMatchObject({ quote: "ducks", rewrite: " ducks" });
    });
  });

  it("never dismisses a round that was sent in another tab", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    await reviews.send(id, "");
    await expect(reviews.dismiss(id, "")).rejects.toThrow(ReviewConflict);
    expect(await reviews.get(id)).toMatchObject({ state: "sent" });
  });

  it("tells the agent once about a dismissal and its note, but not the drafts", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "secret draft" });
    await reviews.saveNote(id, "wrong captions");
    // The other tab does not show this note, so it cannot hand it over.
    await expect(reviews.dismiss(id, "")).rejects.toThrow(ReviewAnswersChanged);
    await reviews.dismiss(id, "wrong captions");
    const { body } = await call("?dismissal=pending");
    expect(body.rounds).toMatchObject([{ id, state: "cancelled", dismissal: "pending", note: "wrong captions" }]);
    expect(JSON.stringify(body)).not.toContain("secret draft");
    for (let repeat = 0; repeat < 2; repeat++) expect((await call(`/${id}`, { action: "delivered" })).body).toMatchObject({ state: "cancelled", dismissal: "delivered" });
    expect((await call("?dismissal=pending")).body.rounds).toEqual([]);
    expect((await call("?dismissal=other")).status).toBe(400);
  });

  it("lists the rounds whose thread to call, and how long each can still be taken back", async () => {
    const held = reviewRepository(sql!, 60_000), callback = "https://relay.t3.codes/v1/hooks/id/secret";
    const ask = async (key: string, changes = {}) => (await held.ask(parseReviewRound(round({ key, callback, ...changes })))).id;
    const sent = await ask("a:sent"), dismissed = await ask("a:dismissed"), silent = await ask("a:silent", { callback: undefined });
    await ask("a:open");
    expect(await held.awaitingCall()).toEqual([]);
    await held.send(sent, "Yes"); await held.dismiss(dismissed, ""); await held.send(silent, "Yes");
    const waiting = await held.awaitingCall();
    expect(waiting.map((item) => item.id).sort()).toEqual([sent, dismissed].sort());
    for (const { waitMs } of waiting) { expect(waitMs).toBeGreaterThan(50_000); expect(waitMs).toBeLessThanOrEqual(60_000); }
    await held.undo(sent);
    const now = reviewRepository(sql!, 0);
    expect(await now.awaitingCall()).toEqual([{ id: dismissed, key: "a:dismissed", callback, waitMs: 0 }]);
    await now.markDelivered(dismissed);
    expect(await now.awaitingCall()).toEqual([]);
  });

  it("keeps the callback from the pages, and forgets it once the thread knows", async () => {
    const callback = "https://relay.example/hooks/secret", ask = async (key: string) => (await call("", round({ key, callback }))).body.id as string;
    const stored = async () => (await sql!<{ callback: string | null }[]>`select callback from tools.review_rounds`).map((row) => row.callback);
    expect((await call("", round({ callback: "http://relay.example/hooks/secret" }))).status).toBe(400);
    const dismissed = await ask("my-app:a"), sent = await ask("my-app:b"), cancelled = await ask("my-app:c");
    expect((await call("?state=open")).body.rounds.map((item: { callback: string }) => item.callback)).toEqual([callback, callback, callback]);
    expect(JSON.stringify([await reviews.get(sent), await reviews.waiting(), await reviews.inbox()])).not.toContain("secret");
    await reviews.dismiss(dismissed, "");
    await reviews.send(sent, "fine");
    expect((await call(`/${sent}`)).body.callback).toBe(callback);
    for (const id of [dismissed, sent]) await call(`/${id}`, { action: "delivered" });
    await call(`/${cancelled}`, { action: "cancel" });
    expect(await stored()).toEqual([null, null, null]);
  });

  it("says nothing about a dismissal that Max can still take back, or about the agent's own cancellation", async () => {
    const held = reviewRepository(sql!, 60_000), { id } = await held.ask(parseReviewRound(round()));
    await held.dismiss(id, "");
    expect(await held.find({ dismissal: "pending" })).toEqual([]);
    expect(await held.forAgent(id)).not.toHaveProperty("dismissal");
    expect(await held.forAgent(id)).toMatchObject({ state: "open" });
    await expect(held.markDelivered(id)).rejects.toThrow("take it back");
    await held.undo(id);
    expect(await held.get(id)).not.toHaveProperty("dismissal");
    const own = await reviews.ask(parseReviewRound(round({ key: "my-app:own" })));
    await reviews.cancel(own.id);
    expect(await reviews.find({ dismissal: "pending" })).toEqual([]);
  });

  it("protects dismissal undo from a same-key retry during the hold", async () => {
    const held = reviewRepository(sql!, 60_000);
    const input = parseReviewRound(round());
    const { id } = await held.ask(input);
    await held.saveNote(id, "draft note");
    await held.dismiss(id, "draft note");
    await expect(held.ask(input)).rejects.toThrow(ReviewConflict);
    await held.undo(id);
    expect(await held.get(id)).toMatchObject({ state: "open", note: "draft note" });
    expect(await held.countOpen()).toBe(1);
  });

  it("takes back a dismissal, unless the agent has asked again", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveNote(id, "not now");
    await reviews.dismiss(id, "not now");
    await reviews.undo(id);
    expect(await reviews.get(id)).toMatchObject({ state: "open", note: "not now" });
    expect(await reviews.countOpen()).toBe(1);
    await reviews.dismiss(id, "not now");
    await reviews.ask(parseReviewRound(round()));
    await expect(reviews.undo(id)).rejects.toThrow("too late");
  });

  it("lets Max settle a round no agent will finish", async () => {
    const { id } = await reviews.ask(parseReviewRound(round()));
    await reviews.saveDraft(id, "caption-1", { picks: ["keep"], comment: "" });
    await reviews.send(id, "");
    await reviews.settle(id);
    expect((await reviews.inbox())[0]).toMatchObject({ id, state: "done", answeredCount: 1 });
  });
});
