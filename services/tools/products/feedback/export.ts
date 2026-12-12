import { feedbackChoiceDetailsKey, type FeedbackForm, type FeedbackSubmission } from "./domain.js";

export function feedbackCsv(form: FeedbackForm, submissions: readonly FeedbackSubmission[]) {
  const columns = new Map<string, string>();
  function include(questions: FeedbackForm["questions"]) {
    for (const question of questions) {
      if (!columns.has(question.id)) columns.set(question.id, question.prompt);
      const details = feedbackChoiceDetailsKey(question.id);
      if (question.kind === "choice" && !columns.has(details)) columns.set(details, `${question.prompt} - additional context`);
    }
  }
  include(form.questions);
  for (const submission of submissions) include(submission.questionSnapshot);
  const answerColumns = [...columns.keys()];
  const headers = ["submitted_at", "review_state", "follow_up_state", ...columns.values()];
  const rows = submissions.map((submission) => [submission.submittedAt, submission.reviewState, submission.followUpState, ...answerColumns.map((key) => submission.answers[key] ?? "")]);
  return `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

function csvCell(value: string) {
  const protectedValue = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${protectedValue.replaceAll('"', '""')}"`;
}
