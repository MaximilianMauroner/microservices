// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWorkspaceViewport, type WorkspacePane } from "../../../products/documents/workspace-viewport.js";

const CLIENT_HEIGHT = 100;
let viewport: ReturnType<typeof useWorkspaceViewport>;
let behind = false;
const isBehind = () => behind;
const heights: Record<WorkspacePane, number> = { source: 0, preview: 0 };
/** Like a browser: a frame first sends the scroll events of the moves before it, then runs its callbacks. */
let events: (() => void)[] = [];
let frames = new Map<number, FrameRequestCallback>();
const frame = () => act(async () => {
  const moved = events; events = [];
  moved.forEach((send) => send());
  const callbacks = frames; frames = new Map();
  callbacks.forEach((run) => run(0));
});
const settle = async () => { for (let i = 0; i < 5; i++) await frame(); };

function pane(name: WorkspacePane) {
  return (element: HTMLElement | null) => {
    if (element && !Object.hasOwn(element, "scrollTop")) {
      let top = 0;
      Object.defineProperties(element, {
        clientHeight: { get: () => viewport.mobilePane === name ? CLIENT_HEIGHT : 0 },
        scrollHeight: { get: () => heights[name] },
        scrollTop: { get: () => top, set: (value: number) => {
          if (value === top) return;
          top = value;
          events.push(() => viewport.handlePaneScroll(name));
        } },
      });
    }
    const ref = name === "source" ? viewport.sourceScrollRef : viewport.previewScrollRef;
    (ref as { current: HTMLElement | null }).current = element;
  };
}
const panes = { source: pane("source"), preview: pane("preview") };
function Workspace() {
  viewport = useWorkspaceViewport(isBehind);
  return <><div ref={panes.source} /><div ref={panes.preview} /></>;
}

let root: Root;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => { frames.set(++id, run); return id; });
  vi.stubGlobal("cancelAnimationFrame", (old: number) => frames.delete(old));
  events = []; frames = new Map(); behind = false;
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Workspace />));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it.each(["switch", "resize"] as const)("moves the preview to the end once it caught up, after a pane %s while it was behind", async (cause) => {
  Object.assign(heights, { source: 2100, preview: 1100 });
  await settle();
  behind = true;
  viewport.sourceScrollRef.current!.scrollTop = 2000;
  await settle();
  await act(async () => viewport.setMobilePane("preview"));
  await settle();
  if (cause === "resize") {
    viewport.previewScrollRef.current!.scrollTop = 1000;
    window.innerWidth += 1;
    heights.preview = 1200;
    window.dispatchEvent(new Event("resize"));
    await settle();
  }
  const early = heights.preview - CLIENT_HEIGHT;
  expect(viewport.previewScrollRef.current!.scrollTop).toBe(early);
  heights.preview = 2100;
  behind = false;
  viewport.placeCaughtUpPreview();
  expect(viewport.previewScrollRef.current!.scrollTop).toBe(2000);
});

it("leaves the preview where the reader scrolled it right after a pane switch", async () => {
  Object.assign(heights, { source: 2100, preview: 1100 });
  await settle();
  behind = true;
  viewport.sourceScrollRef.current!.scrollTop = 2000;
  await settle();
  await act(async () => viewport.setMobilePane("preview"));
  await frame();
  expect(viewport.previewScrollRef.current!.scrollTop).toBe(1000);
  viewport.previewScrollRef.current!.scrollTop = 300;
  await settle();
  heights.preview = 2100;
  behind = false;
  viewport.placeCaughtUpPreview();
  expect(viewport.previewScrollRef.current!.scrollTop).toBe(300);
});
