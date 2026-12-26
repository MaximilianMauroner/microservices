import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { requireProductAccess } from "../../platform/auth/middleware.js";
import { FeedbackConflict, type SubmissionCursor, type PersonalFeedbackForm, assertFeedbackFollowUpState, assertFeedbackFormStatus, assertFeedbackLanguage, assertFeedbackReviewState, assertFeedbackText, validateFeedbackQuestions, type FeedbackFollowUpState, type FeedbackFormStatus, type FeedbackLanguage, type FeedbackQuestion, type FeedbackReviewState } from "./domain.js";

const feedbackSession = requireProductAccess("feedback");

function feedback() {
  const runtime = getGlobalStartContext()?.runtime;
  if (!runtime) throw new Error("Feedback runtime is unavailable.");
  return runtime.feedback;
}

export const getFeedbackForms = createServerFn({ method: "GET" })
  .middleware([feedbackSession])
  .handler(({ context }) => mine(context).listForms());

export const getFeedbackInbox = createServerFn({ method: "GET" })
  .middleware([feedbackSession])
  .handler(async ({ context }) => {
    const [forms, page] = await Promise.all([mine(context).listForms(), mine(context).submissionPage()]);
    return { forms, ...page };
  });

export const getFeedbackFormPage = createServerFn({ method: "GET" })
  .middleware([feedbackSession])
  .validator((input: { formId: string }) => input)
  .handler(async ({ data, context }) => {
    const form = await mine(context).getForm(data.formId);
    if (!form) throw new Error("Feedback form not found.");
    const [page, shareCandidates] = await Promise.all([mine(context).submissionPage(data.formId), form.access === "owner" ? mine(context).shareCandidates() : []]);
    return { form, ...page, shareCandidates, publicOrigin: getGlobalStartContext()!.runtime.publicOrigin };
  });

export const getOlderFeedbackResponses = createServerFn({ method: "GET" })
  .middleware([feedbackSession])
  .validator((input: { formId?: string; cursor: SubmissionCursor }) => input)
  .handler(({ data, context }) => mine(context).submissionPage(data.formId, data.cursor));

export const getFeedbackSubmission = createServerFn({ method: "GET" })
  .middleware([feedbackSession])
  .validator((input: { submissionId: string }) => input)
  .handler(async ({ data, context }) => {
    const submission = await mine(context).getSubmission(data.submissionId);
    if (!submission) throw new Error("Feedback response not found.");
    return submission;
  });

export const getPublicFeedbackForm = createServerFn({ method: "GET" })
  .validator((input: { token: string }) => input)
  .handler(async ({ data }) => {
    const form = await feedback().getPublicForm(data.token);
    return form ? { form, publicOrigin: getGlobalStartContext()!.runtime.publicOrigin } : undefined;
  });

export const getSharedFeedbackResponse = createServerFn({ method: "GET" })
  .validator((input: { token: string }) => input)
  .handler(({ data }) => feedback().getSharedResponse(data.token));

export const createFeedbackForm = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { language: FeedbackLanguage }) => input)
  .handler(({ data, context }) => mine(context).createForm({ language: assertFeedbackLanguage(data.language) }));

export const duplicateFeedbackForm = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string }) => input)
  .handler(async ({ data, context }) => {
    const copy = await mine(context).duplicateForm(data.formId);
    if (!copy) throw new Error("Feedback form not found.");
    return copy;
  });

async function edit(expectedUpdatedAt: string, write: () => Promise<PersonalFeedbackForm | undefined>) {
  if (typeof expectedUpdatedAt !== "string" || !Number.isFinite(Date.parse(expectedUpdatedAt))) throw new Error("Missing form revision.");
  try {
    const saved = await write();
    if (!saved) throw new Error("Feedback form not found.");
    return saved;
  } catch (error) {
    if (error instanceof FeedbackConflict) return { conflict: error.current };
    throw error;
  }
}

export const updateFeedbackForm = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string; language: FeedbackLanguage; title: string; introduction: string; questions: readonly FeedbackQuestion[]; expectedUpdatedAt: string }) => input)
  .handler(({ data, context }) => {
    const questions = validateFeedbackQuestions(data.questions);
    return edit(data.expectedUpdatedAt, () => mine(context).updateForm(data.formId, { language: assertFeedbackLanguage(data.language), title: assertFeedbackText(data.title, "title"), introduction: assertFeedbackText(data.introduction, "introduction"), questions, expectedUpdatedAt: data.expectedUpdatedAt }));
  });

export const shareFeedbackForm = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string; email: string }) => input)
  .handler(async ({ data, context }) => {
    const form = await mine(context).shareForm(data.formId, data.email);
    if (!form) throw new Error("Only the person who created this form can share it.");
    return form;
  });

export const leaveFeedbackForm = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string }) => input)
  .handler(({ data, context }) => mine(context).unshareForm(data.formId, context.principal.email));

export const unshareFeedbackForm = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string; email: string }) => input)
  .handler(({ data, context }) => mine(context).unshareForm(data.formId, data.email));

export const setFeedbackFormStatus = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string; status: FeedbackFormStatus; expectedUpdatedAt: string }) => input)
  .handler(async ({ data, context }) => {
    const status = assertFeedbackFormStatus(data.status);
    if (status === "active") {
      const form = await mine(context).getForm(data.formId);
      if (!form) throw new Error("Feedback form not found.");
      assertFeedbackText(form.title, "title");
      assertFeedbackText(form.introduction, "introduction");
      validateFeedbackQuestions(form.questions);
    }
    return edit(data.expectedUpdatedAt, () => mine(context).setFormStatus(data.formId, status, data.expectedUpdatedAt));
  });

export const rotateFeedbackToken = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string; expectedUpdatedAt: string }) => input)
  .handler(({ data, context }) => edit(data.expectedUpdatedAt, () => mine(context).rotateToken(data.formId, data.expectedUpdatedAt)));

export const deleteFeedbackForm = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { formId: string }) => input)
  .handler(({ data, context }) => mine(context).deleteForm(data.formId));

export const updateFeedbackSubmission = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { submissionId: string; reviewState?: FeedbackReviewState; followUpState?: FeedbackFollowUpState }) => input)
  .handler(({ data, context }) => mine(context).updateSubmission(data.submissionId, {
    ...(data.reviewState === undefined ? {} : { reviewState: assertFeedbackReviewState(data.reviewState) }),
    ...(data.followUpState === undefined ? {} : { followUpState: assertFeedbackFollowUpState(data.followUpState) })
  }));

export const deleteFeedbackSubmission = createServerFn({ method: "POST" })
  .middleware([feedbackSession])
  .validator((input: { submissionId: string }) => input)
  .handler(({ data, context }) => mine(context).deleteSubmission(data.submissionId));

function mine(context: { principal: { subject: string; email: string } }) {
  return feedback().person(context.principal);
}
