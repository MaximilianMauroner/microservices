"use client";

import { checkFeedbackAnswers, feedbackChoiceDetailsKey, type FeedbackForm, type SharedFeedbackResponse } from "./domain.js";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { NativeSelect } from "../../platform/ui/components/ui/native-select.js";
import { Textarea } from "../../platform/ui/components/ui/textarea.js";
import { useCopyToClipboard } from "../../platform/ui/lib/use-copy-to-clipboard.js";
import { displayFeedbackAnswer, feedbackChoiceDetails, feedbackChoiceOptionLabel } from "./answer-display.js";
import { LocalDateTime } from "./local-date-time.js";

type SubmissionError = { code: string; field?: string };

function errorMessage(code: string, de: boolean) {
  switch (code) {
    case "follow_up_contact_required": return de ? "Bitte gib eine Kontaktmöglichkeit für die Rückfrage oder das Treffen an." : "Add a way to contact you for the follow-up or meeting.";
    case "invalid_share_duration": return de ? "Bitte wähle eine gültige Laufzeit für den Link." : "Choose a valid sharing period.";
    case "empty_submission": return de ? "Bitte beantworte mindestens eine Frage." : "Please write or select at least one answer.";
    case "invalid_choice": return de ? "Bitte wähle eine der verfügbaren Antworten." : "Choose one of the available options.";
    case "invalid_answer": return de ? "Bitte prüfe diese Antwort." : "Check this answer.";
    case "answer_too_long": return de ? "Bitte kürze diese Antwort." : "Shorten this answer.";
    case "request_too_large": return de ? "Bitte kürze deine Antworten und versuche es erneut." : "Shorten your answers and try again.";
    case "rate_limited": return de ? "Von diesem Netzwerk kamen gerade viele Antworten. Bitte versuche es in einigen Minuten erneut." : "Many answers came from this network just now. Try again in a few minutes.";
    default: return de ? "Deine Rückmeldung konnte nicht gesendet werden. Prüfe deine Verbindung und versuche es erneut." : "Your feedback could not be sent. Check your connection and try again.";
  }
}

function invalidProps(name: string, message?: string) {
  return message ? { "aria-invalid": true, "aria-describedby": `error-${name}` } as const : {};
}

function FieldError({ name, message }: { name: string; message?: string }) {
  return message ? <p id={`error-${name}`} className="mt-2 text-sm text-destructive" role="alert">{message}</p> : null;
}

