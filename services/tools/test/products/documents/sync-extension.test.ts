// @vitest-environment jsdom

import { Editor } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import CodeBlock from "@tiptap/extension-code-block";
import Text from "@tiptap/extension-text";
import { getVersion, sendableSteps } from "prosemirror-collab";
import { afterEach, expect, it, vi } from "vitest";
import { documentSyncExtension } from "../../../products/documents/sync-extension.js";
import type { SubmitSteps, SyncUpdate } from "../../../products/documents/types.js";

const liveDocument = { token: "test", filename: "test.md", format: "markdown" as const, pinned: false, createdAt: 0, updatedAt: 0, expiresAt: 1000 };
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("runs the actual TipTap sync extension, protects unsent text and removes the unload guard", async () => {
  vi.useFakeTimers();
  let submit!: SubmitSteps;
  let finish!: (response: Response) => void;
  const fetch = vi.fn((url: string, options: RequestInit) => {
    if (url.endsWith("/steps")) {
      submit = JSON.parse(options.body as string);
      return new Promise<Response>((resolve) => { finish = resolve; });
    }
    return new Promise<Response>(() => {});
  });
  vi.stubGlobal("fetch", fetch);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [Document, CodeBlock, Text, documentSyncExtension({ token: "test", version: 0, onUpdate: vi.fn(), onError: vi.fn(), onRecovered: vi.fn() })],
    content: { type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: "initial" }] }] },
  });
  editor.view.dispatch(editor.state.tr.insertText("local ", 1));
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(submit.version).toBe(0);
  const update: SyncUpdate = { document: liveDocument, version: 1, steps: submit.steps, clientIds: [submit.clientId], checkpoints: [], presence: [] };
  finish(new Response(JSON.stringify(update), { headers: { "Content-Type": "application/json" } }));
  await vi.advanceTimersByTimeAsync(0);
  expect(editor.state.doc.textContent).toBe("local initial");
  expect(getVersion(editor.state)).toBe(1);
  expect(sendableSteps(editor.state)).toBeNull();
  const savedUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(savedUnload);
  expect(savedUnload.defaultPrevented).toBe(false);
  editor.view.dispatch(editor.state.tr.insertText("unsent ", 1));
  editor.destroy();
  const afterDestroy = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(afterDestroy);
  expect(afterDestroy.defaultPrevented).toBe(false);
  const requestsBeforeDestroy = fetch.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(requestsBeforeDestroy);
  expect(vi.getTimerCount()).toBe(0);
});

it("saves offline edits on the browser's online event and stops listening on destroy", async () => {
  vi.useFakeTimers();
  let offline = true;
  const saves = () => fetch.mock.calls.filter(([url]) => url.endsWith("/steps")).length;
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    if (offline) throw new TypeError("Failed to fetch");
    if (!url.endsWith("/steps")) return new Promise<Response>(() => {});
    const body = JSON.parse(options.body as string) as SubmitSteps;
    const update: SyncUpdate = { document: liveDocument, version: body.steps.length, steps: body.steps, clientIds: body.steps.map(() => body.clientId), checkpoints: [], presence: [] };
    return new Response(JSON.stringify(update), { headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetch);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [Document, CodeBlock, Text, documentSyncExtension({ token: "test", version: 0, onUpdate: vi.fn(), onError: vi.fn(), onRecovered: vi.fn() })],
    content: { type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: "initial" }] }] },
  });
  editor.view.dispatch(editor.state.tr.insertText("offline ", 1));
  await vi.advanceTimersByTimeAsync(60_000);
  offline = false;
  const before = saves();
  const earlier = fetch.mock.calls.length;
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(0);
  expect(saves()).toBe(before + 1);
  expect(sendableSteps(editor.state)).toBeNull();
  expect(fetch.mock.calls.slice(earlier).some(([url]) => url.endsWith("wait=0"))).toBe(true);
  editor.destroy();
  const requests = fetch.mock.calls.length;
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(requests);
});

it("sends back the last state, and polls without waiting after a failure or a pause", async () => {
  vi.useFakeTimers();
  const polls: { query: string; finish: (response: Response) => void }[] = [];
  vi.stubGlobal("fetch", (url: string, options: RequestInit) => new Promise<Response>((resolve, reject) => {
    options.signal!.addEventListener("abort", () => reject(options.signal!.reason));
    polls.push({ query: url.split("?")[1]!, finish: resolve });
  }));
  const answer = (state: string) => new Response(JSON.stringify({ document: liveDocument, version: 0, steps: [], clientIds: [], checkpoints: [], presence: [], state }));
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const show = (visible: boolean) => { hidden = !visible; document.dispatchEvent(new Event("visibilitychange")); };
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [Document, CodeBlock, Text, documentSyncExtension({ token: "test", version: 0, onUpdate: vi.fn(), onError: vi.fn(), onRecovered: vi.fn() })],
    content: { type: "doc", content: [{ type: "codeBlock" }] },
  });
  polls.at(-1)!.finish(answer("one"));
  await vi.advanceTimersByTimeAsync(50);
  polls.at(-1)!.finish(new Response("{}", { status: 503 }));
  await vi.advanceTimersByTimeAsync(500);
  polls.at(-1)!.finish(answer("two"));
  await vi.advanceTimersByTimeAsync(50);
  show(false);
  await vi.advanceTimersByTimeAsync(5_000);
  show(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(polls.map(({ query }) => query)).toEqual(["version=0&wait=0", "version=0&state=one", "version=0&wait=0", "version=0&state=two", "version=0&wait=0"]);
  editor.destroy();
});
