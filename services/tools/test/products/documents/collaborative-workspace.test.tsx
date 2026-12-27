// @vitest-environment jsdom

import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { Editor } from "@tiptap/core";
import { receiveTransaction, sendableSteps } from "prosemirror-collab";
import { AllSelection } from "@tiptap/pm/state";
import { ShareError } from "../../../products/documents/types.js";
import { applySteps } from "../../../products/documents/protocol.js";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.unmock("@tanstack/react-router");

const TOKEN = "abcdefghijklmnopqrst";
const publicDocument = {
  token: TOKEN,
  filename: "sync-errors.md",
  createdAt: 1_000,
  updatedAt: 1_000,
  expiresAt: Date.now() + 60_000,
  pinned: false,
  format: "markdown" as const,
};
let liveEditor: Editor;
let reportSyncError: ((error: Error) => void) | undefined;

vi.mock("../../../platform/ui/components/theme-provider.js", () => ({ useTheme: () => ({ theme: "system", setTheme: vi.fn() }) }));

vi.mock("../../../products/documents/transport.js", () => ({
  documentRequest: async (token: string, path: string) => {
    if (path) return null;
    if (token !== TOKEN) return new Promise(() => {});
    return { document: publicDocument, content: initialContent, version: 0 };
  },
}));
vi.mock("../../../products/documents/sync-extension.js", async () => {
  const { Extension } = await import("@tiptap/core");
  const { collab } = await import("prosemirror-collab");
  return { documentSyncExtension: (options: { onError: (error: Error) => void }) => {
    reportSyncError = options.onError;
    return Extension.create({ name: "test-sync", addProseMirrorPlugins() {
      liveEditor = this.editor;
      return [collab({ version: 0 })];
    } });
  } };
});
const initialContent = { type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: "initial" }] }] };

import { App } from "../../../products/documents/App.js";
const documentUrl = `/share/d/sync-errors.md--${TOKEN}`;

