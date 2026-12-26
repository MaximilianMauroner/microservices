// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewAnswer, ReviewItem, ReviewRound } from "../../../products/reviews/domain.js";

const server = vi.hoisted(() => ({
  addReviewPicture: vi.fn(), dismissReview: vi.fn(), markReviewRead: vi.fn(), postponeReview: vi.fn(), saveReviewDraft: vi.fn(), sendReview: vi.fn(), settleReview: vi.fn(), undoReview: vi.fn()
}));
vi.mock("../../../products/reviews/server-functions.js", () => server);
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => undefined, clearCache: () => undefined, navigate: async () => undefined }), Link: ({ children }: { children: ReactNode }) => <span>{children}</span> }));

const { RoundView } = await import("../../../products/reviews/round.js");
const { Toaster } = await import("../../../platform/ui/components/ui/toast.js");

const options = [{ id: "approve", label: "Approve" }, { id: "change", label: "Change" }, { id: "reject", label: "Reject" }];
const item = (id: string, answer?: ReviewAnswer): ReviewItem => ({ id, type: "approve", title: `Merge ${id}?`, body: "", pictures: [], options, multiple: false, changed: "", outcome: "", replies: {}, ...(answer ? { answer } : {}) });
const round = (items: ReviewItem[], changes: Partial<ReviewRound> = {}): ReviewRound => ({
  id: crypto.randomUUID(), key: "my-app:merge", round: 1, project: "my-app", title: "Merges", category: "go", blocking: false, state: "open", later: false, unread: false, itemCount: items.length, answeredCount: 0, createdAt: "2026-12-01T10:00:00Z",
  thread: "t", context: "", next: "Merges them.", ifUnanswered: "Nothing is merged.", note: "", items, ...changes
});
const approved = { picks: ["approve"], comment: "" }, rejected = { picks: ["reject"], comment: "" };

let host: HTMLElement, root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  window.matchMedia ??= (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => { await close(); host.remove(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

async function show(value: ReviewRound) {
  root = createRoot(host);
  await act(async () => root!.render(<Toaster timeout={0}><RoundView round={value} history={{}} current onDone={() => undefined} /></Toaster>));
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
