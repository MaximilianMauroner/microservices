// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewAnswer, ReviewItem, ReviewRound } from "../../../products/reviews/domain.js";

const server = vi.hoisted(() => ({
  addReviewPicture: vi.fn(), getReviewInbox: vi.fn(), dismissReview: vi.fn(), markReviewRead: vi.fn(), postponeReview: vi.fn(), saveReviewDraft: vi.fn(), saveReviewNote: vi.fn(), sendReview: vi.fn(), settleReview: vi.fn(), undoReview: vi.fn(), resolveReviewAction: vi.fn()
}));
vi.mock("../../../products/reviews/server-functions.js", () => server);
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => undefined, clearCache: () => undefined, navigate: async () => undefined }), Link: ({ children }: { children: ReactNode }) => <span>{children}</span> }));

const { RoundView } = await import("../../../products/reviews/round.js");
const { ReviewFeed } = await import("../../../products/reviews/feed.js");
const { Toaster } = await import("../../../platform/ui/components/ui/toast.js");

const options = [{ id: "approve", label: "Approve" }, { id: "change", label: "Change" }, { id: "reject", label: "Reject" }];
const item = (id: string, answer?: ReviewAnswer): ReviewItem => ({ id, type: "approve", title: `Merge ${id}?`, body: "", pictures: [], options, multiple: false, changed: "", outcome: "", replies: {}, ...(answer ? { answer } : {}) });
const round = (items: ReviewItem[], changes: Partial<ReviewRound> = {}): ReviewRound => ({
  id: crypto.randomUUID(), key: "my-app:merge", round: 1, project: "my-app", title: "Merges", category: "go", blocking: false, state: "open", later: false, unread: false, itemCount: items.length, answeredCount: 0, createdAt: "2026-12-01T10:00:00Z",
  thread: "t", context: "", next: "Merges them.", ifUnanswered: "Nothing is merged.", note: "", revisions: { ":note": "loaded" }, items, ...changes
});
const approved = { picks: ["approve"], comment: "" }, rejected = { picks: ["reject"], comment: "" };

/** Replies as the server functions give them. */
const savedReply = ({ data }: { data: { answer?: unknown; note?: string; write: { id: string } } }) => ({ saved: { draft: data.answer ?? data.note, revision: data.write.id } });
const conflictReply = (answers: Record<string, unknown>) => ({ conflict: Object.fromEntries(Object.entries(answers).map(([id, draft]) => [id, { draft, revision: "elsewhere" }])) });

