import { describe, expect, it } from "vitest";
import { feedbackCsv } from "../../../products/feedback/export.js";
import { DEFAULT_FEEDBACK_INTRODUCTION, FEEDBACK_TEMPLATE } from "./form-fixture.js";
import { feedbackChoiceDetailsKey, type FeedbackForm, type FeedbackSubmission } from "../../../products/feedback/domain.js";

const form: FeedbackForm = { id: "form", publicToken: "token", language: "en", title: "Feedback", introduction: DEFAULT_FEEDBACK_INTRODUCTION, questions: FEEDBACK_TEMPLATE, status: "active", createdAt: "2026-08-24T12:00:00.000Z", updatedAt: "2026-08-24T12:00:00.000Z", responseCount: 1, unreadCount: 1 };
const submission: FeedbackSubmission = { id: "response", formId: "form", formTitle: "Feedback", questionSnapshot: FEEDBACK_TEMPLATE, answers: { comfort: "Mixed", [feedbackChoiceDetailsKey("comfort")]: "It depended on the setting.", disliked: "=IMPORTXML(\"bad\")", enjoyed: "Walk, talk\nand tea" }, submittedAt: "2026-08-24T12:10:00.000Z", reviewState: "unread", followUpState: "none" };

describe("feedback CSV export", () => {
  it("quotes every cell and neutralizes spreadsheet formulas", () => {
    const csv = feedbackCsv(form, [submission]);
    expect(csv).toContain('"\'=IMPORTXML(""bad"")"');
    expect(csv).toContain('"Walk, talk\nand tea"');
    expect(csv).toContain('"How did you feel during our hangout? - additional context"');
    expect(csv).toContain('"It depended on the setting."');
    expect(csv.startsWith("\uFEFF")).toBe(true);
  });
});
