import { describe, expect, it, vi } from "vitest";
import { submitPublicFeedback } from "../../../products/feedback/public-handler.js";
import { DEFAULT_FEEDBACK_INTRODUCTION, FEEDBACK_TEMPLATE, feedbackChoiceDetailsKey, type FeedbackForm } from "../../../products/feedback/domain.js";

const form: FeedbackForm = { id: "d9a728ca-4953-44bd-bc46-c636fb6e39d4", publicToken: "token", language: "en", title: "Post-hangout feedback", introduction: DEFAULT_FEEDBACK_INTRODUCTION, questions: FEEDBACK_TEMPLATE, status: "active", createdAt: "2026-08-24T12:00:00.000Z", updatedAt: "2026-08-24T12:00:00.000Z", responseCount: 0, unreadCount: 0 };

describe("public feedback submission", () => {
  it("stores a valid same-origin response and redirects", async () => {
    const createSubmission = vi.fn().mockResolvedValue({ id: "submission-id" });
    const response = await submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { origin: "https://tools.example.test", "content-type": "application/x-www-form-urlencoded" }, body: "comfort=Mixed&details%3Acomfort=I+needed+more+quiet&disliked=Please+listen" }), { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/feedback/confirmation?locale=en");
    expect(createSubmission).toHaveBeenCalledWith(form, { comfort: "Mixed", [feedbackChoiceDetailsKey("comfort")]: "I needed more quiet", disliked: "Please listen" }, expect.any(Array), undefined);
  });

  it("creates a time-limited response link only when the respondent selects one", async () => {
    const shareToken = "a".repeat(43);
    const expiresAt = "2026-10-01T12:00:00.000Z";
    const createSubmission = vi.fn().mockResolvedValue({ id: "submission-id", shareToken, shareExpiresAt: expiresAt });
    const response = await submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "comfort=Mixed&__share_days=7" }), { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }));
    expect(response.headers.get("location")).toBe(`/feedback/confirmation?locale=en&share=${shareToken}&expires=${encodeURIComponent(expiresAt)}`);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(createSubmission).toHaveBeenCalledWith(form, { comfort: "Mixed" }, expect.any(Array), 7);
  });

  it.each([
    ["comfort", "Invalid", "invalid_choice"],
    ["details:comfort", "a".repeat(4001), "answer_too_long"],
  ])("identifies %s in a validation error without echoing the answer", async (field, value, error) => {
    const createSubmission = vi.fn();
    const request = new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { accept: "application/json" }, body: new URLSearchParams({ [field]: value }) });
    const response = await submitPublicFeedback(input(request, { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error, field });
    expect(createSubmission).not.toHaveBeenCalled();
  });

  it("returns an inline error for fetch submissions without losing form state", async () => {
    const request = new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: "comfort=Mixed" });
    const response = await submitPublicFeedback(input(request, { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission: vi.fn().mockRejectedValue(new Error("database unavailable")) }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "submission_failed" });
  });

  it("returns a standalone confirmation location for a successful fetch submission", async () => {
    const request = new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: "comfort=Mixed" });
    const response = await submitPublicFeedback(input(request, { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission: vi.fn().mockResolvedValue({ id: "submission-id" }) }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ location: "/feedback/confirmation?locale=en" });
  });

  it("keeps a custom share_days question separate from the sharing control", async () => {
    const createSubmission = vi.fn().mockResolvedValue({ id: "submission-id" });
    const customForm = { ...form, questions: [...form.questions, { id: "share_days", kind: "short_text" as const, prompt: "How long?" }] };
    await submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "share_days=A+week&__share_days=7" }), { getPublicForm: vi.fn().mockResolvedValue(customForm), createSubmission }));
    expect(createSubmission).toHaveBeenCalledWith(customForm, { share_days: "A week" }, expect.any(Array), 7);
  });

  it("rejects unsupported sharing periods before storing the response", async () => {
    const createSubmission = vi.fn();
    const response = await submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "comfort=Mixed&__share_days=365" }), { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }, "token"));
    expect(response.headers.get("location")).toBe("/feedback/f/token?error=invalid_share_duration");
    expect(createSubmission).not.toHaveBeenCalled();
  });

  it("submits when a proxy strips the Origin header", async () => {
    const createSubmission = vi.fn().mockResolvedValue({ id: "submission-id" });
    const request = new Request("http://internal.example.test/feedback/f/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "comfort=Mixed" });
    const response = await submitPublicFeedback(input(request, { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/feedback/confirmation?locale=en");
    expect(createSubmission).toHaveBeenCalledOnce();
  });

  it("uses the capability token instead of the Origin header", async () => {
    const createSubmission = vi.fn().mockResolvedValue({ id: "submission-id" });
    const request = new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { origin: "https://other.example.test", "content-type": "application/x-www-form-urlencoded" }, body: "comfort=Mixed" });
    const response = await submitPublicFeedback(input(request, { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }));
    expect(response.status).toBe(303);
    expect(createSubmission).toHaveBeenCalledOnce();
  });

  it("snapshots the form's canonical question text", async () => {
    const createSubmission = vi.fn().mockResolvedValue({ id: "submission-id" });
    await submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { origin: "https://tools.example.test", "content-type": "application/x-www-form-urlencoded" }, body: "comfort=Mixed" }), { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }));
    expect(createSubmission.mock.calls[0]?.[2][0].prompt).toBe("How did you feel during our hangout?");
    expect(createSubmission.mock.calls[0]?.[1]).toEqual({ comfort: "Mixed" });
  });

  it("returns to the form instead of showing JSON when storage fails", async () => {
    const response = await submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "comfort=Mixed" }), {
      getPublicForm: vi.fn().mockResolvedValue(form),
      createSubmission: vi.fn().mockRejectedValue(new Error("database unavailable")),
    }, "token"));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/feedback/f/token?error=submission_failed");
  });

  it("refuses more than 10 answers in 10 minutes from one network to one form", async () => {
    const createSubmission = vi.fn().mockResolvedValue({ id: "submission-id" });
    const submit = (address: string) => submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/limited", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "cf-connecting-ip": address }, body: "comfort=Mixed" }), { getPublicForm: vi.fn().mockResolvedValue(form), createSubmission }, "limited"));
    for (let i = 0; i < 10; i++) expect((await submit("203.0.113.7")).status).toBe(200);
    const refused = await submit("203.0.113.7");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate_limited" });
    expect((await submit("198.51.100.2")).status, "another network still answers").toBe(200);
    expect(createSubmission).toHaveBeenCalledTimes(11);
  });

  it("does not insert honeypot submissions", async () => {
    const createSubmission = vi.fn();
    const response = await submitPublicFeedback(input(new Request("https://tools.example.test/feedback/f/token", { method: "POST", headers: { origin: "https://tools.example.test", "content-type": "application/x-www-form-urlencoded" }, body: "website=spam.example&comfort=Mixed" }), { getPublicForm: vi.fn(), createSubmission }));
    expect(response.status).toBe(303);
    expect(createSubmission).not.toHaveBeenCalled();
  });
});

let forms = 0;
function input(request: Request, feedback: { getPublicForm: ReturnType<typeof vi.fn>; createSubmission: ReturnType<typeof vi.fn> }, token = `token-${++forms}`) {
  return { request, params: { token }, context: { runtime: { publicOrigin: "https://tools.example.test", feedback } } } as unknown as Parameters<typeof submitPublicFeedback>[0];
}
