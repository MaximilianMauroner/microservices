// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settlesOpen, useSidebarSwipe } from "../../../platform/ui/components/ui/use-sidebar-swipe.js";

const WIDTH = 288;
let root: Root;
let time = 0;

function Page() {
  const [open, setOpen] = useState(false);
  const swipe = useSidebarSwipe({ enabled: true, open, setOpen });
  return (
    <>
      <button onClick={() => setOpen(true)}>Menu</button>
      <p>Text</p>
      <input type="range" />
      <div id="chart" style={{ touchAction: "pan-y" }} />
      <div id="table" style={{ overflowX: "auto" }}><span /></div>
      {open ? <div id="panel" role="dialog" data-open="" ref={swipe.panelRef} /> : null}
    </>
  );
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(WIDTH);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  time = 1000;
  await act(async () => root.render(<Page />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const panel = () => document.querySelector<HTMLElement>("#panel");

async function touch(type: string, target: Element, x: number, y = 0, wait = 200) {
  time += wait;
  const event = new Event(type, { bubbles: true, cancelable: true });
  const point = { identifier: 1, clientX: x, clientY: y };
  Object.defineProperties(event, {
    timeStamp: { value: time },
    changedTouches: { value: [point] },
    touches: { value: type === "touchend" ? [] : [point] }
  });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

async function swipe(selector: string, points: [number, number][], wait?: number) {
  const target = document.querySelector(selector)!;
  await touch("touchstart", target, ...points[0]!);
  for (const point of points.slice(1)) await touch("touchmove", target, ...point, wait);
  await touch("touchend", target, ...points.at(-1)!, wait);
}

it("opens with a swipe from the middle of the page, and the panel follows the finger", async () => {
  const text = document.querySelector("p")!;
  await touch("touchstart", text, 100);
  expect((await touch("touchmove", text, 110)).defaultPrevented).toBe(true);
  await touch("touchmove", text, 110 + WIDTH / 4);
  expect(panel()!.style.translate).toBe("-75% 0");
  await touch("touchmove", text, 110 + WIDTH * 0.75);
  await touch("touchend", text, 110 + WIDTH * 0.75);
  expect(panel()).not.toBeNull();
  expect(panel()!.style.translate).toBe("");
});

it("closes again when a slow swipe stops before half way", async () => {
  await swipe("p", [[100, 0], [110, 0], [170, 0]]);
  expect(panel()).toBeNull();
});

it("opens with a short flick", async () => {
  await swipe("p", [[100, 0], [110, 0], [140, 0], [170, 0]], 16);
  expect(panel()).not.toBeNull();
});

it("closes with a swipe to the left", async () => {
  await act(async () => document.querySelector("button")!.click());
  await swipe("#panel", [[250, 0], [240, 0], [50, 0]]);
  expect(panel()).toBeNull();
});

it("leaves scrolling, sliders, charts and swipes to the left alone", async () => {
  await swipe("p", [[100, 0], [110, 40], [300, 60]], 16);
  await swipe("input", [[100, 0], [110, 0], [300, 0]], 16);
  await swipe("#chart", [[100, 0], [110, 0], [300, 0]], 16);
  await swipe("p", [[300, 0], [290, 0], [100, 0]], 16);
  expect(panel()).toBeNull();
});

it("lets a scrolled table scroll back before the sidebar opens", async () => {
  const table = document.querySelector("#table")!;
  table.scrollLeft = 40;
  await swipe("#table span", [[100, 0], [110, 0], [300, 0]], 16);
  expect(panel()).toBeNull();
  table.scrollLeft = 0;
  await swipe("#table span", [[100, 0], [110, 0], [300, 0]], 16);
  expect(panel()).not.toBeNull();
});

it("stays closed while another dialog is open", async () => {
  document.body.insertAdjacentHTML("beforeend", '<div role="dialog" data-open></div>');
  await swipe("p", [[100, 0], [110, 0], [300, 0]], 16);
  expect(panel()).toBeNull();
});

it("goes by speed first and distance second", () => {
  expect(settlesOpen(0.1, 1)).toBe(true);
  expect(settlesOpen(0.9, -1)).toBe(false);
  expect(settlesOpen(0.6, 0.1)).toBe(true);
  expect(settlesOpen(0.4, 0)).toBe(false);
});
