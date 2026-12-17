"use client";

import { Link } from "@tanstack/react-router";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../platform/ui/components/ui/alert-dialog.js";
import { safeErrorMessage } from "../../platform/ui/lib/error-message.js";
import { LocalTimestamp } from "../../platform/ui/components/local-time.js";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { cn } from "../../platform/ui/lib/utils.js";
import type { FeedbackForm, FeedbackFormStatus, FeedbackLanguage, FeedbackQuestion, FeedbackSubmission } from "./domain.js";

export function ConfirmAction({ open, onOpenChange, title, description, action, onConfirm }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description: string; action: string; onConfirm: () => void }) {
  return <AlertDialog open={open} onOpenChange={onOpenChange}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { onOpenChange(false); onConfirm(); }}>{action}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>;
}

const statusLabel: Record<FeedbackFormStatus, string> = { draft: "Draft", active: "Open", closed: "Closed" };

export function StatusBadge({ status }: { status: FeedbackFormStatus }) {
  return <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium", status === "active" ? "border-positive/40 bg-positive/10 text-positive" : "text-muted-foreground")}>
    {status === "active" ? <span className="size-1.5 rounded-full bg-positive" aria-hidden="true" /> : null}{statusLabel[status]}
  </span>;
}

export function responderName(submission: FeedbackSubmission) { return submission.answers.identity || "Anonymous"; }

export function responseSnippet(submission: FeedbackSubmission) {
  for (const question of submission.questionSnapshot) {
    if (question.id === "identity") continue;
    const answer = displayAnswer(question, submission.answers[question.id]);
    if (answer) return answer.replace(/\s+/g, " ");
  }
  return "No answers";
}

export function ResponseRow({ submission }: { submission: FeedbackSubmission }) {
  const unread = submission.reviewState === "unread";
  return <Link to="/feedback/responses/$submissionId" params={{ submissionId: submission.id }} className="flex min-h-16 items-start gap-3 rounded-xl border bg-card px-4 py-3 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
    <span className={cn("mt-2 size-2 shrink-0 rounded-full", unread ? "bg-primary" : "bg-transparent")} aria-hidden="true" />
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline justify-between gap-3"><span className={cn("truncate", unread ? "font-semibold" : "font-medium")}>{responderName(submission)}</span><span className="shrink-0 text-xs text-muted-foreground"><LocalTimestamp value={submission.submittedAt} fallback={formatDateTime(submission.submittedAt)} /></span></span>
      <span className="mt-0.5 block truncate text-sm text-muted-foreground">{responseSnippet(submission)}</span>
    </span>
    {unread ? <span className="sr-only">Unread</span> : null}
  </Link>;
}

export function message(error: unknown) { return safeErrorMessage(error, "The change could not be saved. Check your connection and try again."); }
export function sameQuestion(a: FeedbackQuestion, b: FeedbackQuestion | undefined) {
  return a.id === b?.id && a.kind === b.kind && a.prompt === b.prompt && JSON.stringify(a.options) === JSON.stringify(b.options) && JSON.stringify(a.optionLabels) === JSON.stringify(b.optionLabels);
}
export function sameContent(a: Pick<FeedbackForm, "language" | "title" | "introduction" | "questions">, b: Pick<FeedbackForm, "language" | "title" | "introduction" | "questions">) { return a.language === b.language && a.title === b.title && a.introduction === b.introduction && a.questions.length === b.questions.length && a.questions.every((question, index) => sameQuestion(question, b.questions[index])); }
export function identityQuestion(language: FeedbackLanguage): FeedbackQuestion { return { id: "identity", kind: "short_text", prompt: language === "de" ? "Dein Name oder deine Kontaktdaten" : "Your name or contact details" }; }
export function displayAnswer(question: FeedbackQuestion, answer: string | undefined) { if (!answer || question.kind !== "choice") return answer; const index = question.options?.indexOf(answer) ?? -1; return index >= 0 ? question.optionLabels?.[index] ?? answer : answer; }
export function editableTarget(target: EventTarget | null) { return (target instanceof HTMLInputElement && target.type !== "checkbox" && target.type !== "radio") || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable); }
export function untitled(form: Pick<FeedbackForm, "title" | "language">) { return form.title || `Untitled ${form.language === "de" ? "German" : "English"} form`; }
