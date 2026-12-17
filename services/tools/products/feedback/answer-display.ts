import { feedbackChoiceDetailsKey, type FeedbackQuestion } from "./domain.js";

/**
 * The text to show for a stored answer. Choice answers store the option value;
 * older question snapshots carry separate `optionLabels`, so map the value to
 * its label when one exists and fall back to the stored value otherwise.
 */
export function displayFeedbackAnswer(question: FeedbackQuestion, answer: string | undefined) {
  if (!answer || question.kind !== "choice") return answer;
  const index = question.options?.indexOf(answer) ?? -1;
  return index >= 0 ? question.optionLabels?.[index] ?? answer : answer;
}

export function feedbackChoiceOptionLabel(question: FeedbackQuestion, option: string) {
  return displayFeedbackAnswer(question, option) ?? option;
}

/** The free-text explanation a respondent added to a choice answer, if any. */
export function feedbackChoiceDetails(question: FeedbackQuestion, answers: Readonly<Record<string, string>>) {
  return question.kind === "choice" ? answers[feedbackChoiceDetailsKey(question.id)] || undefined : undefined;
}
