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

async function show(value: ReviewRound, steps = false) {
  root = createRoot(host);
  await act(async () => root!.render(<Toaster timeout={0}><RoundView round={value} history={{}} current steps={steps} onDone={done} reload={async () => undefined} /></Toaster>));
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

const press = async (key: string, init: KeyboardEventInit = {}) => { await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); }); await settle(); };
const currentQuestion = () => document.querySelector("[data-question][aria-current] h3")?.textContent;
/** jsdom has no layout, so each question gets a place in the window. */
const place = (title: string, top: number) => { [...document.querySelectorAll<HTMLElement>("[data-question]")].find((card) => card.querySelector("h3")?.textContent === title)!.getBoundingClientRect = () => ({ top, bottom: top + 200, height: 200 }) as DOMRect; };

it("goes on to the next question after a click", async () => {
  await show(round(["a", "b", "c", "d"].map((id) => item(id))));
  await click("Approve", answers("Merge a?"));
  await settle();
  expect(currentQuestion() ?? document.querySelector("[data-question] h3")?.textContent).toBe("Merge b?");
  expect(document.activeElement?.querySelector("h3")?.textContent).toBe("Merge b?");
});

it("stays for the reason after Change, and goes on from the comment with Ctrl and Enter", async () => {
  await show(round([item("a"), item("b")]));
  place("Merge a?", 100);
  await press("2");
  expect(document.activeElement).toBe(field("Comment for Merge a?"));
  await press("Enter", { ctrlKey: true });
  expect(currentQuestion()).toBe("Merge b?");
  expect(document.body.textContent).not.toContain("Send with");
});

it("never answers a question that is out of sight", async () => {
  await show(round([item("a"), item("b")]));
  place("Merge a?", -900);
  await press("1");
  expect(server.saveReviewDraft).not.toHaveBeenCalled();
  place("Merge a?", 100);
  await press("1");
  expect(savedDrafts()).toEqual([["a", "approve"]]);
});

it("goes between questions with the arrows and with brackets typed with AltGr", async () => {
  await show(round([item("a"), item("b"), item("c")]));
  await press("ArrowRight");
  expect(currentQuestion()).toBe("Merge b?");
  await press("]", { ctrlKey: true, altKey: true });
  expect(currentQuestion()).toBe("Merge c?");
  await press("[", { altKey: true });
  expect(currentQuestion()).toBe("Merge b?");
});

it("takes what Max types after a click on a picture as the comment, not as shortcuts", async () => {
  await show(round([{ ...item("a"), pictures: [{ id: "main", label: "", own: false }] }]));
  await click("Comment on the picture");
  expect(document.activeElement).toBe(field("Comment"));
  await press("d");
  expect(server.dismissReview).not.toHaveBeenCalled();
});

it("picks a version in the large view and goes on", async () => {
  const versions = [{ id: "one", label: "One" }, { id: "two", label: "Two" }];
  await show(round([{ ...item("a"), type: "compare", options: versions, pictures: versions.map(({ id, label }) => ({ id: `option-${id}`, label, own: false })) }, item("b")]));
  place("Merge a?", 100);
  await press("v");
  const seen = () => document.querySelector("[data-slot=dialog-content] img:not([aria-hidden])")?.getAttribute("alt");
  expect(seen()).toBe("One");
  await press("ArrowRight");
  expect(seen()).toBe("Two");
  await press("Enter");
  expect(savedDrafts()).toEqual([["a", "two"]]);
  expect(currentQuestion()).toBe("Merge b?");
  expect(document.querySelector("[data-slot=dialog-content][data-open]")).toBeNull();
});

/** A phone, with pictures that are 1170 by 2532 in a window of 390 by 640. */
function onPhone() {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const size = (type: { prototype: object }, name: string, value: number) => vi.spyOn(type.prototype as Record<string, number>, name as never, "get" as never).mockReturnValue(value as never);
  const spies = [size(HTMLElement, "offsetWidth", 390), size(HTMLElement, "offsetHeight", 640), size(HTMLImageElement, "naturalWidth", 1170), size(HTMLImageElement, "naturalHeight", 2532), size(HTMLImageElement, "complete", 1)];
  return () => { for (const spy of spies) spy.mockRestore(); };
}
const seenLarge = () => document.querySelector("[data-slot=dialog-content] [data-shown] img");
async function touch(type: string, ...fingers: readonly (readonly [number, number])[]) {
  const list = fingers.map(([clientX, clientY]) => ({ clientX, clientY })), event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { touches: type === "touchend" ? [] : list, changedTouches: list });
  await act(async () => { seenLarge()!.dispatchEvent(event); });
}

