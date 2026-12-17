export type FeedbackQuestion = Readonly<{
  id: string;
  kind: "choice" | "short_text" | "long_text";
  prompt: string;
  options?: readonly string[];
  optionLabels?: readonly string[];
}>;

export type FeedbackLanguage = "en" | "de";

export type FeedbackFormStatus = "draft" | "active" | "closed";
export type FeedbackReviewState = "unread" | "reviewed" | "archived";
export type FeedbackFollowUpState = "none" | "wanted" | "done";

export type FeedbackForm = Readonly<{
  id: string;
  publicToken: string;
  language: FeedbackLanguage;
  title: string;
  introduction: string;
  questions: readonly FeedbackQuestion[];
  status: FeedbackFormStatus;
  createdAt: string;
  updatedAt: string;
  responseCount: number;
  unreadCount: number;
}>;

/** The signed-in person a form list is read for. Shared forms are matched by email. */
export type FeedbackPerson = Readonly<{ subject: string; email: string }>;

/** A form as one person sees it: whether they created it, and who else can edit it and read its responses. */
export type PersonalFeedbackForm = FeedbackForm & Readonly<{ access: "owner" | "shared"; sharedWith: readonly string[] }>;

export type FeedbackSubmission = Readonly<{
  id: string;
  formId: string;
  formTitle: string;
  questionSnapshot: readonly FeedbackQuestion[];
  answers: Readonly<Record<string, string>>;
  submittedAt: string;
  reviewState: FeedbackReviewState;
  followUpState: FeedbackFollowUpState;
}>;

export type SubmissionCursor = Readonly<{ submittedAt: string; id: string }>;
export type SubmissionPage = Readonly<{ submissions: readonly FeedbackSubmission[]; nextCursor?: SubmissionCursor }>;

export type SharedFeedbackResponse = Readonly<{
  formTitle: string;
  language: FeedbackLanguage;
  questionSnapshot: readonly FeedbackQuestion[];
  answers: Readonly<Record<string, string>>;
  submittedAt: string;
  expiresAt: string;
}>;

export type FeedbackShareDays = 1 | 7 | 30;
export function parseFeedbackShareDays(value: string | null): FeedbackShareDays | undefined {
  if (value === null || value === "") return undefined;
  if (value === "1" || value === "7" || value === "30") return Number(value) as FeedbackShareDays;
  throw new FeedbackValidationError("invalid_share_duration", "Choose a valid sharing period.");
}

export function feedbackChoiceDetailsKey(questionId: string) { return `details:${questionId}`; }
export function wantsFeedbackFollowUp(questions: readonly FeedbackQuestion[], answers: Readonly<Record<string, string>>) {
  const answer = answers.follow_up;
  const options = questions.find((question) => question.id === "follow_up")?.options;
  return Boolean(answer && options && options.indexOf(answer) > 0);
}

export function assertFeedbackLanguage(value: string): FeedbackLanguage {
  if (value !== "en" && value !== "de") throw new FeedbackValidationError("invalid_language", "Choose German or English.");
  return value;
}

export function validateFeedbackAnswers(questions: readonly FeedbackQuestion[], input: Record<string, FormDataEntryValue>): Record<string, string> {
  const { answers, errors } = checkFeedbackAnswers(questions, input);
  if (errors.length) throw errors[0];
  return answers;
}

export function checkFeedbackAnswers(questions: readonly FeedbackQuestion[], input: Record<string, FormDataEntryValue>) {
  const errors: FeedbackValidationError[] = [];
  const allowed = new Map(questions.map((question) => [question.id, question]));
  const choiceDetails = new Map(questions.filter((question) => question.kind === "choice").map((question) => [feedbackChoiceDetailsKey(question.id), question]));
  const answers: Record<string, string> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (key === "website") continue;
    const question = allowed.get(key);
    const detailQuestion = choiceDetails.get(key);
    if ((!question && !detailQuestion) || typeof raw !== "string") {
      errors.push(new FeedbackValidationError("invalid_answer", "The response contains an unknown answer.", key));
      continue;
    }
    const value = raw.trim();
    if (!value) continue;
    const maximum = detailQuestion || question?.kind === "long_text" ? 4_000 : 300;
    if (value.length > maximum) {
      errors.push(new FeedbackValidationError("answer_too_long", `An answer exceeds ${maximum} characters.`, key));
      continue;
    }
    if (question?.kind === "choice" && !question.options?.includes(value)) {
      errors.push(new FeedbackValidationError("invalid_choice", "A selected answer is not available.", key));
      continue;
    }
    answers[key] = value;
  }
  if (!errors.length && !Object.keys(answers).length) errors.push(new FeedbackValidationError("empty_submission", "Write or select at least one answer before submitting."));
  if (wantsFeedbackFollowUp(questions, answers) && questions.some((question) => question.id === "follow_up_contact") && !answers.follow_up_contact && !answers.identity) {
    errors.push(new FeedbackValidationError("follow_up_contact_required", "Add a way to contact you for a follow-up or meeting.", "follow_up_contact"));
  }
  return { answers, errors };
}

