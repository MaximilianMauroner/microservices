"use client";

import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../platform/ui/components/ui/card.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { Label } from "../../platform/ui/components/ui/label.js";
import { NativeSelect, NativeSelectOption } from "../../platform/ui/components/ui/native-select.js";
import { Textarea } from "../../platform/ui/components/ui/textarea.js";
import { cn } from "../../platform/ui/lib/utils.js";
import type { FeedbackLanguage, FeedbackQuestion } from "./domain.js";

type QuestionKind = FeedbackQuestion["kind"];

/** The domain rejects forms with more questions than this. */
export const FEEDBACK_QUESTION_LIMIT = 20;

export function FeedbackQuestionEditor({
  questions,
  language,
  onChange,
}: {
  questions: readonly FeedbackQuestion[];
  language: FeedbackLanguage;
  onChange: (questions: readonly FeedbackQuestion[]) => void;
}) {
  const canAdd = questions.length < FEEDBACK_QUESTION_LIMIT;
  const missingFollowUpQuestions = ["follow_up", "follow_up_contact", "follow_up_context"].filter((id) => !questions.some((question) => question.id === id)).length;
  const questionOption = language === "de" ? "Eine Rückfrage" : "A follow-up question";
  const meetingOption = language === "de" ? "Ein Treffen" : "A meeting";
  const existingFollowUp = questions.find((question) => question.id === "follow_up");
  const missingOptions = existingFollowUp?.kind === "choice" ? [questionOption, meetingOption].filter((option) => !existingFollowUp.options?.includes(option)) : [];
  const canAddFollowUp = questions.length + missingFollowUpQuestions <= FEEDBACK_QUESTION_LIMIT
    && (!existingFollowUp || (existingFollowUp.kind === "choice" && (existingFollowUp.options?.length ?? 0) + missingOptions.length <= 12))
    && (missingFollowUpQuestions > 0 || missingOptions.length > 0);
  const add = (kind: QuestionKind) => onChange(addFeedbackQuestion(questions, kind));
  const update = (id: string, change: (question: FeedbackQuestion) => FeedbackQuestion) => {
    onChange(questions.map((question) => question.id === id ? change(question) : question));
  };

  const icon = "max-sm:size-11";
  return (
    <section className="grid grid-cols-1 gap-3" aria-labelledby="feedback-questions-title">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 id="feedback-questions-title" className="font-semibold">Questions</h2>
        <p className="text-sm tabular-nums text-muted-foreground">{questions.length} of {FEEDBACK_QUESTION_LIMIT}{canAdd ? "" : ". Remove a question to add another."}</p>
      </div>

      {questions.length ? questions.map((question, index) => (
        <Card className="bg-card" key={question.id} size="sm">
          <CardHeader className="flex items-center justify-between gap-2">
            <CardTitle className="flex min-w-0 items-baseline gap-2">Question {index + 1}<span className="truncate text-xs font-normal text-muted-foreground" title="Column name in the CSV export and the JSON">{question.id}</span></CardTitle>
            <div className="flex shrink-0 items-center gap-1">
              <Button variant="ghost" size="icon" className={icon} type="button" title="Move up" aria-label={`Move question ${index + 1} up`} disabled={index === 0} onClick={() => onChange(moveFeedbackQuestion(questions, index, -1))}><ArrowUpIcon /></Button>
              <Button variant="ghost" size="icon" className={icon} type="button" title="Move down" aria-label={`Move question ${index + 1} down`} disabled={index === questions.length - 1} onClick={() => onChange(moveFeedbackQuestion(questions, index, 1))}><ArrowDownIcon /></Button>
              <Button variant="ghost" size="icon" className={cn(icon, "text-muted-foreground hover:bg-destructive/10 hover:text-destructive")} type="button" title="Remove question" aria-label={`Remove question ${index + 1}`} onClick={() => onChange(questions.filter(({ id }) => id !== question.id))}><Trash2Icon /></Button>
            </div>
          </CardHeader>

          <CardContent>
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
              <div className="grid content-start gap-1.5 sm:col-start-2 sm:row-start-1">
                <Label htmlFor={`${question.id}-kind`}>Answer type</Label>
                <NativeSelect className="w-full" id={`${question.id}-kind`} value={question.kind} onChange={(event) => update(question.id, (current) => changeFeedbackQuestionKind(current, event.target.value as QuestionKind))}>
                  <NativeSelectOption value="choice">Choice</NativeSelectOption>
                  <NativeSelectOption value="short_text">Short answer</NativeSelectOption>
                  <NativeSelectOption value="long_text">Long answer</NativeSelectOption>
                </NativeSelect>
              </div>
              <div className="grid gap-1.5 sm:col-start-1 sm:row-start-1">
                <Label htmlFor={`${question.id}-prompt`}>Question</Label>
                <Textarea id={`${question.id}-prompt`} className="min-h-20 resize-y" maxLength={300} placeholder="Write the question" value={question.prompt} onChange={(event) => update(question.id, (current) => ({ ...current, prompt: event.target.value }))} />
              </div>
            </div>

            {question.kind === "choice" ? (
              <fieldset className="mt-4 grid gap-2">
                <legend className="mb-2 flex w-full items-baseline justify-between gap-3 text-sm font-medium">Options<span className="text-xs font-normal tabular-nums text-muted-foreground">{question.options?.length ?? 0} of 12</span></legend>
                {(question.options ?? []).map((option, optionIndex) => (
                  <div className="flex items-center gap-1" key={`${question.id}:${optionIndex}`}>
                    <span className="size-4 shrink-0 rounded-full border-2" aria-hidden="true" />
                    <Input className="ml-2 max-sm:h-11" maxLength={120} aria-label={`Option ${optionIndex + 1} for question ${index + 1}`} placeholder={`Option ${optionIndex + 1}`} value={option} onChange={(event) => update(question.id, (current) => ({ ...current, options: current.options?.map((item, currentIndex) => currentIndex === optionIndex ? event.target.value : item) }))} />
                    <Button variant="ghost" size="icon" className={cn(icon, "shrink-0 text-muted-foreground hover:text-destructive")} type="button" title={(question.options?.length ?? 0) <= 2 ? "A choice needs at least two options" : "Remove option"} disabled={(question.options?.length ?? 0) <= 2} aria-label={`Remove option ${optionIndex + 1}`} onClick={() => update(question.id, (current) => ({ ...current, options: current.options?.filter((_, currentIndex) => currentIndex !== optionIndex) }))}><XIcon /></Button>
                  </div>
                ))}
                <Button className="justify-self-start max-sm:h-11" variant="ghost" type="button" disabled={(question.options?.length ?? 0) >= 12} onClick={() => update(question.id, (current) => ({ ...current, options: [...(current.options ?? []), ""] }))}><PlusIcon data-icon="inline-start" />Add option</Button>
              </fieldset>
            ) : null}
          </CardContent>
        </Card>
      )) : (
        <div className="grid place-items-center rounded-xl border border-dashed p-8 text-center">
          <h3 className="font-semibold">No questions yet</h3>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">Add a question below, or let an AI assistant write the form and paste its JSON.</p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 rounded-xl border border-dashed p-3 sm:p-4">
        <p className="text-sm font-medium">{canAdd ? "Add a question" : `This form has the maximum of ${FEEDBACK_QUESTION_LIMIT} questions`}</p>
        <QuestionKindButtons disabled={!canAdd} onAdd={add} />
        <Button className="justify-self-start max-sm:h-11" variant="ghost" type="button" disabled={!canAddFollowUp} onClick={() => onChange(addFeedbackFollowUpQuestions(questions, language))}><PlusIcon data-icon="inline-start" />Offer a follow-up or meeting</Button>
      </div>
    </section>
  );
}

export function addFeedbackFollowUpQuestions(questions: readonly FeedbackQuestion[], language: FeedbackLanguage): readonly FeedbackQuestion[] {
  const de = language === "de";
  const questionOption = de ? "Eine Rückfrage" : "A follow-up question";
  const meetingOption = de ? "Ein Treffen" : "A meeting";
  const ids = new Set(questions.map((question) => question.id));
  const existingFollowUp = questions.find((question) => question.id === "follow_up");
  const missingOptions = existingFollowUp?.kind === "choice" ? [questionOption, meetingOption].filter((option) => !existingFollowUp.options?.includes(option)) : [];
  if (existingFollowUp && (existingFollowUp.kind !== "choice" || (existingFollowUp.options?.length ?? 0) + missingOptions.length > 12)) return questions;
  const additions: FeedbackQuestion[] = [
    ...(!ids.has("follow_up") ? [{ id: "follow_up", kind: "choice" as const, prompt: de ? "Möchtest du eine Rückfrage oder ein Treffen?" : "Would you like a follow-up question or a meeting?", options: de ? ["Nein, danke", questionOption, meetingOption] : ["No, thanks", questionOption, meetingOption] }] : []),
    ...(!ids.has("follow_up_contact") ? [{ id: "follow_up_contact", kind: "short_text" as const, prompt: de ? "Wie kann ich dich dafür erreichen?" : "How can I reach you for that?" }] : []),
    ...(!ids.has("follow_up_context") ? [{ id: "follow_up_context", kind: "long_text" as const, prompt: de ? "Welche Frage oder weitere Information möchtest du vor einem Treffen mitteilen?" : "What question or other information would you like to share before a meeting?" }] : []),
  ];
  if (questions.length + additions.length > FEEDBACK_QUESTION_LIMIT) return questions;
  const expanded = questions.map((question) => question.id === "follow_up" && question.kind === "choice" && missingOptions.length
    ? { ...question, options: [...(question.options ?? []), ...missingOptions] }
    : question);
  if (!additions.length && expanded.every((question, index) => question === questions[index])) return questions;
  return [...expanded, ...additions];
}

function QuestionKindButtons({ disabled, onAdd }: { disabled: boolean; onAdd: (kind: QuestionKind) => void }) {
  return (
    <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-3" role="group" aria-label="Add question">
      <Button variant="outline" className="max-sm:h-11" type="button" disabled={disabled} onClick={() => onAdd("choice")}><PlusIcon data-icon="inline-start" />Choice</Button>
      <Button variant="outline" className="max-sm:h-11" type="button" disabled={disabled} onClick={() => onAdd("short_text")}><PlusIcon data-icon="inline-start" />Short answer</Button>
      <Button variant="outline" className="max-sm:h-11" type="button" disabled={disabled} onClick={() => onAdd("long_text")}><PlusIcon data-icon="inline-start" />Long answer</Button>
    </div>
  );
}

export function addFeedbackQuestion(questions: readonly FeedbackQuestion[], kind: QuestionKind): readonly FeedbackQuestion[] {
  if (questions.length >= FEEDBACK_QUESTION_LIMIT) return questions;
  const id = nextQuestionId(questions);
  const question: FeedbackQuestion = kind === "choice"
    ? { id, kind, prompt: "", options: ["", ""] }
    : { id, kind, prompt: "" };
  return [...questions, question];
}

export function feedbackIdentityQuestion(language: FeedbackLanguage): FeedbackQuestion {
  return { id: "identity", kind: "short_text", prompt: language === "de" ? "Dein Name oder deine Kontaktdaten" : "Your name or contact details" };
}

/** The identity question can be added only while the form has a free question slot. */
export function canAddFeedbackIdentityQuestion(questions: readonly FeedbackQuestion[]) {
  return questions.some((question) => question.id === "identity") || questions.length < FEEDBACK_QUESTION_LIMIT;
}

export function setFeedbackIdentityQuestion(questions: readonly FeedbackQuestion[], enabled: boolean, language: FeedbackLanguage): readonly FeedbackQuestion[] {
  if (!enabled) return questions.filter((question) => question.id !== "identity");
  const identity = feedbackIdentityQuestion(language);
  if (questions.some((question) => question.id === "identity")) return questions.map((question) => question.id === "identity" ? identity : question);
  return questions.length < FEEDBACK_QUESTION_LIMIT ? [...questions, identity] : questions;
}

export function changeFeedbackQuestionKind(question: FeedbackQuestion, kind: QuestionKind): FeedbackQuestion {
  return kind === "choice" ? { ...question, kind, options: question.options ?? ["", ""] } : { ...question, kind };
}

// Keep hidden options in the editor only, including when comparing the draft with the saved form.
export function feedbackQuestionsForSave(questions: readonly FeedbackQuestion[]): readonly FeedbackQuestion[] {
  return questions.map((question) => question.kind === "choice" || !question.options
    ? question
    : { id: question.id, kind: question.kind, prompt: question.prompt });
}

export function moveFeedbackQuestion(questions: readonly FeedbackQuestion[], index: number, offset: -1 | 1): readonly FeedbackQuestion[] {
  const target = index + offset;
  if (index < 0 || index >= questions.length || target < 0 || target >= questions.length) return questions;
  const reordered = [...questions];
  const [question] = reordered.splice(index, 1);
  reordered.splice(target, 0, question!);
  return reordered;
}

function nextQuestionId(questions: readonly FeedbackQuestion[]) {
  const ids = new Set(questions.map(({ id }) => id));
  let index = 1;
  while (ids.has(`question_${index}`)) index += 1;
  return `question_${index}`;
}