it("opens a picture large with a tap on a phone, and a comment is made there", async () => {
  const restore = onPhone();
  try {
    await show(round([{ ...item("a"), pictures: [{ id: "main", label: "", own: false }] }]));
    await click("View the picture");
    expect(savedDrafts()).toEqual([]);
    await click("Comment", document.querySelector("[data-slot=dialog-content] footer")!);
    await click("Comment on a spot");
    expect(document.activeElement).toBe(field("Comment"));
    // These are shortcuts of the large view.
    await press("z");
    await write("Comment", "Too small.");
    await click("Done");
    await settle();
    expect(seenLarge()).not.toBeNull();
    expect(server.saveReviewDraft.mock.calls.at(-1)![0].data.answer.notes).toEqual([expect.objectContaining({ comment: "Too small.", picture: "main", x: .5, y: .5 })]);
  } finally { restore(); }
});

it("goes between versions with a swipe, zooms with two fingers and two taps, and keeps the version that was seen", async () => {
  const restore = onPhone();
  try {
    await show(round([compared("a"), item("b")]), true);
    await click("View the picture");
    await act(async () => { for (const image of document.querySelectorAll("[data-slot=dialog-content] img")) image.dispatchEvent(new Event("load")); });
    const width = () => parseFloat((seenLarge() as HTMLElement).style.width), start = width();
    expect(start).toBeCloseTo(295.7, 1);
    await touch("touchstart", [300, 300]); await touch("touchend", [200, 310]);
    expect(seenLarge()!.getAttribute("alt")).toBe(three[1]!.label);
    await touch("touchstart", [200, 300]); await touch("touchend", [205, 200]);
    expect(seenLarge()!.getAttribute("alt")).toBe(three[1]!.label);
    await touch("touchstart", [100, 300], [200, 300]); await touch("touchmove", [50, 300], [250, 300]); await touch("touchend", [50, 300]);
    expect(width()).toBeCloseTo(start * 2, 0);
    for (let taps = 0; taps < 2; taps++) { await touch("touchstart", [100, 100]); await touch("touchend", [100, 100]); }
    expect(width()).toBeCloseTo(start, 0);
    await click("Close");
    expect(savedDrafts()).toEqual([]);
    expect(button(`Pick ${three[1]!.label}`)).toBeTruthy();
  } finally { restore(); }
});

it("switches between three versions on the page with X, and still picks with a number", async () => {
  const versions = ["One", "Two", "Three"].map((label) => ({ id: label.toLowerCase(), label }));
  await show(round([{ ...item("a"), type: "compare", options: versions, pictures: versions.map(({ id, label }) => ({ id: `option-${id}`, label, own: false })) }]));
  place("Merge a?", 100);
  const seen = () => [...document.querySelectorAll("[data-question] li")].filter((version) => !version.classList.contains("invisible")).map((version) => version.querySelector("h3")!.textContent);
  expect(seen()).toEqual(["One", "Two", "Three"]);
  const order = [];
  for (let press_ = 0; press_ < 4; press_++) { await press("x"); order.push(...seen()); }
  expect(order).toEqual(["One", "Two", "Three", "One"]);
  await press("2");
  expect(savedDrafts()).toEqual([["a", "two"]]);
  expect(seen()).toEqual(["Two"]);
  await click("Side by side");
  expect(seen()).toHaveLength(3);
});

/** Until a second Enter counts for the question that is now on the screen. */
const arrive = () => act(async () => { await new Promise((next) => setTimeout(next, 260)); });
const enter = async () => { await arrive(); await press("Enter"); };
const stepTitle = () => document.querySelector("li:not([hidden]) > [data-question] h3, section[tabindex]:not([hidden]) h3")?.textContent;
const three = ["One", "Two", "Three"].map((label) => ({ id: label.toLowerCase(), label }));
const compared = (id: string): ReviewItem => ({ ...item(id), type: "compare", options: three, pictures: three.map(({ id, label }) => ({ id: `option-${id}`, label, own: false })) });
const versionsSeen = (id: string) => [...document.querySelectorAll(`[id$="-${id}"][data-question] li`)].filter((version) => !version.classList.contains("invisible")).map((version) => version.querySelector("h3")!.textContent);

