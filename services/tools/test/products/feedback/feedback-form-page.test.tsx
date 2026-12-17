import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FeedbackQuestion, PersonalFeedbackForm } from "../../../products/feedback/domain.js";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useRouter: () => ({ invalidate: vi.fn() }), useNavigate: () => vi.fn(), useBlocker: vi.fn() }));
vi.mock("../../../platform/ui/components/app-shell.js", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../../products/feedback/server-functions.js", () => ({ getOlderFeedbackResponses: vi.fn(), createFeedbackForm: vi.fn(), deleteFeedbackForm: vi.fn(), deleteFeedbackSubmission: vi.fn(), duplicateFeedbackForm: vi.fn(), leaveFeedbackForm: vi.fn(), shareFeedbackForm: vi.fn(), unshareFeedbackForm: vi.fn(), rotateFeedbackToken: vi.fn(), setFeedbackFormStatus: vi.fn(), updateFeedbackForm: vi.fn(), updateFeedbackSubmission: vi.fn() }));
import { FeedbackFormPage } from "../../../products/feedback/form-page.js";
import { canAddFeedbackIdentityQuestion, setFeedbackIdentityQuestion } from "../../../products/feedback/question-editor.js";

const questions = (count: number): FeedbackQuestion[] => Array.from({ length: count }, (_, index) => ({ id: `question_${index + 1}`, kind: "short_text", prompt: `Question ${index + 1}` }));
const form: PersonalFeedbackForm = { access: "owner", sharedWith: [], id: "form-1", publicToken: "token", language: "en", title: "Workshop", introduction: "Intro", questions: questions(2), status: "active", createdAt: "2026-09-27T08:00:00.000Z", updatedAt: "2026-09-27T08:00:00.000Z", responseCount: 0, unreadCount: 0 };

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
    expect(html).toMatch(/<input type="checkbox"[^>]* disabled=""[^>]* aria-describedby="feedback-identity-hint"/);
    expect(html).toContain("Remove one to ask for a name or contact details.");
    expect(renderToStaticMarkup(<FeedbackFormPage form={form} submissions={[]} publicOrigin="https://example.test" />)).not.toMatch(/<input type="checkbox"[^>]* disabled=""[^>]* aria-describedby="feedback-identity-hint"/);
  });
});
