// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManagePage } from "../../../products/publisher/ui/manage-page.js";
import type { ManagePageData, UploadSummary } from "../../../platform/protected-data.js";

vi.mock("../../../platform/ui/components/ui/use-mobile.js", () => ({ useIsMobile: () => false }));
vi.mock("../../../platform/ui/components/form-controls.js", () => ({
  AppSelect: ({ options, onValueChange, ...props }: { options: Array<{ value: string; label: string }>; onValueChange: (value: string) => void }) =>
    <select {...props} onChange={(event) => onValueChange(event.currentTarget.value)}>{options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select>
}));

const upload: UploadSummary = {
  id: "a".repeat(32), kind: "file", filename: "loaded.txt", contentType: "text/plain", category: "documents",
  url: "https://tools.example.test/files/loaded.txt", bytes: 2048, updatedAt: "2026-10-17T12:00:00.000Z"
};
const summary = { total: 3, activeBytes: 4096, permanent: 2, temporary: 1, expiringSoon: 1, projects: [{ project: null, count: 3 }] };
const empty = { total: 0, activeBytes: 0, permanent: 0, temporary: 0, expiringSoon: 0, projects: [] };

let host: HTMLDivElement;
let root: Root;
let requests: Array<{ url: URL; finish: (response: Response) => void }>;
const radio = (group: string, text: string) => [...host.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${group}"] [role="radio"]`)]
  .find((node) => node.textContent?.trim().startsWith(text))!;
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === text);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  requests = [];
  vi.stubGlobal("fetch", vi.fn((path: string) => path === "/health/publisher"
    ? Promise.resolve(Response.json({ ok: true }))
    : new Promise<Response>((resolve) => { requests.push({ url: new URL(path, "https://tools.example.test"), finish: resolve }); })));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(initial: ManagePageData) {
  await act(async () => root.render(<ManagePage initial={initial} />));
}

it("filters type and expiry with single-choice groups that each have a clearing option", async () => {
  await render({ uploads: [upload], summary });
  expect(host.querySelector("[aria-pressed]")).toBeNull();
  expect(radio("Artifact type", "Any type").getAttribute("aria-checked")).toBe("true");
  expect(radio("Expiry", "Any expiry").getAttribute("aria-checked")).toBe("true");

  await act(async () => radio("Expiry", "Permanent").click());
  expect(requests.at(-1)!.url.searchParams.get("expiry")).toBe("persistent");
  expect(radio("Expiry", "Permanent").getAttribute("aria-checked")).toBe("true");
  await act(async () => requests.at(-1)!.finish(Response.json({ uploads: [upload] })));

  await act(async () => radio("Expiry", "Any expiry").click());
  expect(requests.at(-1)!.url.searchParams.get("expiry")).toBe("all");
  await act(async () => requests.at(-1)!.finish(Response.json({ uploads: [upload] })));

  await act(async () => radio("Artifact type", "Plans").click());
  expect(requests.at(-1)!.url.searchParams.get("kind")).toBe("html");
  await act(async () => requests.at(-1)!.finish(Response.json({ uploads: [upload] })));
  await act(async () => radio("Artifact type", "Any type").click());
  expect(requests.at(-1)!.url.searchParams.get("kind")).toBe("all");
});

it("welcomes a first-time user with a link to publish", async () => {
  await render({ uploads: [], summary: empty });
  expect(host.textContent).toContain("Nothing published yet");
  expect(host.textContent).not.toContain("match");
  expect([...host.querySelectorAll('a[href="/publisher"]')].some((link) => link.textContent?.includes("Publish a file"))).toBe(true);
  expect(button("Clear filters")).toBeUndefined();
});

it("offers to clear filters when nothing matches and resets every filter", async () => {
  await render({ uploads: [upload], summary });
  await act(async () => radio("Artifact type", "Files").click());
  await act(async () => requests.at(-1)!.finish(Response.json({ uploads: [] })));
  expect(host.textContent).toContain("No published files match");
  expect(host.textContent).not.toContain("Nothing published yet");
  await act(async () => button("Clear filters")!.click());
  expect(Object.fromEntries(requests.at(-1)!.url.searchParams)).toMatchObject({ kind: "all", expiry: "all", category: "all", project: "all", q: "" });
  expect(radio("Artifact type", "Any type").getAttribute("aria-checked")).toBe("true");
});

it("shows a failed read as a failure with a retry, not as an empty library", async () => {
  await render({ uploads: [upload], summary });
  await act(async () => radio("Artifact type", "Files").click());
  await act(async () => requests.at(-1)!.finish(Response.json({}, { status: 400 })));
  expect(host.textContent).toContain("Published files could not be loaded");
  expect(host.textContent).not.toContain("No published files match");
  const before = requests.length;
  await act(async () => button("Try again")!.click());
  expect(requests).toHaveLength(before + 1);
  expect(requests.at(-1)!.url.searchParams.get("kind")).toBe("file");
  await act(async () => requests.at(-1)!.finish(Response.json({ uploads: [] })));
  expect(host.textContent).toContain("No published files match");
});
