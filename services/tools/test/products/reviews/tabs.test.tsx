// @vitest-environment jsdom
import postgres from "postgres";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { parseReviewRound } from "../../../products/reviews/domain.js";
import { handleReview } from "../../../products/reviews/http.js";
import { reviewRepository, type ReviewRepository } from "../../../products/reviews/repository.js";

/** The page of one tab on the real server functions and database. The other tab writes to the repository directly. */
const server = vi.hoisted(() => ({ reviews: undefined as unknown }));
const router = vi.hoisted(() => ({ invalidate: vi.fn(async () => undefined), clearCache: () => undefined, navigate: async () => undefined }));
vi.mock("@tanstack/react-start", async (original) => {
  const createServerFn = () => {
    let check = (input: unknown) => input;
    const chain = { middleware: () => chain, validator: (validator: typeof check) => { check = validator; return chain; }, handler: (handler: (call: { data: unknown }) => unknown) => async (call?: { data: unknown }) => handler({ data: check(call?.data) }) };
    return chain;
  };
  return { ...await original<object>(), createServerFn, getGlobalStartContext: () => ({ runtime: { reviews: server.reviews } }) };
});
vi.mock("@tanstack/react-router", () => ({ useRouter: () => router, Link: ({ children }: { children: unknown }) => children, notFound: () => new Error("not found") }));
const { ReviewRoundPage, RoundView, takeBack } = await import("../../../products/reviews/round.js");
const { ReviewFeed } = await import("../../../products/reviews/feed.js");
const { Toaster } = await import("../../../platform/ui/components/ui/toast.js");

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;
const reviews = sql ? reviewRepository(sql, 0) : undefined as never;
const approved = { picks: ["approve"], comment: "" }, rejected = { picks: ["reject"], comment: "" };
const approval = (id: string) => ({ id, type: "approve", title: `Merge ${id}?`, approve: "Merges it.", reject: "Closes it." });

/** The server does what it was asked, and the reply never arrives. */
const lose = new Set<string>();
/** Nothing reaches the server. */
let offline = false;
/** The request is on its way until the test lets it arrive. */
const delayed = new Map<string, Promise<void>>();
/** Sees each call first and can answer in its place. */
let intercept: ((name: string, run: () => Promise<unknown>) => void) | undefined, release = () => undefined as void;
let running = 0, host: HTMLElement, root: Root | undefined;
const done = vi.fn();

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.review_rounds cascade`; });
  server.reviews = new Proxy(reviews, { get: (target, name: keyof ReviewRepository) => typeof target[name] !== "function" ? target[name] : async (...args: unknown[]) => {
    if (offline) throw new Error("The connection was lost.");
    intercept?.(name, async () => (target[name] as (...args: unknown[]) => unknown)(...args));
    const arrives = delayed.get(name);
    if (arrives) { delayed.delete(name); await arrives; }
    running++;
    try {
      const result = await (target[name] as (...args: unknown[]) => unknown)(...args);
      if (lose.delete(name)) throw new Error("The connection was lost.");
      return result;
    } finally { running--; }
  } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  window.matchMedia ??= (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  host = document.body.appendChild(document.createElement("div"));
});
beforeEach(() => { router.invalidate.mockImplementation(async () => undefined); });
afterEach(async () => { lose.clear(); delayed.clear(); offline = false; await close(); host?.remove(); vi.resetAllMocks(); vi.unstubAllGlobals(); });
afterAll(async () => { await sql?.end(); });

const ask = async (items: unknown[] = [approval("a"), approval("b")]) => (await reviews.ask(parseReviewRound({ key: "my-app:merge", project: "my-app", thread: "thread-1", title: "Merges", next: "Merges them.", ifUnanswered: "Nothing is merged.", items }))).id;
async function open(id: string) {
  const round = (await reviews.get(id))!;
  root = createRoot(host);
  await act(async () => root!.render(<Toaster timeout={0}><RoundView round={round} history={{}} current onDone={done} reload={async () => undefined} /></Toaster>));
}
async function close() { await act(async () => root?.unmount()); root = undefined; }
/** Until the page has nothing left to ask the server. */
const settle = () => act(async () => { do await new Promise((next) => setTimeout(next, 30)); while (running); });
const field = (label: string) => [...document.querySelectorAll("textarea")].find((element) => element.getAttribute("aria-label") === label || element.labels?.[0]?.textContent?.startsWith(label))!;
const NOTE_FIELD = "Anything about the whole review";
async function write(label: string, value: string) {
  await act(async () => {
    field(label).focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { field(label).blur(); });
  await settle();
}
const touch = async (label: string) => { await act(async () => { field(label).focus(); field(label).blur(); }); await settle(); };
/** Holds the next request of this name back until the returned function runs. */
function delay(name: string) { let arrive!: () => void; delayed.set(name, new Promise((next) => { arrive = next; })); return arrive; }
const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().replace(/^\d/, "").startsWith(name))!;
async function click(name: string, within?: ParentNode) { await act(async () => { button(name, within).click(); }); await settle(); }
const answersFor = (id: string) => document.querySelector(`[role=group][aria-label="Answer for Merge ${id}?"]`)!;
const versions = (what: "answer" | "note") => document.querySelector(`[role=alert][aria-label="Two versions of this ${what}"]`);
const saved = async (id: string) => (await reviews.get(id))!;
/** What the agent reads once Max has sent the round. */
async function payload(id: string) {
  const response = await handleReview(new Request(`https://tools.example/api/reviews/${id}`, { headers: { authorization: "Bearer secret" } }), id, { reviews, agentToken: "secret", publicOrigin: "https://tools.example" });
  return await response.json() as { state: string; note: string; items: { id: string; answer?: unknown }[] };
}