export function PublicFeedbackPage({ form, submitted, error, shareUrl, shareExpiresAt, preview = false }: { form: FeedbackForm; submitted: boolean; error?: string; shareUrl?: string; shareExpiresAt?: string; preview?: boolean }) {
  const [errors, setErrors] = useState<SubmissionError[]>(error ? [{ code: error }] : []);
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useRef(Boolean(error));
  const de = form.language === "de";
  const offersFollowUp = form.questions.some((question) => question.id === "follow_up_contact");
  const messages = new Map<string, string>();
  let generalError: string | undefined;
  for (const { code, field } of errors) {
    const name = field ?? (code === "follow_up_contact_required" ? "follow_up_contact"
      : code === "invalid_share_duration" ? "__share_days"
      : code === "empty_submission" ? form.questions[0]?.id : undefined);
    if (name && (name === "__share_days" || form.questions.some((question) => question.id === name || (question.kind === "choice" && feedbackChoiceDetailsKey(question.id) === name)))) {
      if (!messages.has(name)) messages.set(name, errorMessage(code, de));
    } else generalError = errorMessage(code, de);
  }
  useEffect(() => {
    if (focusError.current) formRef.current?.querySelector<HTMLElement>('input[aria-invalid="true"], textarea[aria-invalid="true"], select[aria-invalid="true"]')?.focus();
    focusError.current = false;
  }, [errors]);
  function showErrors(issues: SubmissionError[]) {
    focusError.current = true;
    setErrors(issues);
  }
  if (submitted) return <PublicFrame locale={form.language} wide><FeedbackThankYou de={de} shareUrl={shareUrl} shareExpiresAt={shareExpiresAt} /></PublicFrame>;
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preview) return;
    if (submitting) return;
    const data = new FormData(event.currentTarget);
    const entries = Object.fromEntries(data);
    delete entries.__share_days;
    const checked = checkFeedbackAnswers(form.questions, entries);
    if (checked.errors.length) { showErrors(checked.errors); return; }
    setSubmitting(true);
    setErrors([]);
    try {
      const response = await fetch(window.location.pathname, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(data as unknown as URLSearchParams), credentials: "same-origin" });
      const result = await response.json() as { location?: string; error?: string; field?: string };
      if (!response.ok || !result.location) { showErrors([{ code: result.error ?? "submission_failed", field: result.field }]); return; }
      window.location.assign(result.location);
    } catch { showErrors([{ code: "submission_failed" }]); }
    finally { setSubmitting(false); }
  }
  const requirement = offersFollowUp
    ? (de ? "Fragen sind freiwillig. Wenn du eine Rückfrage oder ein Treffen möchtest, gib bitte eine Kontaktmöglichkeit an." : "Questions are optional. If you request follow-up or a meeting, add contact details.")
    : (de ? "Alle Fragen sind freiwillig, aber mindestens eine Antwort ist nötig." : "Every question is optional, but the form needs at least one answer.");
  return <PublicFrame locale={form.language}>
    {preview ? <p className="mb-5 rounded-lg border border-primary/40 bg-primary/10 p-3 text-sm" role="status">{de ? "Vorschau: Antworten werden nicht gesendet." : "Preview: answers will not be submitted."}</p> : null}
    <header>
      <h1 className="text-3xl font-semibold tracking-tight text-balance">{form.title}</h1>
      <p className="mt-4 whitespace-pre-wrap text-muted-foreground">{form.introduction}</p>
      <p className="mt-3 text-sm text-muted-foreground">{requirement}</p>
    </header>
    {generalError ? <div role="alert" className="mt-6 rounded-lg border border-destructive/50 bg-destructive/5 p-4 text-sm text-destructive">{generalError}</div> : null}
    <form ref={formRef} method="post" noValidate onChange={(event) => {
      if (!errors.length) return;
      const name = event.target.name;
      setErrors(errors.filter((issue) => {
        if (issue.code === "empty_submission") return name === "__share_days";
        if (issue.code === "invalid_share_duration") return name !== "__share_days";
        if (issue.code === "follow_up_contact_required") return !["identity", "follow_up", "follow_up_contact"].includes(name);
        return issue.field !== name;
      }));
    }} onSubmit={(event) => void submit(event)} className="mt-8 grid gap-4">
      <div className="hidden" aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
      {form.questions.map((question) => <QuestionField key={question.id} question={question} de={de} messages={messages} />)}
      <section className="rounded-xl border bg-card p-5" aria-labelledby="share-title">
        <h2 id="share-title" className="text-base font-semibold">{de ? "Antwort teilen" : "Share your response"}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{de ? "Optional: Erstelle einen zeitlich begrenzten Link, den du nach dem Absenden weitergeben kannst. Jede Person mit dem Link kann deine Antworten sehen." : "Optional: create a time-limited link to send after submitting. Anyone with the link can read your answers."}</p>
        <label className="mt-4 grid gap-2 text-sm font-medium">{de ? "Link gültig für" : "Link valid for"}
          <NativeSelect name="__share_days" {...invalidProps("__share_days", messages.get("__share_days"))} defaultValue="" className="w-full max-sm:h-11"><option value="">{de ? "Keinen Link erstellen" : "Do not create a link"}</option><option value="1">{de ? "1 Tag" : "1 day"}</option><option value="7">{de ? "7 Tage" : "7 days"}</option><option value="30">{de ? "30 Tage" : "30 days"}</option></NativeSelect>
        </label>
        <FieldError name="__share_days" message={messages.get("__share_days")} />
      </section>
      <Button size="lg" className="mt-2 h-12 w-full text-base" disabled={submitting || preview} type="submit">{submitting ? (de ? "Wird gesendet…" : "Sending…") : de ? "Rückmeldung senden" : "Send feedback"}</Button>
    </form>
  </PublicFrame>;
}

