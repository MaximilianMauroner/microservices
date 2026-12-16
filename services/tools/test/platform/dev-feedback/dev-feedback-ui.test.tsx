// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ReportsInbox } from "../../../platform/dev-feedback/dev-feedback-ui.js";
import { setDevFeedbackState } from "../../../platform/dev-feedback/server-functions.js";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));
vi.mock("../../../platform/dev-feedback/server-functions.js", () => ({ setDevFeedbackState: vi.fn() }));

it("leaves a report open until the admin confirms the GitHub issue", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ReportsInbox reportsUrl="https://tools.example/reports" items={[
      { id: "r1", state: "open", app: "tools", kind: "bug", message: "Page is blank", page: "/", createdAt: "2026-10-10T12:00:00Z" }
    ]} />));
    const draft = container.querySelector<HTMLAnchorElement>('a[target="_blank"]')!;
    expect(draft.textContent).toBe("Draft GitHub issue");
    expect(draft.pathname).toMatch(/\/issues\/new$/);
    draft.addEventListener("click", (event) => event.preventDefault());
    await act(async () => draft.click());
    expect(setDevFeedbackState).not.toHaveBeenCalled();
    const mark = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Mark as on GitHub")!;
    await act(async () => mark.click());
    expect(setDevFeedbackState).toHaveBeenCalledExactlyOnceWith({ data: { id: "r1", state: "tracked" } });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