let host: HTMLElement, root: Root | undefined;
const done = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  window.matchMedia ??= (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  server.saveReviewDraft.mockImplementation(async (call) => savedReply(call));
  server.saveReviewNote.mockImplementation(async (call) => savedReply(call));
  for (const action of [server.sendReview, server.postponeReview, server.undoReview]) action.mockResolvedValue({ done: { agoMs: 0 } });
  server.resolveReviewAction.mockResolvedValue({ refused: "It did not arrive." });
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => { await close(); host.remove(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

async function show(value: ReviewRound) {
  root = createRoot(host);
  await act(async () => root!.render(<Toaster timeout={0}><RoundView round={value} history={{}} current onDone={done} reload={async () => undefined} /></Toaster>));
}
async function close() { await act(async () => root?.unmount()); root = undefined; }
const settle = () => act(async () => { await new Promise((next) => setTimeout(next, 30)); });
const button = (name: string, within: ParentNode = document) => {
  const found = [...within.querySelectorAll<HTMLElement>("button, [role=checkbox], [role=tab], [role=radio]")].filter((element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().replace(/^\d/, "").startsWith(name));
  if (!found.length) throw new Error(`No button ${name}`);
  return found[0]!;
};
const click = (name: string, within?: ParentNode) => act(async () => { button(name, within).click(); });
const answers = (title: string) => document.querySelector(`[role=group][aria-label="Answer for ${title}"]`)!;
const field = (label: string) => [...document.querySelectorAll("textarea")].find((element) => element.getAttribute("aria-label") === label || element.labels?.[0]?.textContent?.startsWith(label))!;
async function write(label: string, value: string) {
  await act(async () => {
    field(label).focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const savedDrafts = () => server.saveReviewDraft.mock.calls.map(([{ data }]) => [data.itemId, data.answer.picks.join()]);
const isDisabled = (name: string) => (button(name) as HTMLButtonElement).disabled;

it("answers only the item on the screen when Max goes on one at a time", async () => {
  await show(round([item("a"), item("b", rejected), item("c"), item("d")]));
  const boxes = [...document.querySelectorAll<HTMLElement>("li label [role=checkbox]")];
  for (const box of boxes.slice(0, 2)) await act(async () => { box.click(); });
  expect(document.body.textContent).toContain("2 selected");
  await click("One at a time");
  await click("Approve", answers("Merge a?"));
  await settle();
  expect(savedDrafts()).toEqual([["a", "approve"]]);
});

it("saves the note about the whole review while Max writes, and when he leaves", async () => {
  await show(round([item("a"), item("b")]));
  await write("Anything about the whole review", "Not on Friday.");
  await close();
  await settle();
  expect(server.saveReviewNote).toHaveBeenCalledWith({ data: { roundId: expect.any(String), note: "Not on Friday.", write: { id: expect.any(String), base: "loaded", mine: [] } } });
});

it("sends only after every screenshot has arrived", async () => {
  const uploads = new Map<string, (result: { id: string }) => void>();
  server.addReviewPicture.mockImplementation(({ data }: { data: FormData }) => new Promise((resolve) => uploads.set(String(data.get("itemId")), resolve)));
  await show(round([item("a", approved), item("b", approved)]));
  const inputs = [...document.querySelectorAll<HTMLInputElement>("input[type=file]")];
  for (const input of inputs) {
    Object.defineProperty(input, "files", { value: [new File(["x"], "x.png", { type: "image/png" })], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  await act(async () => { uploads.get("b")!({ id: "picture-b" }); });
  await settle();
  expect(isDisabled("Send")).toBe(true);
  await act(async () => { uploads.get("a")!({ id: "picture-a" }); });
  await settle();
  expect(isDisabled("Send")).toBe(false);
  await click("Send");
  await settle();
  expect(server.sendReview.mock.calls[0]![0].data.answers).toMatchObject({ a: { pictures: ["picture-a"] }, b: { pictures: ["picture-b"] } });
});

it("shows both versions when another tab saved a newer answer, and sends nothing until Max chooses", async () => {
  await show(round([item("a", approved), item("b")]));
  server.saveReviewDraft.mockResolvedValueOnce(conflictReply({ a: rejected }));
  await write("Comment for Merge a?", "after lunch");
  await act(async () => { field("Comment for Merge a?").blur(); });
  await settle();
  const conflict = document.querySelector("[role=alert][aria-label='Two versions of this answer']")!;
  expect(conflict.textContent).toMatch(/Saved there\s*Reject.*On this page, not saved\s*Approve\s*after lunch/s);
  expect(field("Comment for Merge a?").value).toBe("after lunch");
  await click("Send");
  await settle();
  expect(server.sendReview).not.toHaveBeenCalled();
  await click("Use this page's");
  await settle();
  expect(server.saveReviewDraft).toHaveBeenLastCalledWith({ data: { roundId: expect.any(String), itemId: "a", answer: { picks: ["approve"], comment: "after lunch" }, write: { id: expect.any(String), base: "elsewhere", mine: [] } } });
  expect(document.querySelector("[role=alert][aria-label='Two versions of this answer']")).toBeNull();
});

it("shows the screenshots and the marked spots of both versions, so that Max sees what he would replace", async () => {
  const pin = (x: number) => ({ picks: [], comment: "", notes: [{ id: "pin", comment: "Too big.", picture: "main", x, y: .5 }] });
  const main = { id: "main", label: "", own: false };
  await show(round([{ ...item("a", { ...pin(.2), pictures: ["mine"] }), pictures: [main] }]));
  server.saveReviewDraft.mockResolvedValueOnce(conflictReply({ a: { ...pin(.8), pictures: ["theirs"] } }));
  await write("Comment for Merge a?", "after lunch");
  await act(async () => { field("Comment for Merge a?").blur(); });
  await settle();
  const [there, here] = ["Saved there", "On this page, not saved"].map((title) => [...document.querySelectorAll("h4")].find((heading) => heading.textContent === title)!.parentElement!);
  const pictures = (version: Element) => [...version.querySelectorAll("img")].map((image) => image.getAttribute("src")!.split("/").at(-1));
  const spots = (version: Element) => [...version.querySelectorAll<HTMLElement>("[data-spot]")].map((spot) => spot.style.left);
  expect([pictures(there!), spots(there!)]).toEqual([["theirs", "main"], ["80%"]]);
  expect([pictures(here!), spots(here!)]).toEqual([["mine", "main"], ["20%"]]);
});

it("shows the newer answer that a Send runs into, and takes it over", async () => {
  await show(round([item("a", approved)]));
  server.sendReview.mockResolvedValueOnce(conflictReply({ a: rejected }));
  await click("Send");
  await settle();
  expect(done).not.toHaveBeenCalled();
  await click("Use the saved one");
  await click("Send");
  await settle();
  expect(server.sendReview.mock.calls.at(-1)![0].data.answers).toEqual({ a: rejected });
  expect(done).toHaveBeenCalledWith({ kind: "sent", id: server.sendReview.mock.calls.at(-1)![0].data.action.id, agoMs: expect.any(Number) });
});

it("still has what Max wrote when a save fails, he leaves, and comes back", async () => {
  const value = round([item("a", approved), item("b")]);
  await show(value);
  server.saveReviewDraft.mockResolvedValueOnce(conflictReply({ a: rejected }));
  await write("Comment for Merge a?", "after lunch");
  await close();
  await settle();
  await show({ ...value, items: [item("a", rejected), item("b")] });
  expect(field("Comment for Merge a?").value).toBe("after lunch");
  expect(document.querySelector("[role=alert][aria-label='Two versions of this answer']")!.textContent).toContain("Reject");
  await click("Use the saved one");
  expect(field("Comment for Merge a?").value).toBe("");
});

/** A request that the test answers itself. */
function held<T>() { let answer!: (value: T) => void; const reply = new Promise<T>((resolve) => { answer = resolve; }); return { reply, answer }; }
const pickFile = (index: number) => act(async () => {
  const input = document.querySelectorAll<HTMLInputElement>("input[type=file]")[index]!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "x.png", { type: "image/png" })], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
});

it("sends what Max saw when he pressed Send, and takes no change until that is over", async () => {
  await show(round([item("a", approved), item("b", approved)]));
  const save = held<unknown>();
  server.saveReviewDraft.mockImplementationOnce(async (call) => { await save.reply; return savedReply(call); });
  await write("Comment for Merge a?", "after lunch");
  await click("Send");
  // The comment is still on its way. Whatever Max does now is not part of what he confirmed.
  await click("Reject", answers("Merge b?"));
  await act(async () => { document.querySelector(`[aria-labelledby$="b-title"]`)!.dispatchEvent(Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { files: [new File(["x"], "x.png", { type: "image/png" })] } })); });
  await pickFile(1);
  expect(server.addReviewPicture).not.toHaveBeenCalled();
  expect(field("Comment for Merge a?").matches(":disabled")).toBe(true);
  expect(field("Anything about the whole review").matches(":disabled")).toBe(true);
  await act(async () => { save.answer(undefined); });
  await settle();
  expect(server.sendReview.mock.calls.map(([{ data }]) => [data.answers, data.note])).toEqual([[{ a: { picks: ["approve"], comment: "after lunch" }, b: approved }, ""]]);
});

it("can be changed again when a Send fails, with everything kept", async () => {
  await show(round([item("a", approved)]));
  await write("Comment for Merge a?", "after lunch");
  server.sendReview.mockRejectedValueOnce(new Error("offline"));
  await click("Send");
  await settle();
  expect(field("Comment for Merge a?").matches(":disabled")).toBe(false);
  expect(field("Comment for Merge a?").value).toBe("after lunch");
  await click("Reject", answers("Merge a?"));
  await click("Send");
  await settle();
  expect(server.sendReview.mock.calls.at(-1)![0].data.answers).toEqual({ a: { picks: ["reject"], comment: "after lunch" } });
});

it("closes an open comment when Max takes the saved version, so its old words cannot come back", async () => {
  const text = { sections: [{ id: "s", title: "", lines: [{ id: "l", versions: [{ id: "a", text: "Two ducks argue." }], aside: "" }] }] };
  const note = (comment: string) => ({ id: "n1", line: "l", version: "a", start: 4, end: 9, quote: "ducks", comment });
  const script = (comment: string): ReviewItem => ({ ...item("a", { picks: [], comment: "", notes: [note(comment)] }), type: "document", document: text });
  await show(round([script("Old words")]));
  await act(async () => { document.querySelector<HTMLElement>("mark")!.click(); });
  const elsewhere = { picks: [], comment: "", notes: [note("New words")] };
  server.saveReviewDraft.mockResolvedValueOnce(conflictReply({ a: elsewhere }));
  await write("Comment", "Old words, longer");
  await act(async () => { field("Comment").blur(); });
  await settle();
  await click("Use the saved one");
  // An editor that is still open holds the replaced comment, and a label would save it again.
  const editor = document.querySelector("[data-note-editor]");
  if (editor) await click("Unclear", editor);
  await settle();
  await click("Send");
  await settle();
  expect(server.sendReview.mock.calls.at(-1)![0].data.answers.a.notes[0].comment).toBe("New words");
});

it("still waits for a screenshot when Max leaves and comes back while it uploads", async () => {
  const upload = held<{ id: string }>(), value = round([item("a", approved)]);
  server.addReviewPicture.mockReturnValueOnce(upload.reply);
  await show(value);
  await pickFile(0);
  await close();
  await show(value);
  expect(isDisabled("Send")).toBe(true);
  await act(async () => { upload.answer({ id: "picture" }); });
  await settle();
  await click("Send");
  await settle();
  expect(server.sendReview.mock.calls[0]![0].data.answers).toEqual({ a: { ...approved, pictures: ["picture"] } });
});

it("still shows what Max wrote here when the review was sent in another tab", async () => {
  const value = round([item("a", approved), item("b")]);
  await show(value);
  server.saveReviewDraft.mockRejectedValue(new Error("offline"));
  await write("Comment for Merge a?", "only after the release notes");
  await close();
  await settle();
  await show({ ...value, state: "sent" });
  expect(document.body.textContent).toContain("only after the release notes");
});

it("takes back a snooze with U only for as long as the page offers it", async () => {
  const value = round([item("a", approved)]), inbox = { ...value, ask: "Yes or no", answered: [true], result: "" };
  const clock = vi.spyOn(performance, "now"), start = performance.now(), at = (ms: number) => { clock.mockReturnValue(start + ms); };
  const key = async (name: string) => { await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); }); await settle(); };
  vi.stubGlobal("scrollTo", () => undefined);
  at(0);
  root = createRoot(host);
  await act(async () => root!.render(<Toaster timeout={0}><ReviewFeed folder="inbox" reload={async () => undefined} feed={{ rounds: [inbox], waiting: [{ round: value, history: {} }], startedAt: 0 }} /></Toaster>));
  const snooze = async () => { await key("s"); await act(async () => { [...document.querySelectorAll("button")].find((element) => element.textContent!.includes("Next week"))!.click(); }); await settle(); };
  await snooze();
  const { id } = server.postponeReview.mock.calls[0]![0].data.action;
  at(9_000);
  await key("u");
  expect(server.undoReview.mock.calls).toEqual([[{ data: { roundId: value.id, action: { id: expect.any(String), base: id } } }]]);
  await snooze();
  expect(server.postponeReview.mock.calls[1]![0].data.action.id).not.toBe(id);
  at(9_000 + 11_000);
  await key("u");
  expect(server.undoReview).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("Nothing to undo");
  clock.mockRestore();
});
