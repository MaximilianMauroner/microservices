// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManagePage } from "../../../products/publisher/ui/manage-page.js";
import type { ManagePageData, UploadSummary } from "../../../platform/protected-data.js";

vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));

const first: UploadSummary = {
  id: "a".repeat(32), kind: "file", filename: "first.txt", contentType: "text/plain", category: "documents",
  url: "https://tools.example.test/files/first.txt", bytes: 10, updatedAt: "2026-10-17T12:00:00.000Z"
};
const second: UploadSummary = { ...first, id: "b".repeat(32), filename: "second.txt", url: "https://tools.example.test/files/second.txt" };
const initial: ManagePageData = {
  uploads: [first, second],
  summary: { total: 2, activeBytes: 20, permanent: 2, temporary: 0, expiringSoon: 0, projects: [{ project: null, count: 2 }] }
};

let host: HTMLDivElement;
let root: Root;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ManagePage initial={initial} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const byLabel = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const byText = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === text);
const pageAlert = () => host.querySelector('[data-slot="alert"]');

it("confirms a row copy on its own icon without the page alert", async () => {
  await act(async () => byLabel("Copy link for first.txt").click());
  expect(writeText).toHaveBeenCalledWith(first.url);
  expect(byLabel("Copy link for first.txt").querySelector("svg.lucide-check")).not.toBeNull();
  expect(byLabel("Copy link for second.txt").querySelector("svg.lucide-check")).toBeNull();
  expect([...host.querySelectorAll('[role="status"]')].some((node) => node.textContent === "Link for first.txt copied.")).toBe(true);
  expect(pageAlert()).toBeNull();
  expect(host.textContent).not.toContain("Share link copied");
});

it("shows a failed row copy next to that row", async () => {
  writeText.mockImplementationOnce(() => Promise.reject(new Error("denied")));
  await act(async () => byLabel("Copy link for second.txt").click());
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Could not copy");
  expect(alert?.closest("tr")?.textContent).toContain("second.txt");
  expect(pageAlert()).toBeNull();
});

it("switches the inspector button to Copied and reports failure beside it", async () => {
  await act(async () => byText("Copy link")!.click());
  expect(writeText).toHaveBeenCalledWith(first.url);
  expect(byText("Copied")).toBeDefined();
  expect(pageAlert()).toBeNull();
  writeText.mockImplementationOnce(() => Promise.reject(new Error("denied")));
  await act(async () => byText("Copied")!.click());
  expect(byText("Copied")).toBeUndefined();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not copy the link");
  expect(pageAlert()).toBeNull();
});

it("copies every selected link from the selection bar", async () => {
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Select all visible files"]')!.click());
  await act(async () => byText("Copy links")!.click());
  expect(writeText).toHaveBeenCalledWith(`${first.url}\n${second.url}`);
  expect(byText("Copied")).toBeDefined();
  expect(host.textContent).toContain("2 links copied.");
  expect(pageAlert()).toBeNull();
});