export function assertFeedbackText(value: string, field: "title" | "introduction") {
  const cleaned = value.trim();
  const maximum = field === "title" ? 120 : 2_000;
  if (!cleaned || cleaned.length > maximum) throw new FeedbackValidationError(`invalid_${field}`, `${field === "title" ? "Title" : "Introduction"} must be between 1 and ${maximum} characters.`);
  return cleaned;
}

export function validateFeedbackQuestions(value: unknown): readonly FeedbackQuestion[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) throw new FeedbackValidationError("invalid_questions", "A form must have between 1 and 20 questions.");
  const seen = new Set<string>();
  return value.map((raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new FeedbackValidationError("invalid_questions", "Each question must be an object.");
    const question = raw as Record<string, unknown>;
    if (typeof question.id !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(question.id) || question.id === "website" || seen.has(question.id)) throw new FeedbackValidationError("invalid_questions", "Question IDs must be unique lowercase keys and cannot use website.");
    if (question.kind !== "choice" && question.kind !== "short_text" && question.kind !== "long_text") throw new FeedbackValidationError("invalid_questions", "Question kind must be choice, short_text, or long_text.");
    if (typeof question.prompt !== "string") throw new FeedbackValidationError("invalid_question_prompt", "Every question needs a prompt.");
    seen.add(question.id);
    const prompt = question.prompt.trim();
    if (!prompt || prompt.length > 300) throw new FeedbackValidationError("invalid_question_prompt", "Question prompts must be between 1 and 300 characters.");
    if (question.kind === "choice") {
      if (!Array.isArray(question.options) || question.options.length < 2 || question.options.length > 12 || question.options.some((option) => typeof option !== "string" || !option.trim() || option.length > 120)) throw new FeedbackValidationError("invalid_questions", "Choice questions need between 2 and 12 nonempty options.");
      const options = question.options.map((option) => (option as string).trim());
      if (options.some(looksLikeMachineKey)) throw new FeedbackValidationError("invalid_questions", "Choice options must be readable labels, not snake_case keys.");
      if (new Set(options).size !== options.length) throw new FeedbackValidationError("invalid_questions", "Choice options must be unique.");
      return { id: question.id, kind: question.kind, prompt, options };
    }
    return { id: question.id, kind: question.kind, prompt };
  });
}

function looksLikeMachineKey(value: string) { return /^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(value); }

export class FeedbackValidationError extends Error {
  constructor(readonly code: string, message: string, readonly field?: string) {
    super(message);
    this.name = "FeedbackValidationError";
  }
}

export function assertFeedbackFormStatus(value: string): FeedbackFormStatus {
  if (value !== "draft" && value !== "active" && value !== "closed") throw new FeedbackValidationError("invalid_status", "The form status is invalid.");
  return value;
}

export function assertFeedbackReviewState(value: string): FeedbackReviewState {
  if (value !== "unread" && value !== "reviewed" && value !== "archived") throw new FeedbackValidationError("invalid_review_state", "The response state is invalid.");
  return value;
}

export function assertFeedbackFollowUpState(value: string): FeedbackFollowUpState {
  if (value !== "none" && value !== "wanted" && value !== "done") throw new FeedbackValidationError("invalid_follow_up_state", "The follow-up state is invalid.");
  return value;
}

export class FeedbackConflict extends FeedbackValidationError {
  constructor(readonly current: PersonalFeedbackForm) { super("form_changed", "Someone else changed this form."); }
}
