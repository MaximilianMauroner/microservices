// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedbackForm, FeedbackQuestion, FeedbackSubmission } from "../../../products/feedback/domain.js";

const api = vi.hoisted(() => ({ update: vi.fn(), invalidate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useRouter: () => ({ invalidate: api.invalidate }), useNavigate: () => vi.fn(), useBlocker: vi.fn() }));
vi.mock("../../../platform/ui/components/app-shell.js", () => ({ AppShell: () => null }));
vi.mock("../../../products/feedback/server-functions.js", () => ({ createFeedbackForm: vi.fn(), deleteFeedbackForm: vi.fn(), deleteFeedbackSubmission: vi.fn(), getFeedbackInbox: vi.fn(), rotateFeedbackToken: vi.fn(), setFeedbackFormStatus: vi.fn(), updateFeedbackForm: api.update, updateFeedbackSubmission: vi.fn() }));
import { FeedbackFormPage } from "../../../products/feedback/ui.js";
import { canAddFeedbackIdentityQuestion, setFeedbackIdentityQuestion } from "../../../products/feedback/question-editor.js";

const questions = (count: number): FeedbackQuestion[] => Array.from({ length: count }, (_, index) => ({ id: `question_${index + 1}`, kind: "short_text", prompt: `Question ${index + 1}` }));
const form: FeedbackForm = { id: "form-1", publicToken: "token", language: "en", title: "Workshop", introduction: "Intro", questions: questions(2), status: "active", createdAt: "2026-09-27T08:00:00.000Z", updatedAt: "2026-09-27T08:00:00.000Z", responseCount: 1, unreadCount: 1 };
const submission: FeedbackSubmission = { id: "response-1", formId: form.id, formTitle: form.title, questionSnapshot: form.questions, answers: { identity: "Alice" }, submittedAt: "2026-09-27T08:00:00.000Z", reviewState: "unread", followUpState: "none" };

describe("identity question limit", () => {
  it("never adds a 21st question", () => {
    const full = questions(20);
    expect(canAddFeedbackIdentityQuestion(full)).toBe(false);
    expect(setFeedbackIdentityQuestion(full, true, "en")).toBe(full);
    expect(setFeedbackIdentityQuestion(questions(19), true, "en")).toHaveLength(20);
    const withIdentity = [...questions(19), { id: "identity", kind: "short_text", prompt: "Name" }] satisfies FeedbackQuestion[];
    expect(canAddFeedbackIdentityQuestion(withIdentity)).toBe(true);
    expect(setFeedbackIdentityQuestion(withIdentity, false, "en")).toHaveLength(19);
  });

  it("disables the identity checkbox at capacity and explains how to free a slot", () => {
    const html = renderToStaticMarkup(<FeedbackFormPage form={{ ...form, questions: questions(20) }} submissions={[]} publicOrigin="https://example.test" />);
    expect(html).toMatch(/<input id="feedback-identity" type="checkbox"[^>]* disabled=""[^>]* aria-describedby="feedback-identity-limit"/);
    expect(html).toContain("Remove one to ask for name or contact details.");
  });

  it("keeps the checkbox enabled below the limit", () => {
    const html = renderToStaticMarkup(<FeedbackFormPage form={form} submissions={[]} publicOrigin="https://example.test" />);
    expect(html).not.toMatch(/<input id="feedback-identity"[^>]* disabled=""/);
    expect(html).not.toContain("feedback-identity-limit");
  });
});

describe("form page tabs", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

  it("associates each tab with exactly one panel, rendered at every width", async () => {
    await act(async () => root.render(<FeedbackFormPage form={form} submissions={[submission]} publicOrigin="https://example.test" />));
    const tabs = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'));
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Responses (1)", "Edit form"]);
    const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")!)!);
    expect(panels.every((panel) => panel?.getAttribute("role") === "tabpanel")).toBe(true);
    expect(new Set(panels).size).toBe(2);
    // No breakpoint classes hide a panel: what the tab selects is what shows on mobile and desktop.
    for (const panel of panels) expect(panel.className).not.toMatch(/\b(sm|md|lg):(hidden|block)\b/);
    expect(panels[1]!.hidden).toBe(false);
    expect(panels[1]!.querySelector("#feedback-form-editor")).not.toBeNull();
    expect(panels[0]!.hidden).toBe(true);
    expect(panels[0]!.textContent).toContain("Alice");
  });

  it("moves between tabs with the arrow keys", async () => {
    await act(async () => root.render(<FeedbackFormPage form={form} submissions={[submission]} publicOrigin="https://example.test" />));
    const [responses, edit] = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'));
    await act(async () => edit!.focus());
    await act(async () => edit!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(responses);
    expect(responses!.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById(responses!.getAttribute("aria-controls")!)!.hidden).toBe(false);
    await act(async () => responses!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(edit);
    expect(edit!.getAttribute("aria-selected")).toBe("true");
  });

  it("labels the schema field", async () => {
    await act(async () => root.render(<FeedbackFormPage form={form} submissions={[]} publicOrigin="https://example.test" />));
    const field = container.querySelector<HTMLTextAreaElement>("#feedback-schema-json")!;
    expect(container.querySelector('label[for="feedback-schema-json"]')?.textContent).toBe("Form schema (JSON)");
    expect(field.dataset.slot).toBe("textarea");
  });
});