function QuestionField({ question, de, messages }: { question: FeedbackForm["questions"][number]; de: boolean; messages: ReadonlyMap<string, string> }) {
  const message = messages.get(question.id);
  const invalid = invalidProps(question.id, message);
  const details = feedbackChoiceDetailsKey(question.id);
  const titleId = `question-${question.id}`;
  // Plain CSS reveals the explanation box, so it also works before hydration and without JavaScript.
  function clear(event: React.MouseEvent<HTMLButtonElement>) {
    const section = event.currentTarget.closest("section");
    section?.querySelectorAll<HTMLInputElement>('input[type="radio"]').forEach((radio) => { radio.checked = false; });
    const textarea = section?.querySelector("textarea");
    if (textarea) textarea.value = "";
  }
  return <section className="group rounded-xl border bg-card p-4 sm:p-5" aria-labelledby={titleId}>
    <h2 id={titleId} className="text-base font-semibold">{question.prompt}</h2>
    {question.kind === "choice" ? <>
      <div className="mt-3 grid gap-2" role="radiogroup" aria-labelledby={titleId} {...invalid}>
        {question.options?.map((option) => <label key={option} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 transition-colors hover:bg-muted has-checked:border-primary has-checked:bg-primary/10">
          <input className="size-5 shrink-0 cursor-pointer accent-primary" type="radio" name={question.id} {...invalid} value={option} /><span>{feedbackChoiceOptionLabel(question, option)}</span>
        </label>)}
      </div>
      <FieldError name={question.id} message={message} />
      <div className={messages.has(details) ? "block" : "hidden group-has-checked:block"}>
        <label className="mt-4 grid gap-2 text-sm text-muted-foreground">{de ? "Möchtest du deine Auswahl erklären? (optional)" : "Would you like to explain your choice? (optional)"}
          <Textarea className="min-h-24 text-foreground" name={details} {...invalidProps(details, messages.get(details))} maxLength={4000} placeholder={de ? "Mehr Kontext zu deiner Antwort" : "More context for your answer"} />
        </label>
        <FieldError name={details} message={messages.get(details)} />
        <Button type="button" variant="ghost" className="-ml-2 mt-1 h-11 text-muted-foreground" onClick={clear}>{de ? "Antwort zurücksetzen" : "Clear answer"}</Button>
      </div>
    </> : <>
      {question.kind === "long_text"
        ? <Textarea className="mt-3 min-h-32" name={question.id} {...invalid} maxLength={4000} aria-labelledby={titleId} />
        : <Input className="mt-3 max-sm:h-11" name={question.id} {...invalid} maxLength={300} aria-labelledby={titleId} />}
      <FieldError name={question.id} message={message} />
    </>}
  </section>;
}

export function FeedbackConfirmationPage({ locale, shareUrl, shareExpiresAt }: { locale: "en" | "de"; shareUrl?: string; shareExpiresAt?: string }) {
  return <PublicFrame locale={locale} wide><FeedbackThankYou de={locale === "de"} shareUrl={shareUrl} shareExpiresAt={shareExpiresAt} /></PublicFrame>;
}

function FeedbackThankYou({ de, shareUrl, shareExpiresAt }: { de: boolean; shareUrl?: string; shareExpiresAt?: string }) {
  return <section className="rounded-2xl border bg-card px-6 py-12 text-center sm:px-12">
    <span className="mx-auto grid size-12 place-items-center rounded-full bg-primary/15 text-primary" aria-hidden="true"><Check className="size-6" /></span>
    <h1 className="mt-5 text-3xl font-semibold tracking-tight">{de ? "Danke fürs Teilen" : "Thank you for sharing"}</h1>
    <p className="mx-auto mt-3 max-w-md text-muted-foreground">{de ? "Deine Rückmeldung wurde gesendet. Danke für deine Ehrlichkeit und deine Zeit." : "Your feedback was sent. Thank you for your honesty and your time."}</p>
    {shareUrl && shareExpiresAt ? <ShareResponseLink url={shareUrl} expiresAt={shareExpiresAt} de={de} /> : null}
    <p className="mt-8 text-sm text-muted-foreground">{de ? "Du kannst die Seite jetzt schließen." : "You can close this page now."}</p>
  </section>;
}

