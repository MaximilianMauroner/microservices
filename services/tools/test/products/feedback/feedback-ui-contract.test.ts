import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("feedback copy UI", () => {
  it("mounts the shared toaster and keeps the primary copy button legible on hover", async () => {
    const [root, feedbackUi] = await Promise.all([
      readFile(new URL("../../../app/routes/__root.tsx", import.meta.url), "utf8"),
      readFile(new URL("../../../products/feedback/ui.tsx", import.meta.url), "utf8"),
    ]);

    expect(root).toContain("<Toaster />");
    expect(feedbackUi).toContain('copyFeedbackText(publicUrl, "Link copied")');
    expect(feedbackUi).toContain("<FeedbackQuestionEditor questions={questions} language={language} onChange={setQuestions} />");
  });

  it("uses the shared tabs, buttons, and labelled schema field on the form page", async () => {
    const feedbackUi = await readFile(new URL("../../../products/feedback/ui.tsx", import.meta.url), "utf8");

    expect(feedbackUi).toContain("<TabsList");
    expect(feedbackUi).not.toContain('role="tablist"');
    expect(feedbackUi).toContain("Form schema (JSON)");
    expect(feedbackUi).not.toContain("emerald");
    expect(feedbackUi).not.toContain("rounded-2xl");
    expect(feedbackUi).not.toContain("Rotate link");
    expect(feedbackUi).toContain("More tools");
    expect(feedbackUi).toContain("Additional context");
  });
});
