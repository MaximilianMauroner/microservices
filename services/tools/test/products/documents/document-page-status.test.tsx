// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShareError } from "../../../products/documents/types.js";

const mocks = vi.hoisted(() => ({ documentRequest: vi.fn(), setTheme: vi.fn() }));
vi.mock("../../../products/documents/transport.js", () => ({ documentRequest: mocks.documentRequest, shareRequest: vi.fn() }));
vi.mock("../../../products/documents/collaborative-workspace", () => ({ CollaborativeWorkspace: () => <p>Workspace open</p> }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tanstack/react-router")>(),
  useLocation: ({ select }: { select: (location: Location) => unknown }) => select(window.location),
}));
vi.mock("../../../platform/ui/components/theme-provider.js", () => ({ useTheme: () => ({ theme: "dark", setTheme: mocks.setTheme }) }));

import { App } from "../../../products/documents/App.js";

let host: HTMLDivElement;
let root: Root;
const button = (text: string) => [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

async function openDocumentRoute() {
  window.history.replaceState(null, "", "/share/d/notes-md--abcdefghijklmnopqrst");
  await act(async () => root.render(<App />));
}

it("offers a retry for a temporary failure and opens the document on the next attempt", async () => {
  mocks.documentRequest
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce({ document: { token: "abcdefghijklmnopqrst", filename: "notes.md", expiresAt: Date.now() + 1000 }, content: {}, version: 0 });
  await openDocumentRoute();
  expect(host.textContent).toContain("This document could not be opened right now.");
  expect(host.textContent).not.toContain("Failed to fetch");
  await act(async () => button("Try again")!.click());
  expect(mocks.documentRequest).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Workspace open");
});

it("explains an unavailable link without a retry or initialization jargon", async () => {
  mocks.documentRequest.mockRejectedValueOnce(new ShareError("DOCUMENT_UNAVAILABLE", "This link is unavailable."));
  await openDocumentRoute();
  expect(host.textContent).toContain("This link is unavailable.");
  expect(host.textContent).toContain("expired or been removed");
  expect(host.textContent).not.toContain("initialized");
  expect(button("Try again")).toBeUndefined();
  expect(host.querySelector('a[href="/share"]')?.textContent).toBe("Create a new document");
});

it("uses the shared single-choice theme control on the landing page", async () => {
  window.history.replaceState(null, "", "/share");
  await act(async () => root.render(<App />));
  const group = host.querySelector('[role="radiogroup"][aria-label="Color theme"]')!;
  expect([...group.querySelectorAll('[role="radio"]')].map((node) => node.textContent)).toEqual(["Light", "Dark", "System"]);
  expect(group.querySelector('[aria-checked="true"]')?.textContent).toBe("Dark");
  expect(host.querySelector("[aria-pressed]")).toBeNull();
  await act(async () => (group.querySelector('[role="radio"]') as HTMLButtonElement).click());
  expect(mocks.setTheme.mock.calls[0]?.[0]).toBe("light");
});