function PublicFrame({ children, locale, wide = false }: { children: ReactNode; locale: string; wide?: boolean }) { return <main lang={locale} className={`mx-auto min-h-screen ${wide ? "w-[min(860px,calc(100%_-_2rem))]" : "w-[min(680px,calc(100%_-_2rem))]"} py-10 sm:py-16`}>{children}</main>; }

export function SharedFeedbackResponsePage({ response }: { response: SharedFeedbackResponse }) {
  const de = response.language === "de";
  return <PublicFrame locale={response.language}>
    <header>
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-primary">{de ? "Geteilte Rückmeldung" : "Shared feedback"}</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight text-balance">{response.formTitle}</h1>
      <p className="mt-3 text-sm text-muted-foreground">{de ? "Gesendet am" : "Submitted on"} <LocalDateTime value={response.submittedAt} language={response.language} /> · {de ? "Link gültig bis" : "Link expires"} <LocalDateTime value={response.expiresAt} language={response.language} /></p>
    </header>
    <div className="mt-8 grid gap-5">{response.questionSnapshot.map((question) => {
      const answer = displayFeedbackAnswer(question, response.answers[question.id]);
      const details = feedbackChoiceDetails(question, response.answers);
      return <section key={question.id} className="rounded-xl border bg-card p-5">
        <h2 className="text-sm font-semibold text-muted-foreground">{question.prompt}</h2>
        <p className="mt-2 whitespace-pre-wrap">{answer || <span className="text-muted-foreground">{de ? "Keine Antwort" : "No answer"}</span>}</p>
        {details ? <div className="mt-4 border-t pt-4"><h3 className="text-xs font-semibold text-muted-foreground">{de ? "Weitere Erläuterung" : "Additional context"}</h3><p className="mt-2 whitespace-pre-wrap text-sm">{details}</p></div> : null}
      </section>;
    })}</div>
  </PublicFrame>;
}

function ShareResponseLink({ url, expiresAt, de }: { url: string; expiresAt: string; de: boolean }) {
  const { copy, copied, failed } = useCopyToClipboard();
  const input = useRef<HTMLInputElement>(null);
  const [absoluteUrl, setAbsoluteUrl] = useState(url);
  useEffect(() => { setAbsoluteUrl(new URL(url, window.location.origin).toString()); }, [url]);
  useEffect(() => { if (failed) input.current?.select(); }, [failed]);
  return <div className="mx-auto mt-8 max-w-lg rounded-xl border bg-card p-5 text-left">
    <h2 className="font-semibold">{de ? "Deine Antwort weitergeben" : "Share your response"}</h2>
    <p className="mt-2 text-sm text-muted-foreground">{de ? "Jede Person mit diesem Link kann deine Antworten sehen. Gültig bis" : "Anyone with this link can read your answers. Expires"} <LocalDateTime value={expiresAt} language={de ? "de" : "en"} />. {de ? "Bewahre den Link auf, wenn du ihn später weitergeben möchtest." : "Keep this link if you want to share it later."}</p>
    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
      <Input ref={input} className="min-w-0 flex-1" readOnly value={absoluteUrl} aria-label={de ? "Link zur Antwort" : "Response link"} aria-describedby={failed ? "share-copy-status" : undefined} onFocus={(event) => event.currentTarget.select()} />
      <Button type="button" onClick={() => void copy(absoluteUrl)}>{copied() ? (de ? "Kopiert" : "Copied") : (de ? "Link kopieren" : "Copy link")}</Button>
    </div>
    <p id="share-copy-status" role="status" aria-live="polite" className="mt-2 text-sm text-destructive empty:hidden">{failed ? (de ? "Kopieren fehlgeschlagen. Markiere den Link und kopiere ihn." : "Copy failed. Select the link and copy it.") : null}</p>
  </div>;
}
