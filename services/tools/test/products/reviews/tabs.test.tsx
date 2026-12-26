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
vi.mock("@tanstack/react-start", async (original) => {
  const createServerFn = () => {
    let check = (input: unknown) => input;
    const chain = { middleware: () => chain, validator: (validator: typeof check) => { check = validator; return chain; }, handler: (handler: (call: { data: unknown }) => unknown) => async (call?: { data: unknown }) => handler({ data: check(call?.data) }) };
    return chain;
  };
  return { ...await original<object>(), createServerFn, getGlobalStartContext: () => ({ runtime: { reviews: server.reviews } }) };
});
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => undefined, clearCache: () => undefined, navigate: async () => undefined }), Link: ({ children }: { children: unknown }) => children, notFound: () => new Error("not found") }));
const { RoundView, takeBack } = await import("../../../products/reviews/round.js");
const { Toaster } = await import("../../../platform/ui/components/ui/toast.js");

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;
const reviews = sql ? reviewRepository(sql, 0) : undefined as never;
const approved = { picks: ["approve"], comment: "" }, rejected = { picks: ["reject"], comment: "" };
const approval = (id: string) => ({ id, type: "approve", title: `Merge ${id}?`, approve: "Merges it.", reject: "Closes it." });

/** The server does what it was asked, and the reply never arrives. */
const lose = new Set<keyof ReviewRepository>();
let running = 0, host: HTMLElement, root: Root | undefined;
const done = vi.fn();

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.review_rounds cascade`; });
  server.reviews = new Proxy(reviews, { get: (target, name: keyof ReviewRepository) => typeof target[name] !== "function" ? target[name] : async (...args: unknown[]) => {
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
afterEach(async () => { lose.clear(); await close(); host?.remove(); vi.resetAllMocks(); vi.unstubAllGlobals(); });
afterAll(async () => { await sql?.end(); });

const ask = async (items: unknown[] = [approval("a"), approval("b")]) => (await reviews.ask(parseReviewRound({ key: "my-app:merge", project: "my-app", thread: "thread-1", title: "Merges", next: "Merges them.", ifUnanswered: "Nothing is merged.", items }))).id;
async function open(id: string) {
  const round = (await reviews.get(id))!;
  root = createRoot(host);
  await act(async () => root!.render(<Toaster timeout={0}><RoundView round={round} history={{}} current onDone={done} /></Toaster>));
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
    await reviews.postpone(id, true, undefined, handled.until);
    await takeBack(id, handled).catch(() => undefined);
    expect(await saved(id)).toMatchObject({ later: true, snoozedUntil: handled.until.toISOString() });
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
    expect(await old(() => pages.dismissReview({ data: { roundId: id, note: "Any day." } }))).toBe("refused");
    expect(await saved(id)).toMatchObject({ state: "open", note: "" });
    expect((await saved(id)).items[0]!.answer).toBeUndefined();
  });
});

/** Another tab that has seen the saved note writes this one. */
async function otherNote(id: string, note: string) { await reviews.saveNote(id, note); }
