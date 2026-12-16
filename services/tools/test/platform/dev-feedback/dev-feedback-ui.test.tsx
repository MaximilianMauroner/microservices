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

it("keeps each report disabled until its own update finishes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const resolvers = new Map<string, () => void>();
  vi.mocked(setDevFeedbackState).mockReset().mockImplementation(((options: { data: { id: string } }) => new Promise<void>((resolve) => { resolvers.set(options.data.id, resolve); })) as never);
  const container = document.createElement("div");
  const root = createRoot(container);
  const doneButton = (id: string) => container.querySelector<HTMLLIElement>(`li[id="${id}"]`)!.querySelector<HTMLButtonElement>("button:last-of-type")!;
  try {
    await act(async () => root.render(<ReportsInbox reportsUrl="https://tools.example/reports" items={[
      { id: "r1", state: "open", app: "tools", kind: "bug", message: "First", page: "/", createdAt: "2026-10-10T12:00:00Z" },
      { id: "r2", state: "open", app: "tools", kind: "feature", message: "Second", page: "/", createdAt: "2026-10-10T12:00:00Z" }
    ]} />));
    await act(async () => doneButton("r1").click());
    await act(async () => doneButton("r2").click());
    expect(doneButton("r1").disabled).toBe(true);
    expect(doneButton("r2").disabled).toBe(true);
    await act(async () => resolvers.get("r2")!());
    expect(doneButton("r1").disabled).toBe(true);
    expect(doneButton("r2").disabled).toBe(false);
    await act(async () => doneButton("r1").click());
    expect(setDevFeedbackState).toHaveBeenCalledTimes(2);
    await act(async () => resolvers.get("r1")!());
    expect(doneButton("r1").disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