describe.skipIf(!sql)("a review that is open in two tabs", () => {
  it("never repeats a save after a lost reply once another tab has decided again", async () => {
    const id = await ask();
    await reviews.saveDraft(id, "a", rejected);
    await open(id);
    lose.add("saveDraft");
    await click("Approve", answersFor("a"));
    expect((await saved(id)).items[0]!.answer).toEqual(approved);
    // The other tab sees the approval and rejects, with the same content as before.
    await reviews.saveDraft(id, "a", rejected);
    await act(async () => { field("Comment for Merge a?").focus(); field("Comment for Merge a?").blur(); });
    await settle();
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
    expect(versions("answer")!.textContent).toMatch(/Saved there\s*Reject.*not saved\s*Approve/s);
    await click("Use the saved one");
    await click("Send");
    await click("Send anyway");
    expect(await payload(id)).toMatchObject({ state: "sent", items: [{ id: "a", answer: rejected }, { id: "b" }] });
  });

  it("never gives the agent a note from another tab with a dismissal", async () => {
    const id = await ask();
    await open(id);
    await otherNote(id, "Not finished yet.");
    await click("Dismiss");
    expect(await saved(id)).toMatchObject({ state: "open", note: "Not finished yet." });
    expect(versions("note")).not.toBeNull();
    await click("Use this page's");
    await click("Dismiss");
    expect(await saved(id)).toMatchObject({ state: "cancelled", dismissal: "pending", note: "" });
  });

  it("does the same for the note", async () => {
    const id = await ask();
    await otherNote(id, "Not on Friday.");
    await open(id);
    lose.add("saveNote");
    await write(NOTE_FIELD, "Any day.");
    await otherNote(id, "Not on Friday.");
    await act(async () => { field(NOTE_FIELD).focus(); field(NOTE_FIELD).blur(); });
    await settle();
    expect((await saved(id)).note).toBe("Not on Friday.");
    expect(versions("note")).not.toBeNull();
  });

  it("keeps the other tab's decision when it went back to what the lost save said", async () => {
    const id = await ask();
    await open(id);
    lose.add("saveDraft");
    await click("Reject", answersFor("a"));
    offline = true;
    await click("Approve", answersFor("a"));
    // The other tab sees the rejection, changes it, and changes it back.
    await reviews.saveDraft(id, "a", approved);
    await reviews.saveDraft(id, "a", rejected);
    offline = false;
    await touch("Comment for Merge a?");
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
    expect(versions("answer")!.textContent).toMatch(/Saved there\s*Reject.*not saved\s*Approve/s);
    await click("Use the saved one");
    await click("Send");
    await click("Send anyway");
    expect(await payload(id)).toMatchObject({ state: "sent", items: [{ id: "a", answer: rejected }, { id: "b" }] });
  });

  it("does the same for the note when the other tab went back to it", async () => {
    const id = await ask();
    await open(id);
    lose.add("saveNote");
    await write(NOTE_FIELD, "Not on Friday.");
    offline = true;
    await write(NOTE_FIELD, "Any day.");
    await otherNote(id, "Any day but Friday.");
    await otherNote(id, "Not on Friday.");
    offline = false;
    await touch(NOTE_FIELD);
    expect((await saved(id)).note).toBe("Not on Friday.");
    await click("Use the saved one");
    await click("Send");
    await click("Send anyway");
    expect(await payload(id)).toMatchObject({ state: "sent", note: "Not on Friday." });
  });

  it("asks nothing when both tabs say the same", async () => {
    const id = await ask();
    await open(id);
    await reviews.saveDraft(id, "a", approved);
    await click("Approve", answersFor("a"));
    expect(versions("answer")).toBeNull();
    await click("Reject", answersFor("a"));
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
  });

  it("never releases an approval that was taken back while a Send was on its way", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    await open(id);
    const send = delay("send");
    await click("Send");
    await reviews.send(id, "");
    await reviews.undo(id);
    send();
    await settle();
    expect(await payload(id)).toMatchObject({ state: "open", items: [{ id: "a" }] });
    expect(done).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("in another tab");
    // Max looks at it again, and now he does send it.
    await close();
    await open(id);
    await click("Send");
    expect(await payload(id)).toMatchObject({ state: "sent", items: [{ answer: approved }] });
  });

  it.each(["send", "dismiss"] as const)("never takes back a later %s with an Undo that was on its way", async (later) => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    await open(id);
    await click("Send");
    const arrive = delay("undo"), undo = takeBack(id, done.mock.calls[0]![0]).catch(() => undefined);
    await reviews.undo(id);
    await (later === "send" ? reviews.send(id, "") : reviews.dismiss(id, ""));
    arrive();
    await undo;
    expect((await saved(id)).state).toBe(later === "send" ? "sent" : "cancelled");
  });

  it.each(["send", "dismiss"] as const)("never lets an approval that was on its way arrive after a %s was taken back", async (action) => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", rejected);
    await open(id);
    const arrive = delay("saveDraft");
    await click("Approve", answersFor("a"));
    await (action === "send" ? reviews.send(id, "") : reviews.dismiss(id, ""));
    await reviews.undo(id);
    arrive();
    await settle();
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
    expect(versions("answer")).not.toBeNull();
  });

  it("says that nobody knows whether a Send arrived when another tab went on before the page could ask", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    await open(id);
    lose.add("send");
    intercept = (name) => { if (name === "resolve") { intercept = undefined; throw new Error("The connection was lost."); } };
    await click("Send");
    expect((await saved(id)).state).toBe("sent");
    await reviews.settle(id);
    await vi.waitFor(async () => { await settle(); expect(document.body.textContent).toContain("not known whether this happened"); }, 5_000);
    expect(document.body.textContent).not.toContain("not sent");
    expect(done).not.toHaveBeenCalled();
  }, 15_000);

  it("shows that a Send arrived when only its reply was lost", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    await open(id);
    lose.add("send");
    await click("Send");
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ kind: "sent" }));
    expect(document.body.textContent).not.toContain("not sent");
    await takeBack(id, done.mock.calls[0]![0]);
    expect(await payload(id)).toMatchObject({ state: "open" });
  });

  it("says that it is not known yet whether a Send arrived, until the server answers", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    await open(id);
    offline = true;
    await click("Send");
    expect(document.body.textContent).toContain("not known yet");
    expect(document.body.textContent).not.toContain("not sent");
    expect(field("Comment for Merge a?").matches(":disabled")).toBe(true);
    offline = false;
    await vi.waitFor(async () => { await settle(); expect(document.body.textContent).toContain("not sent"); }, 5_000);
    expect(document.body.textContent).not.toContain("not known yet");
    expect(field("Comment for Merge a?").matches(":disabled")).toBe(false);
  }, 15_000);

  it("never sends later what it said was not sent", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    await open(id);
    let late: Promise<unknown> | undefined;
    // The connection drops while the request waits somewhere. It arrives after the page has asked what happened.
    intercept = (name, run) => { if (name !== "send") return; intercept = undefined; late = new Promise((next) => { release = () => next(run().catch(() => undefined)); }); throw new Error("The connection was lost."); };
    await click("Send");
    expect(document.body.textContent).toContain("not sent");
    release();
    await late;
    expect(await payload(id)).toMatchObject({ state: "open" });
  });

  it("never lets an approval arrive after Max went back to the rejection", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", rejected);
    await open(id);
    let late: Promise<unknown> | undefined;
    // The connection drops while the approval waits somewhere. It arrives after the correction was saved.
    intercept = (name, run) => { if (name !== "saveDraft") return; intercept = undefined; late = new Promise((next) => { release = () => next(run().catch(() => undefined)); }); throw new Error("The connection was lost."); };
    await click("Approve", answersFor("a"));
    await click("Reject", answersFor("a"));
    if (!(await saved(id)).items[0]!.answer) await click("Reject", answersFor("a"));
    expect(late).toBeDefined();
    release();
    await late;
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
    await click("Send");
    expect(await payload(id)).toMatchObject({ state: "sent", items: [{ answer: rejected }] });
  });

  it("keeps the saved rejection that Max chose, also when another tab's approval arrives after that", async () => {
    const id = await ask([approval("a")]);
    await open(id);
    const base = (await saved(id)).revisions!.a!;
    await reviews.saveDraft(id, "a", rejected, { id: crypto.randomUUID(), base, mine: [] });
    const shown = (await saved(id)).revisions!.a!;
    await write("Comment for Merge a?", "first look at CI");
    expect(versions("answer")).not.toBeNull();
    await click("Use the saved one");
    // It was sent when the rejection was the newest answer.
    await expect(reviews.saveDraft(id, "a", approved, { id: crypto.randomUUID(), base: shown, mine: [] })).rejects.toThrow("another tab");
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
  });

  it("asks before an approval replaces a rejection from another tab that came in between", async () => {
    const id = await ask([approval("a")]);
    await open(id);
    const arrive = delay("saveDraft");
    await act(async () => { button("Reject", answersFor("a")).click(); });
    await act(async () => { button("Approve", answersFor("a")).click(); });
    await reviews.saveDraft(id, "a", rejected, { id: crypto.randomUUID(), base: (await saved(id)).revisions!.a!, mine: [] });
    arrive();
    await settle();
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
    expect(versions("answer")).not.toBeNull();
  });

  it("saves a rejection that agrees with the one a conflict brings", async () => {
    const id = await ask([approval("a")]);
    await open(id);
    const arrive = delay("saveDraft");
    await act(async () => { button("Approve", answersFor("a")).click(); });
    await reviews.saveDraft(id, "a", rejected, { id: crypto.randomUUID(), base: (await saved(id)).revisions!.a!, mine: [] });
    const seen = (await saved(id)).revisions!.a!;
    await act(async () => { button("Reject", answersFor("a")).click(); });
    arrive();
    await settle();
    expect(versions("answer")).toBeNull();
    // The other tab's approval, sent before that, arrives now.
    await expect(reviews.saveDraft(id, "a", approved, { id: crypto.randomUUID(), base: seen, mine: [] })).rejects.toThrow("another tab");
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
  });

  it("does not say that a change is not saved when only the reply was lost", async () => {
    const id = await ask([approval("a")]);
    await open(id);
    lose.add("saveDraft");
    await click("Approve", answersFor("a"));
    expect((await saved(id)).items[0]!.answer).toEqual(approved);
    expect(document.body.textContent).toContain("not known whether your last change was saved");
    expect(document.body.textContent).not.toMatch(/not saved/i);
    lose.add("saveDraft");
    await act(async () => { root!.render(<Toaster timeout={0}><p>Another page</p></Toaster>); });
    await settle();
    expect(document.body.textContent).toContain("Not known yet whether this was saved: Merges");
    expect(document.body.textContent).not.toMatch(/not saved/i);
  });

  it("says that an Undo worked when only the page after it does not load", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    const round = await saved(id);
    root = createRoot(host);
    await act(async () => root!.render(<Toaster timeout={0}><ReviewRoundPage round={round} history={{}} /></Toaster>));
    await click("Send");
    router.invalidate.mockRejectedValueOnce(new Error("offline"));
    await click("Undo");
    expect((await saved(id)).state).toBe("open");
    expect(document.body.textContent).toContain("Undone");
    expect(document.body.textContent).not.toContain("not undone");
  });

  it("saves a correction by itself when the save before it lost its reply", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", rejected);
    await open(id);
    const arrive = delay("saveDraft");
    lose.add("saveDraft");
    await act(async () => { button("Approve", answersFor("a")).click(); });
    await act(async () => { button("Reject", answersFor("a")).click(); });
    arrive();
    await settle();
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
    expect(document.body.textContent).not.toContain("not saved yet");
  });

  it("marks only the Send finished that the question was about", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    await reviews.send(id, "");
    await open(id);
    await click("Mark finished");
    await reviews.undo(id);
    await reviews.send(id, "");
    // The refresh shows the later Send while the question is still open.
    const later = await saved(id);
    await act(async () => root!.render(<Toaster timeout={0}><RoundView round={later} history={{}} current onDone={done} reload={async () => undefined} /></Toaster>));
    await click("Mark finished", document.querySelector("[role=alertdialog]")!);
    expect((await saved(id)).state).toBe("sent");
    expect(document.body.textContent).toContain("Look at it again");
    await click("Mark finished");
    await click("Mark finished", document.querySelector("[role=alertdialog]")!);
    expect((await saved(id)).state).toBe("done");
  });

  it("offers Undo again on the page of one review when neither the Undo nor the first answer about it arrived", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    const round = await saved(id);
    root = createRoot(host);
    await act(async () => root!.render(<Toaster timeout={0}><ReviewRoundPage round={round} history={{}} /></Toaster>));
    await click("Send");
    expect((await saved(id)).state).toBe("sent");
    intercept = (name) => { if (name === "undo") { intercept = undefined; throw new Error("The connection was lost."); } };
    lose.add("resolve");
    await click("Undo");
    await vi.waitFor(async () => { await settle(); expect(document.body.textContent).toContain("This was not undone"); }, 4_000);
    expect((await saved(id)).state).toBe("sent");
    await click("Undo");
    expect((await saved(id)).state).toBe("open");
  }, 15_000);

  it("brings a review back in the inbox when only the reply to its Undo was lost", async () => {
    const id = await ask([approval("a")]);
    await reviews.saveDraft(id, "a", approved);
    vi.stubGlobal("scrollTo", () => undefined);
    const feed = async () => { const waiting = await reviews.waiting(); return { rounds: await reviews.inbox(), waiting: waiting.map((round) => ({ round, history: {} })), startedAt: performance.now() }; };
    const show = async () => { const next = await feed(); await act(async () => root!.render(<Toaster timeout={0}><ReviewFeed folder="inbox" feed={next} reload={show} /></Toaster>)); };
    root = createRoot(host);
    await show();
    await click("Send");
    expect((await saved(id)).state).toBe("sent");
    // This one never arrives, so nothing changed and Undo is there again.
    intercept = (name) => { if (name === "undo") { intercept = undefined; throw new Error("The connection was lost."); } };
    await click("Undo");
    expect(document.body.textContent).toContain("not undone");
    expect((await saved(id)).state).toBe("sent");
    await act(async () => { document.querySelectorAll<HTMLElement>("[data-slot=toast-close], [aria-label=Close], [aria-label=Dismiss]").forEach((close) => close.click()); });
    lose.add("undo");
    await click("Undo");
    expect((await saved(id)).state).toBe("open");
    // The list loads again after that.
    await vi.waitFor(async () => { await settle(); expect(button("Send")).toBeDefined(); }, 4_000);
  });

  it("saves the other items and its own correction when one save always fails", async () => {
    const id = await ask();
    await open(id);
    await write("Comment for Merge a?", "bad\0");
    await write("Comment for Merge b?", "good");
    await write(NOTE_FIELD, "note");
    expect(await saved(id)).toMatchObject({ note: "note", items: [{}, { answer: { comment: "good" } }] });
    await write("Comment for Merge a?", "bad");
    expect((await saved(id)).items[0]!.answer).toEqual({ picks: [], comment: "bad" });
    expect(document.body.textContent).not.toContain("not saved yet");
  });

  it("says that a suggested edit was not sent when it differs by a space", async () => {
    const id = await ask([{ id: "a", type: "document", title: "Script", document: { sections: [{ id: "s", lines: [{ id: "l", text: "Add cream now." }] }] } }]);
    const edit = (rewrite: string) => ({ picks: [], comment: "", notes: [{ id: "n", line: "l", version: "a", start: 4, end: 9, comment: "", rewrite }] });
    await reviews.saveDraft(id, "a", edit("milk"));
    await open(id);
    await act(async () => { document.querySelector<HTMLElement>("mark")!.click(); });
    offline = true;
    await write("Replace with", " milk");
    await close();
    await reviews.send(id, "");
    offline = false;
    await open(id);
    expect(document.querySelector("[role=alert][aria-label='Not sent']")).not.toBeNull();
  });

  it("sees no conflict after the lost reply to a clear", async () => {
    const id = await ask();
    await reviews.saveDraft(id, "a", approved);
    await open(id);
    lose.add("saveDraft");
    await click("Approve", answersFor("a"));
    expect((await saved(id)).items[0]!.answer).toBeUndefined();
    await click("Reject", answersFor("a"));
    expect(versions("answer")).toBeNull();
    expect((await saved(id)).items[0]!.answer).toEqual(rejected);
  });

  it("takes back only its own snooze, also when a later one ends at the same time", async () => {
    const id = await ask();
    await open(id);
    await click("Snooze");
    const times = [...document.querySelectorAll("[data-slot=dialog-content] button")] as HTMLButtonElement[];
    await act(async () => { times.find((element) => element.textContent!.includes("Next week"))!.click(); });
    await settle();
    const handled = done.mock.calls[0]![0];
    expect(handled.kind).toBe("snoozed");
    // The other tab brings the round back and snoozes it again, also until next week.
    await reviews.postpone(id, false);
    await reviews.postpone(id, true, handled.until);
    await takeBack(id, handled).catch(() => undefined);
    expect(await saved(id)).toMatchObject({ later: true, snoozedUntil: handled.until.toISOString() });
  });

  it("lets a page from before the update bring back nothing that was cleared before it either", async () => {
    const id = await ask(), pages = await import("../../../products/reviews/server-functions.js");
    await expect(pages.saveReviewDraft({ data: { roundId: id, itemId: "a", answer: approved } as never })).rejects.toThrow("reload the page");
    await expect(pages.sendReview({ data: { roundId: id, note: "Any day.", answers: {} } as never })).rejects.toThrow("reload the page");
    expect(await saved(id)).toMatchObject({ state: "open", note: "" });
    expect((await saved(id)).items[0]!.answer).toBeUndefined();
  });

  it("lets a page from before the update bring back neither an answer nor a note that was cleared", async () => {
    const id = await ask(), pages = await import("../../../products/reviews/server-functions.js");
    await reviews.saveDraft(id, "a", approved);
    await reviews.saveDraft(id, "a", { picks: [], comment: "" });
    await otherNote(id, "Any day.");
    await otherNote(id, "");
    const old = async (call: () => Promise<unknown>) => call().then(() => "saved", () => "refused");
    expect(await old(() => pages.saveReviewDraft({ data: { roundId: id, itemId: "a", answer: approved } as never }))).toBe("refused");
    expect(await old(() => pages.sendReview({ data: { roundId: id, note: "Any day.", answers: {} } as never }))).toBe("refused");
    expect(await old(() => pages.dismissReview({ data: { roundId: id, note: "Any day." } as never }))).toBe("refused");
    expect(await saved(id)).toMatchObject({ state: "open", note: "" });
    expect((await saved(id)).items[0]!.answer).toBeUndefined();
  });
});

/** Another tab that has seen the saved note writes this one. */
async function otherNote(id: string, note: string) { await reviews.saveNote(id, note); }