describe("collaborative workspace", () => {
  let container: HTMLDivElement;
  let root: Root;
  let history: ReturnType<typeof createMemoryHistory>;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("scrollTo", vi.fn());
    reportSyncError = undefined;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    history = createMemoryHistory({ initialEntries: [documentUrl] });
    const parent = createRootRoute();
    const route = createRoute({ getParentRoute: () => parent, path: "/share/d/$slug", component: App });
    const home = createRoute({ getParentRoute: () => parent, path: "/share", component: () => null });
    const router = createRouter({ routeTree: parent.addChildren([route, home]), history });
    await router.load();
    await act(async () => { root.render(<RouterProvider router={router} />); });
  });

  describe("a LaTeX source download", () => {
    beforeAll(() => { Object.assign(publicDocument, { format: "latex" }); });
    afterAll(() => { Object.assign(publicDocument, { format: "markdown" }); });

    it("keeps the link and its file long enough for the Android app to read them", async () => {
      const revoke = vi.fn();
      vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:test", revokeObjectURL: revoke }));
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      vi.useFakeTimers();
      const button = [...container.querySelectorAll("button")].find((item) => item.textContent?.includes("Download .tex"))!;
      await act(async () => button.click());
      expect(document.querySelector('a[href="blob:test"][download="sync-errors.md"]')).not.toBeNull();
      expect(revoke).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(revoke).toHaveBeenCalledWith("blob:test");
      expect(document.querySelector('a[href="blob:test"]')).toBeNull();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });
  });

  it("offers the document URL when clipboard access fails", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    await act(async () => container.querySelector<HTMLButtonElement>(".direct-copy")!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Copy failed");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Document link"]')?.value).toBe(window.location.href);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it.each(["HISTORY_UNAVAILABLE", "DOCUMENT_UNAVAILABLE"] as const)(
    "keeps the editor mounted when navigation is canceled after %s", async code => {
      const confirm = vi.fn().mockReturnValue(false);
      vi.stubGlobal("confirm", confirm);
      const storage = [JSON.stringify(localStorage), JSON.stringify(sessionStorage)];
      await act(async () => {
        liveEditor.view.dispatch(liveEditor.state.tr.insertText("private draft\n", 1));
        reportSyncError?.(new ShareError(code, "unavailable"));
      });
      const links = container.querySelectorAll<HTMLAnchorElement>(".topbar-identity a");
      expect(links).toHaveLength(2);
      for (const link of links) {
        expect(link.target).toBe("_blank");
        expect(link.rel).toContain("noopener");
      }
      const latest = container.querySelector<HTMLAnchorElement>("[role=alert] a");
      if (code === "HISTORY_UNAVAILABLE") expect(latest?.target).toBe("_blank");
      else expect(latest).toBeNull();
      await act(async () => { history.push(`${documentUrl}#section`); });
      expect(confirm).not.toHaveBeenCalled();
      await act(async () => { history.push("/share"); });
      expect(confirm).toHaveBeenCalledOnce();
      expect(history.location.pathname).toBe(documentUrl);
      const source = container.querySelector<HTMLTextAreaElement>('[aria-label="Your unsaved source"]')!;
      expect(source.value).toBe("private draft\ninitial");
      expect(source.readOnly).toBe(true);
      expect([JSON.stringify(localStorage), JSON.stringify(sessionStorage)]).toEqual(storage);
      confirm.mockReturnValue(true);
      await act(async () => { history.replace("/share"); });
      expect(history.location.pathname).toBe("/share");
      expect(container.querySelector(".tiptap")).toBeNull();
    },
  );

  it("does not mount the previous snapshot while a different document loads", async () => {
    await act(async () => { history.push("/share/d/other.md--zyxwvutsrqponmlkjihg"); });
    expect(container.textContent).toContain("Opening shared document");
    expect(container.querySelector(".tiptap")).toBeNull();
    expect(container.textContent).not.toContain("initial");
  });

  it("clears a save error only after pending edits are acknowledged", async () => {
    await act(async () => {
      liveEditor.view.dispatch(liveEditor.state.tr.insertText("pending edit", 1));
      reportSyncError?.(new Error("temporary failure"));
    });
    expect(container.querySelector(".save-status-error")?.textContent).toContain("Save failed");
    await act(async () => { liveEditor.view.dispatch(liveEditor.state.tr.insertText("retry", 1)); });
    expect(container.querySelector(".save-status-error")).not.toBeNull();
    const pending = sendableSteps(liveEditor.state)!;
    await act(async () => {
      liveEditor.view.dispatch(receiveTransaction(liveEditor.state, pending.steps, pending.steps.map(() => pending.clientID)));
    });
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.querySelector(".save-status")?.textContent).toContain("Saved");
    expect(container.querySelector(".wordmark")?.hasAttribute("target")).toBe(false);
    const confirm = vi.fn();
    vi.stubGlobal("confirm", confirm);
    await act(async () => { history.push("/share"); });
    expect(history.location.pathname).toBe("/share");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("rejects oversized edits without losing saved source and accepts a smaller paste", async () => {
    await act(async () => { liveEditor.view.dispatch(liveEditor.state.tr.insertText("x".repeat(500_001), 1)); });
    expect(liveEditor.state.doc.textContent).toBe("initial");
    expect(sendableSteps(liveEditor.state)).toBeNull();
    expect(container.querySelector("[role=alert]")?.textContent).toContain("500,000 characters");
    await act(async () => { liveEditor.view.dispatch(liveEditor.state.tr.insertText("\\".repeat(300_000), 1)); });
    expect(liveEditor.state.doc.textContent).toBe("initial");
    expect(container.querySelector("[role=alert]")?.textContent).toContain("after encoding");
    await act(async () => { liveEditor.view.dispatch(liveEditor.state.tr.insertText("short prompt", 1)); });
    expect(liveEditor.state.doc.textContent).toContain("short prompt");
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it("pastes multiline source over the whole document as server-compatible steps", async () => {
    const source = '# pasted source\n\nQuotes " and backslashes \\ α 😀\n';
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => source.replace(/\n/g, "\r\n") } });
    await act(async () => {
      liveEditor.view.dispatch(liveEditor.state.tr.setSelection(new AllSelection(liveEditor.state.doc)));
      liveEditor.view.pasteText(source, event as ClipboardEvent);
    });
    expect(liveEditor.state.doc.childCount).toBe(1);
    expect(liveEditor.state.doc.textContent).toBe(source);
    const pending = sendableSteps(liveEditor.state)!;
    expect(applySteps(initialContent, pending.steps.map(step => step.toJSON())).markdown).toBe(source);
  });

  it("keeps a retryable error visible without disabling editing", async () => {
    expect(reportSyncError).toBeDefined();

    await act(async () => {
      reportSyncError?.(new Error("temporary failure"));
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "may not be saved",
    );
    expect(container.querySelector(".save-status-error")?.textContent).toContain(
      "Save failed",
    );
    expect(container.querySelector(".tiptap")?.getAttribute("contenteditable"))
      .toBe("true");

    const historyButton = container.querySelector<HTMLButtonElement>(
      ".history-control-desktop .history-trigger",
    );
    await act(async () => {
      historyButton?.click();
    });
    const checkpointButton = container.querySelector<HTMLButtonElement>(
      ".history-control-desktop .history-menu button",
    );
    expect(checkpointButton?.disabled).toBe(true);
  });

  it("latches document unavailability and disables editing and checkpoints", async () => {
    expect(reportSyncError).toBeDefined();

    await act(async () => {
      reportSyncError?.(new Error("temporary failure"));
    });

    await act(async () => {
      reportSyncError?.(
        new ShareError("DOCUMENT_UNAVAILABLE", "expired"),
      );
    });
    await act(async () => {
      reportSyncError?.(new Error("later retryable failure"));
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("no longer available");
    expect(alert?.textContent).not.toContain("try editing again");
    expect(container.querySelector(".tiptap")?.getAttribute("contenteditable"))
      .toBe("false");
    expect(container.querySelector(".save-status-error")?.textContent).toContain(
      "Save failed",
    );

    const historyButton = container.querySelector<HTMLButtonElement>(
      ".history-control-desktop .history-trigger",
    );
    await act(async () => {
      historyButton?.click();
    });
    const checkpointButton = container.querySelector<HTMLButtonElement>(
      ".history-control-desktop .history-menu button",
    );
    expect(checkpointButton?.disabled).toBe(true);
  });
});
