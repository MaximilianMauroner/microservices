// @vitest-environment jsdom

import type { Editor } from "@tiptap/core";
import { receiveTransaction, sendableSteps } from "prosemirror-collab";
import { TextSelection } from "@tiptap/pm/state";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const counts = vi.hoisted(() => ({ parses: 0, lineSplits: 0 }));
let editor: Editor;

vi.mock("@tanstack/react-router", () => ({ useBlocker: vi.fn() }));
vi.mock("../../../platform/ui/components/theme-provider.js", () => ({ useTheme: () => ({ theme: "system", setTheme: vi.fn() }) }));
vi.mock("../../../products/documents/transport.js", () => ({ documentRequest: async () => null }));
vi.mock("react-markdown", async (load) => {
  const { default: render } = await load<typeof import("react-markdown")>();
  return { default: (options: Parameters<typeof render>[0]) => { counts.parses += 1; return render(options); } };
});
vi.mock("../../../products/documents/lib.js", async (load) => {
  const lib = await load<typeof import("../../../products/documents/lib.js")>();
  return { ...lib, markdownSourceLines: (text: string) => { counts.lineSplits += 1; return lib.markdownSourceLines(text); } };
});
vi.mock("../../../products/documents/sync-extension.js", async () => {
  const { Extension } = await import("@tiptap/core");
  const { collab } = await import("prosemirror-collab");
  return { documentSyncExtension: () => Extension.create({ name: "test-sync", addProseMirrorPlugins() {
    editor = this.editor;
    return [collab({ version: 0 })];
  } }) };
});

import { CollaborativeWorkspace } from "../../../products/documents/collaborative-workspace.js";

const LINES = 400;
const source = Array.from({ length: LINES }, (_, index) => `line ${index + 1}`).join("\n");
const snapshot = {
  document: { token: "abcdefghijklmnopqrst", filename: "typing.md", createdAt: 0, updatedAt: 0, expiresAt: Date.now() + 60_000, pinned: false, format: "markdown" as const },
  content: { type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: source }] }] },
  version: 0,
};
let container: HTMLDivElement;
let root: Root;
const preview = () => container.querySelector<HTMLElement>("#print-preview")!;
const type = (text: string, at = editor.state.doc.content.size - 1) => act(async () => { editor.view.dispatch(editor.state.tr.insertText(text, at)); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root.render(<CollaborativeWorkspace snapshot={snapshot} />); });
  counts.parses = counts.lineSplits = 0;
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("does not parse the preview while a key is handled, then parses once after a burst", async () => {
  for (const letter of "abcdefgh") await type(letter);
  expect(counts.parses).toBe(0);
  await wait(300);
  expect(counts.parses).toBe(1);
  expect(preview().textContent).toContain("line 400abcdefgh");
});

it("does no preview or line-number work when only the selection or save state changes", async () => {
  await type("x");
  await wait(300);
  counts.parses = counts.lineSplits = 0;
  await act(async () => { editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 5))); });
  const pending = sendableSteps(editor.state)!;
  await act(async () => { editor.view.dispatch(receiveTransaction(editor.state, pending.steps, pending.steps.map(() => pending.clientID))); });
  await wait(300);
  expect(container.querySelector(".save-status-saved")).not.toBeNull();
  expect(counts).toEqual({ parses: 0, lineSplits: 0 });
});

it("renders only the line numbers near an edit and keeps every row in order", async () => {
  await type("wrapped", 3);
  // One split of the whole text and one of the edited group.
  expect(counts.lineSplits).toBe(2);
  await type("\n\n", 3);
  const lines = editor.state.doc.textContent.split("\n");
  expect(lines).toHaveLength(LINES + 2);
  const cells = [...container.querySelector(".line-number-layout")!.children];
  expect(cells.map((cell) => cell.className)).toEqual(lines.flatMap(() => ["line-number", "line-wrap-measure"]));
  expect(cells.map((cell) => cell.textContent)).toEqual(lines.flatMap((line, index) => [String(index + 1), line || "\u200b"]));
});

it("prints the last letter without waiting for the preview", async () => {
  await type(" last letter Z");
  expect(preview().textContent).not.toContain("last letter Z");
  // Not in act(): the browser reads the page as soon as this event returns.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  window.dispatchEvent(new Event("beforeprint"));
  expect(preview().textContent).toContain("last letter Z");
  editor.view.dispatch(editor.state.tr.insertText("!", editor.state.doc.content.size - 1));
  window.dispatchEvent(new Event("beforeprint"));
  expect(preview().textContent).toContain("last letter Z!");
});

it("downloads the last letter even before it is rendered", async () => {
  await act(async () => { root.render(<CollaborativeWorkspace key="latex" snapshot={{ ...snapshot, document: { ...snapshot.document, format: "latex" } }} />); });
  const saved: Blob[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("URL", class extends URL { static createObjectURL(blob: Blob) { saved.push(blob); return "blob:test"; } static revokeObjectURL() {} });
  await act(async () => {
    editor.view.dispatch(editor.state.tr.insertText("Z", editor.state.doc.content.size - 1));
    container.querySelector<HTMLButtonElement>(".direct-pdf")!.click();
  });
  expect(await saved[0]!.text()).toBe(`${source}Z`);
});

it("keeps the preview at the source position when it grows after the source scrolled", async () => {
  // Lets the scroll restore that runs on mount finish first.
  await wait(50);
  const pane = container.querySelector<HTMLElement>(".editor-scroll")!;
  const size = (element: HTMLElement, height: () => number) => {
    Object.defineProperty(element, "clientHeight", { value: 100 });
    // jsdom has no layout, so it does not keep a scroll position.
    Object.defineProperty(element, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(element, "scrollHeight", { get: height });
  };
  size(pane, () => 1_100);
  size(preview(), () => preview().textContent!.includes("grown") ? 2_100 : 1_100);
  await type("\n\ngrown");
  pane.scrollTop = 1_000;
  await act(async () => { pane.dispatchEvent(new Event("scroll")); vi.advanceTimersToNextFrame(); });
  await wait(300);
  expect(preview().scrollTop).toBe(2_000);
  // Without new scrolling, a later edit leaves the reader's place alone.
  preview().scrollTop = 1_500;
  await type(" more");
  await wait(300);
  expect(preview().textContent).toContain("grown more");
  expect(preview().scrollTop).toBe(1_500);
});

it("leaves the source pane where it is while typing", async () => {
  await wait(50);
  const pane = container.querySelector<HTMLElement>(".editor-scroll")!;
  Object.defineProperty(pane, "clientHeight", { value: 100 });
  Object.defineProperty(pane, "scrollHeight", { value: 1_100 });
  Object.defineProperty(pane, "scrollTop", { value: 700, writable: true });
  await type("a");
  await wait(300);
  await type("b");
  await wait(300);
  expect(pane.scrollTop).toBe(700);
});