it("only looks with numbers and arrows in a step, and decides with Enter", async () => {
  await show(round([compared("a"), item("b")]), true);
  expect(versionsSeen("a")).toEqual(["One"]);
  await press("ArrowRight");
  await press("3");
  expect(versionsSeen("a")).toEqual(["Three"]);
  await press("b");
  expect(versionsSeen("a")).toHaveLength(3);
  await enter();
  expect(document.body.textContent).toContain("Show one version first");
  await press("2");
  expect(server.saveReviewDraft).not.toHaveBeenCalled();
  await press("Enter");
  expect(savedDrafts()).toEqual([["a", "two"]]);
  expect(stepTitle()).toBe("Merge b?");
  // Right after it, a second Enter would hit a question that Max has not seen.
  await press("1");
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(stepTitle()).toBe("Merge a?");
  expect(savedDrafts()).toHaveLength(1);
});

it("gives the picture of a step the height that is left, also after the window changes", async () => {
  // The page has no layout here: the bar is 52 high, every part of a question 40, and each starts at 140.
  const size = (name: "offsetHeight" | "offsetTop", value: (element: HTMLElement) => number) => vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function (this: HTMLElement) { return value(this); });
  const spies = [size("offsetHeight", (element) => element.hasAttribute("data-review-actions") ? 52 : 40), size("offsetTop", (element) => element.hasAttribute("data-shot") ? 140 : 0)];
  const shot = (id: string) => document.querySelector<HTMLElement>(`[id$="-${id}"][data-question]`)!.style.getPropertyValue("--shot");
  try {
    vi.stubGlobal("innerHeight", 900);
    await show(round([compared("a"), { ...item("b"), pictures: [{ id: "before", label: "Before", own: false }, { id: "after", label: "After", own: false }], brief: { changes: ["Search"], risk: "None.", undo: "Revert." } }]), true);
    // The answers stay in sight below it.
    expect(shot("a")).toBe("648px");
    vi.stubGlobal("innerHeight", 300);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(shot("a")).toBe("120px");
    vi.stubGlobal("innerHeight", 440);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(shot("a")).toBe("188px");
    vi.stubGlobal("innerHeight", 900);
    await press("ArrowDown");
    expect(shot("b")).toBe("648px");
  } finally { for (const spy of spies) spy.mockRestore(); }
});

it("switches between before and after without touching the answer", async () => {
  const paired: ReviewItem = { ...item("a"), pictures: [{ id: "before", label: "Before", own: false }, { id: "after", label: "After", own: false }] };
  const shown = () => [...document.querySelectorAll("figure")].filter((figure) => !figure.classList.contains("invisible")).map((figure) => figure.querySelector("figcaption")!.textContent);
  await show(round([paired, item("b")]), true);
  expect(shown()).toEqual(["Before"]);
  await press("ArrowRight");
  expect(shown()).toEqual(["After"]);
  await press("b");
  expect(shown()).toEqual(["Before", "After"]);
  expect(savedDrafts()).toEqual([]);
  await click("Approve", answers("Merge a?"));
  expect(savedDrafts()).toEqual([["a", "approve"]]);
});

it("changes a score with the keyboard while the arrows switch between before and after", async () => {
  const rated: ReviewItem = { ...item("a"), type: "rate", options: [{ id: "keep", label: "Keep" }], pictures: [{ id: "before", label: "Before", own: false }, { id: "after", label: "After", own: false }] };
  await show(round([rated, item("b")]), true);
  await press("ArrowRight");
  expect(server.saveReviewDraft).not.toHaveBeenCalled();
  await press("+");
  await press("+");
  await press("-");
  await settle();
  expect(server.saveReviewDraft.mock.calls.at(-1)![0].data.answer.score).toBe(5);
});

it("has every answer of a comparison below its picture, and picks only a version that is on the screen", async () => {
  await show(round([compared("a"), item("b")]), true);
  const picks = answers("Merge a?");
  expect(picks.querySelectorAll("button")).toHaveLength(4);
  await click(three[1]!.label, picks);
  expect(savedDrafts()).toEqual([]);
  expect(stepTitle()).toBe("Merge a?");
  await click("Comment", document.querySelector("[data-review-actions]")!);
  expect(document.activeElement).toBe(field("Comment for Merge a?"));
  await click(three[1]!.label, picks);
  expect(savedDrafts()).toEqual([["a", three[1]!.id]]);
  expect(stepTitle()).toBe("Merge b?");
});

