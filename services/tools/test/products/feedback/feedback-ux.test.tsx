// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FeedbackForm, type FeedbackSubmission } from "../../../products/feedback/domain.js";

const update = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useRouter: () => ({ invalidate: vi.fn() }), useNavigate: () => vi.fn(), useBlocker: vi.fn() }));
vi.mock("../../../platform/ui/components/app-shell.js", () => ({ AppShell: () => null }));
vi.mock("../../../products/feedback/server-functions.js", () => ({ updateFeedbackSubmission: update, createFeedbackForm: vi.fn(), deleteFeedbackForm: vi.fn(), deleteFeedbackSubmission: vi.fn(), duplicateFeedbackForm: vi.fn(), leaveFeedbackForm: vi.fn(), shareFeedbackForm: vi.fn(), unshareFeedbackForm: vi.fn(), rotateFeedbackToken: vi.fn(), setFeedbackFormStatus: vi.fn(), updateFeedbackForm: vi.fn() }));
import { FeedbackInbox, FeedbackResponsePage } from "../../../products/feedback/ui.js";
import { addFeedbackFollowUpQuestions } from "../../../products/feedback/question-editor.js";
import { PublicFeedbackPage } from "../../../products/feedback/public-page.js";

const form: FeedbackForm = { id: "form", publicToken: "token", language: "en", title: "Feedback", introduction: "Intro", questions: [{ id: "answer", kind: "short_text", prompt: "Your answer" }], status: "active", createdAt: "2026-09-27T08:00:00Z", updatedAt: "2026-09-27T08:00:00Z", responseCount: 1, unreadCount: 1 };
const submission: FeedbackSubmission = { id: "response", formId: form.id, formTitle: form.title, questionSnapshot: form.questions, answers: { answer: "Hello" }, submittedAt: "2026-09-27T08:00:00Z", reviewState: "unread", followUpState: "done" };

describe("feedback recovery and actions", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); container = document.createElement("div"); document.body.append(container); root = createRoot(container); update.mockClear(); });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
  it("uses the form language for controls and keeps the author’s title", async () => {
    await act(async () => root.render(<PublicFeedbackPage form={{ ...form, language: "de" }} submitted={false} />));
    expect(container.querySelector("main[lang=de] h1")?.textContent).toBe(form.title);
    expect(container.querySelector("button[type=submit]")?.textContent).toBe("Rückmeldung senden");
  });

  it("keeps an answer and offers a retry when submission fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await act(async () => root.render(<PublicFeedbackPage form={form} submitted={false} />));
    const input = container.querySelector<HTMLInputElement>('[name="answer"]')!;
    input.value = "My answer";
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("try again");
    expect(input.value).toBe("My answer");
  });
  it("focuses the first invalid field, keeps the answers and explains each problem in German", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const questions = addFeedbackFollowUpQuestions([], "de");
    await act(async () => root.render(<PublicFeedbackPage form={{ ...form, questions, language: "de" }} submitted={false} />));
    const meeting = container.querySelector<HTMLInputElement>('[value="Ein Treffen"]')!;
    const details = container.querySelector<HTMLTextAreaElement>('[name="details:follow_up"]')!;
    const contact = container.querySelector<HTMLInputElement>('[name="follow_up_contact"]')!;
    await act(async () => meeting.click());
    details.value = "a".repeat(4001);
    await act(async () => container.querySelector("form")!.requestSubmit());
    expect(fetch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(details);
    expect(details.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(details.getAttribute("aria-describedby")!)?.textContent).toContain("kürze");
    expect(contact.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(contact.getAttribute("aria-describedby")!)?.textContent).toContain("Kontaktmöglichkeit");
    expect(meeting.checked).toBe(true);
    expect(details.value).toHaveLength(4001);
    details.value = "Am Dienstag";
    await act(async () => container.querySelector("form")!.requestSubmit());
    expect(document.activeElement).toBe(contact);
    expect(details.hasAttribute("aria-invalid")).toBe(false);
    expect(details.value).toBe("Am Dienstag");
  });
  it("focuses the first question for an empty response and maps server errors to the exact control", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: "invalid_choice", field: "follow_up" }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: "invalid_share_duration" }, { status: 400 }));
    vi.stubGlobal("fetch", fetch);
    const questions = addFeedbackFollowUpQuestions(form.questions, "en");
    await act(async () => root.render(<PublicFeedbackPage form={{ ...form, questions }} submitted={false} />));
    const answer = container.querySelector<HTMLInputElement>('[name="answer"]')!;
    const submit = () => act(async () => container.querySelector("form")!.requestSubmit());
    await submit();
    expect(document.activeElement).toBe(answer);
    expect(fetch).not.toHaveBeenCalled();
    answer.value = "Hello";
    await submit();
    const radio = container.querySelector<HTMLInputElement>('[name="follow_up"]')!;
    expect(document.activeElement).toBe(radio);
    expect(document.getElementById(radio.getAttribute("aria-describedby")!)?.textContent).toContain("Choose one");
    await submit();
    expect(document.activeElement).toBe(container.querySelector('[name="__share_days"]'));
    expect(radio.hasAttribute("aria-invalid")).toBe(false);
    expect(answer.value).toBe("Hello");
  });
  it("lets a respondent clear a choice together with its explanation", async () => {
    const choiceForm = { ...form, questions: [{ id: "mood", kind: "choice" as const, prompt: "Mood", options: ["Good", "Bad"] }] };
    await act(async () => root.render(<PublicFeedbackPage form={choiceForm} submitted={false} />));
    const details = container.querySelector("textarea")!;
    await act(async () => container.querySelector<HTMLInputElement>('input[value="Good"]')!.click());
    details.value = "Because";
    await act(async () => Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Clear answer")!.click());
    expect(Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]')).some((radio) => radio.checked)).toBe(false);
    expect(details.value).toBe("");
  });
  it("offers follow-up actions only for requested follow-ups and reopens them in both views", async () => {
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[submission]} />));
    const reopen = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Reopen follow-up")!;
    await act(async () => reopen.click());
    expect(update).toHaveBeenLastCalledWith({ data: { submissionId: "response", reviewState: "unread", followUpState: "wanted" } });
    await act(async () => root.render(<FeedbackInbox forms={[form]} submissions={[{ ...submission, followUpState: "none" }]} />));
    expect(container.textContent).not.toContain("Follow-up done");
    await act(async () => root.render(<FeedbackResponsePage submission={submission} />));
    await act(async () => Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Reopen follow-up")!.click());
    expect(update).toHaveBeenLastCalledWith({ data: { submissionId: "response", reviewState: "unread", followUpState: "wanted" } });
    await act(async () => root.render(<FeedbackResponsePage submission={{ ...submission, followUpState: "none" }} />));
    expect(container.textContent).not.toContain("follow-up");
  });
});
