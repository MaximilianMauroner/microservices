// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ documentRequest: vi.fn() }));
vi.mock("../../../products/documents/transport.js", () => ({ documentRequest: mocks.documentRequest }));

import { useDocumentHistory } from "../../../products/documents/document-history.js";

const checkpoints = ["c", "b", "a"].map((_id, index) => ({ _id, createdAt: 3 - index, createdBy: "Test", charCount: 1 }));
const body = (markdown: string) => ({ markdown });
const manyLines = (word: string, count = 1200) => Array.from({ length: count }, (_, i) => `${word} ${i}`).join("\n");

function History() {
  const history = useDocumentHistory({ token: "t", createdBy: "Test", canCreateCheckpoint: true, checkpoints: checkpoints as never, onCheckpoint: () => {} });
  return <div>{history.renderControl("desktop")}{history.dialog}</div>;
}

let host: HTMLDivElement;
let root: Root;
const rowCount = () => host.getElementsByClassName("diff-row").length;
const table = () => host.querySelector('[role="table"]');

/** Lets pending work run without act, which would hide the intermediate states. */
async function until(condition: () => boolean) {
  await vi.waitFor(() => { expect(condition()).toBe(true); }, { interval: 5, timeout: 20_000 });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<History />));
  await act(async () => host.querySelector<HTMLButtonElement>(".history-trigger")!.click());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
});
afterEach(async () => {
  root.unmount();
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const openComparison = () => [...host.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].at(-1)!.click();

it("shows the first rows with complete counts, then every row in order", async () => {
  mocks.documentRequest.mockResolvedValue({ older: body(manyLines("old")), newer: body(manyLines("new")) });
  const commits: number[] = [];
  const observer = new MutationObserver(() => {
    if (!table()) return;
    commits.push(rowCount());
    expect(host.querySelector(".diff-summary")!.textContent).toBe("+1,200 lines−1,200 lines");
    expect(table()!.getAttribute("aria-rowcount")).toBe("2400");
    expect(table()!.getAttribute("aria-busy")).toBe(String(rowCount() < 2400));
  });
  observer.observe(host, { childList: true, subtree: true });
  openComparison();
  await until(() => rowCount() === 2400);
  observer.disconnect();
  expect(commits[0]).toBe(400);
  expect(commits.length).toBeGreaterThan(1);
  expect(commits.every((count, i) => i === 0 || count - commits[i - 1]! <= 800)).toBe(true);
  const text = [...host.querySelectorAll(".diff-row code")].map((node) => node.textContent);
  expect(text).toEqual([...manyLines("old").split("\n"), ...manyLines("new").split("\n")]);
  expect(host.querySelectorAll('[role="row"]').length).toBe(2400);
  expect([...table()!.children].every((group) => group.getAttribute("role") === "rowgroup")).toBe(true);
});

it("shows an ordinary comparison in one go", async () => {
  mocks.documentRequest.mockResolvedValue({ older: body(manyLines("old", 1000)), newer: body(manyLines("new", 1000)) });
  const counts = new Set<number>();
  const observer = new MutationObserver(() => counts.add(rowCount()));
  observer.observe(host, { childList: true, subtree: true });
  openComparison();
  await until(() => rowCount() === 2000);
  observer.disconnect();
  expect([...counts]).toEqual([0, 2000]);
  expect(table()!.getAttribute("aria-busy")).toBe("false");
});

it("drops a half-shown comparison when another checkpoint is chosen", async () => {
  // Hold the next paint so the selection changes while the first comparison is still rendering.
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    if (!rowCount()) return request(callback);
    frames.set(--id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => {
    if (frame < 0) frames.delete(frame);
    else cancel(frame);
  });
  mocks.documentRequest.mockResolvedValueOnce({ older: body(manyLines("first", 4000)), newer: body("") });
  mocks.documentRequest.mockResolvedValueOnce({ older: body("second"), newer: body("other") });
  openComparison();
  await until(() => rowCount() > 0 && frames.size > 0);
  expect(rowCount()).toBe(400);
  const select = host.querySelector("select")!;
  select.value = "a";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => rowCount() === 2);
  // React runs the effect cleanup that cancels the frame after the new rows are already in the page.
  await vi.waitFor(() => { expect(frames.size, "the pending render was cancelled").toBe(0); }, { interval: 5 });
  expect([...host.querySelectorAll(".diff-row code")].map((node) => node.textContent)).toEqual(["second", "other"]);
  expect(host.querySelector(".diff-summary")!.textContent).toBe("+1 line−1 line");
});

it("says so when nothing changed", async () => {
  mocks.documentRequest.mockResolvedValue({ older: body("same"), newer: body("same\n") });
  openComparison();
  await until(() => table() !== null);
  expect(rowCount()).toBeGreaterThan(0);
  mocks.documentRequest.mockResolvedValue({ older: body(""), newer: body("") });
  const select = host.querySelector("select")!;
  select.value = "a";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => host.textContent!.includes("No changes between these checkpoints."));
});