it("picks None of these with one click", async () => {
  await show(round([compared("a"), item("b")]), true);
  await click("None of these", answers("Merge a?"));
  expect(savedDrafts()).toEqual([["a", "none"]]);
});

it("goes through a review with the keys alone, and sends it as the last step", async () => {
  await show(round([item("a"), item("b"), item("c")]), true);
  await enter();
  expect(document.body.textContent).toContain("Choose an answer first");
  await press("1");
  await press("Enter");
  await press("ArrowDown");
  expect(stepTitle()).toBe("Merge c?");
  await press("3");
  await press("t");
  expect(document.body.textContent).toContain("T does nothing here.");
  await enter();
  // The question that was left out does not come back by itself.
  expect(stepTitle()).toBe("Send these answers?");
  expect(document.querySelector("section[tabindex]")!.textContent).toMatch(/Merge a\?Approve.*Merge b\?No answer.*Merge c\?Reject/s);
  await press("ArrowUp");
  await press("2");
  await enter();
  expect(document.activeElement).toBe(field("Comment for Merge c?"));
  await write("Comment for Merge c?", "Smaller.");
  await press("Enter", { ctrlKey: true });
  expect(stepTitle()).toBe("Send these answers?");
  expect(server.sendReview).not.toHaveBeenCalled();
  await enter();
  expect(server.sendReview.mock.calls[0]![0].data.answers).toMatchObject({ a: approved, c: { picks: ["change"], comment: "Smaller." } });
  expect(server.sendReview.mock.calls[0]![0].data.answers.b ?? null).toBeNull();
  expect(done).toHaveBeenCalledTimes(1);
});

it("keeps an answer when Enter goes over its question again", async () => {
  await show(round([item("a", approved), item("b")]), true);
  await press("ArrowUp");
  await enter();
  expect(stepTitle()).toBe("Merge b?");
  expect(server.saveReviewDraft).not.toHaveBeenCalled();
});

it("stays at the same question between the steps and the list", async () => {
  const value = round([item("a"), item("b"), item("c")]);
  const change = (steps: boolean) => act(async () => root!.render(<Toaster timeout={0}><RoundView round={value} history={{}} current steps={steps} onDone={done} reload={async () => undefined} /></Toaster>));
  await show(value, true);
  await press("ArrowDown");
  await change(false);
  await settle();
  expect(currentQuestion()).toBe("Merge b?");
  await press("ArrowRight");
  await change(true);
  expect(stepTitle()).toBe("Merge c?");
});

it("puts options in order with the keys", async () => {
  await show(round([{ ...item("a"), type: "order", options: three }]), true);
  await press("3");
  await press("ArrowUp", { shiftKey: true });
  await press("1");
  await press("n");
  await enter();
  expect(server.saveReviewDraft.mock.calls.at(-1)![0].data.answer).toEqual({ picks: [], comment: "", order: ["three", "two"], later: ["one"] });
  expect(stepTitle()).toBe("Send these answers?");
});

it("shows one review at a time in the inbox, goes between them, and changes to the list", async () => {
  const first = round([item("a")], { title: "First" }), second = round([item("b")], { title: "Second" });
  root = createRoot(host);
  await act(async () => root!.render(<Toaster timeout={0}><ReviewFeed feed={{ rounds: [], waiting: [first, second].map((value) => ({ round: value, history: {} })), startedAt: 0 }} folder="inbox" reload={async () => undefined} /></Toaster>));
  const titles = () => [...document.querySelectorAll("li:not([hidden]) > article h2")].map((title) => title.textContent);
  expect(titles()).toEqual(["First"]);
  await press("ArrowDown");
  expect(titles()).toEqual(["First"]);
  await press("ArrowDown");
  expect(titles()).toEqual(["Second"]);
  await press("k");
  expect(titles()).toEqual(["First"]);
  await press("l");
  expect(titles()).toEqual(["First", "Second"]);
  await press("l");
  expect(titles()).toEqual(["First"]);
});
