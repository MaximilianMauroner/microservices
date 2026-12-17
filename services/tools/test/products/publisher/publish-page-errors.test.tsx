// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PublishPage } from "../../../products/publisher/ui/publish-page.js";

const directUpload = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("../../../products/publisher/ui/direct-upload.js", () => ({ uploadDirectFile: directUpload.upload }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function failUploadWith(error: unknown) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url === "/health/publisher"
    ? Response.json({ ok: true }) : Response.json({ uploads: [] })));
  directUpload.upload.mockRejectedValue(error);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PublishPage />));
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["abc"], "notes.txt")] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(directUpload.upload).toHaveBeenCalled());
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Upload failed"));
    return [...host.querySelectorAll('p[role="alert"]')].map((node) => node.textContent ?? "");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

it.each([
  ["a browser network error", new TypeError("Failed to fetch"), "The connection was interrupted. Check your network, then retry to resume."],
  ["a parser error", new SyntaxError("Unexpected token '<', \"<html>\" is not valid JSON"), "Publisher could not finish this upload. Retry in a moment."],
  ["an HTTP status", new Error("Upload failed (HTTP 502)."), "Publisher could not finish this upload. Retry in a moment."]
])("shows a plain next step instead of %s", async (_name, error, expected) => {
  const alerts = await failUploadWith(error);
  expect(alerts.length).toBeGreaterThan(0);
  for (const text of alerts) {
    expect(text).toBe(expected);
    expect(text).not.toMatch(/fetch|token|JSON|HTTP|502|<html>/i);
  }
});

it("keeps a plain upload message from the upload client", async () => {
  const alerts = await failUploadWith(new Error("This file is over the upload size limit. Choose a smaller file."));
  expect(alerts).toContain("This file is over the upload size limit. Choose a smaller file.");
});
