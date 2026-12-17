"use client";

import { useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Copy, Download, Eye, Link2, LogOut, MoreHorizontal, RefreshCw, Sparkles, Trash2, Users, X } from "lucide-react";
import { AppShell } from "../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "../../platform/ui/components/ui/combobox.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../platform/ui/components/ui/dropdown-menu.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { NativeSelect } from "../../platform/ui/components/ui/native-select.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../platform/ui/components/ui/tabs.js";
import { Textarea } from "../../platform/ui/components/ui/textarea.js";
import { favicons } from "../../platform/ui/favicons.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { copyFeedbackText } from "./clipboard.js";
import { type FeedbackLanguage, type FeedbackQuestion, type SubmissionPage, type PersonalFeedbackForm } from "./domain.js";
import { useResponsePages } from "./response-pages.js";
import { PublicFeedbackPage } from "./public-page.js";
import { FEEDBACK_QUESTION_LIMIT, FeedbackQuestionEditor, canAddFeedbackIdentityQuestion, feedbackQuestionsForSave, setFeedbackIdentityQuestion } from "./question-editor.js";
import { type FeedbackEditableContent, feedbackSchemaJson, feedbackSchemaPrompt, parseFeedbackSchemaJson } from "./schema-exchange.js";
import { deleteFeedbackForm, duplicateFeedbackForm, leaveFeedbackForm, rotateFeedbackToken, setFeedbackFormStatus, shareFeedbackForm, unshareFeedbackForm, updateFeedbackForm } from "./server-functions.js";
import { ConfirmAction, ResponseRow, StatusBadge, message, sameContent, sameQuestion } from "./ui-parts.js";

type Confirm = "delete" | "rotate" | "leave";

export function FeedbackFormPage({ form, shareCandidates = [], publicOrigin, ...page }: SubmissionPage & { form: PersonalFeedbackForm; shareCandidates?: readonly string[]; publicOrigin: string }) {
  const router = useRouter();
  const navigate = useNavigate();
  const { responses: submissions, loadMore } = useResponsePages(page, form.id);
  const [conflict, setConflict] = useState<PersonalFeedbackForm>();
  const comparison = useRef<HTMLElement>(null);
  useEffect(() => { if (conflict) comparison.current?.focus(); }, [conflict]);
  const [language, setLanguage] = useState<FeedbackLanguage>(form.language);
  const [title, setTitle] = useState(form.title);
  const [introduction, setIntroduction] = useState(form.introduction);
  const [questions, setQuestions] = useState<readonly FeedbackQuestion[]>(form.questions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<Confirm>();
  const allowLeave = useRef(false);
  const [baseline, setBaseline] = useEditBaseline(form);
  const content = { language, title, introduction, questions: feedbackQuestionsForSave(questions) };
  const unsaved = !sameContent(baseline, content);
  useBlocker({ disabled: !unsaved, enableBeforeUnload: unsaved, shouldBlockFn: () => !allowLeave.current && !window.confirm("Discard unsaved form changes?") });
  const publicUrl = `${publicOrigin}/feedback/f/${form.publicToken}`;
  const owner = form.access === "owner";

  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError(undefined);
    try { await action(); await router.invalidate(); } catch (caught) { setError(message(caught)); } finally { setBusy(false); }
  }
  function accept(result: PersonalFeedbackForm | { conflict: PersonalFeedbackForm }) {
    if ("conflict" in result) {
      setConflict(result.conflict);
      return;
    }
    setBaseline(result);
    return result;
  }
  async function saveContent() {
    return accept(await updateFeedbackForm({ data: { formId: form.id, ...content, expectedUpdatedAt: baseline.updatedAt } }));
  }
  async function save(event: FormEvent) { event.preventDefault(); if (!conflict) await run(saveContent); }
  async function publish() {
    await run(async () => {
      const revision = unsaved ? await saveContent() : baseline;
      if (revision) accept(await setFeedbackFormStatus({ data: { formId: form.id, status: "active", expectedUpdatedAt: revision.updatedAt } }));
    });
  }
  async function close() { await run(async () => accept(await setFeedbackFormStatus({ data: { formId: form.id, status: "closed", expectedUpdatedAt: baseline.updatedAt } }))); }
  async function duplicate() { await run(async () => { const copy = await duplicateFeedbackForm({ data: { formId: form.id } }); await navigate({ to: "/feedback/forms/$formId", params: { formId: copy.id } }); }); }
  async function remove() {
    await run(async () => {
      if (owner) await deleteFeedbackForm({ data: { formId: form.id } }); else await leaveFeedbackForm({ data: { formId: form.id } });
      allowLeave.current = true;
      try { await navigate({ to: "/feedback/forms" }); } catch (caught) { allowLeave.current = false; throw caught; }
    });
  }
  function setIdentityQuestion(enabled: boolean) {
    setQuestions((current) => setFeedbackIdentityQuestion(current, enabled, language));
  }
  function applySchema(parsed: ReturnType<typeof parseFeedbackSchemaJson>) {
    setLanguage(parsed.language); setTitle(parsed.title); setIntroduction(parsed.introduction); setQuestions(parsed.questions); setError(undefined);
  }

  const confirm = {
    rotate: { title: "Make a new public link?", description: "The current link stops working at once. Send the new link to the people who should answer.", action: "Make new link", run: () => void run(async () => accept(await rotateFeedbackToken({ data: { formId: form.id, expectedUpdatedAt: baseline.updatedAt } }))) },
    leave: { title: `Leave ${form.title || "this form"}?`, description: "You will no longer see this form or its responses. The creator can share it with you again.", action: "Leave form", run: () => void remove() },
    delete: { title: `Delete ${form.title || "this form"}?`, description: `This permanently deletes the form and all ${form.responseCount} responses${form.sharedWith.length ? ", also for the people it is shared with" : ""}. This cannot be undone.`, action: "Delete form", run: () => void remove() },
  } satisfies Record<Confirm, { title: string; description: string; action: string; run: () => void }>;
  const [lastConfirm, setLastConfirm] = useState<Confirm>("delete");
  useEffect(() => { if (confirmAction) setLastConfirm(confirmAction); }, [confirmAction]);
  const pending = confirm[confirmAction ?? lastConfirm];
  const unread = form.unreadCount;

  return <>
    <AppShell product="Forms" icon={favicons.feedback} accent="rose" />
    <main id="main" className="tools-page">
      <PageHeader
        parent={{ label: "All forms", to: "/feedback/forms" }}
        title={<>{form.title || "Untitled form"} <StatusBadge status={form.status} /></>}
        facts={`${form.responseCount} ${form.responseCount === 1 ? "response" : "responses"} · ${language === "de" ? "German" : "English"}${owner ? form.sharedWith.length ? ` · Shared with ${form.sharedWith.length}` : "" : " · Shared with you"}`}
        actions={<>
          <Button variant="outline" onClick={() => setPreviewOpen(true)}><Eye data-icon="inline-start" />Preview</Button>
          {form.status === "active"
            ? <Button variant="outline" disabled={busy || !!conflict} onClick={() => void close()}>Close form</Button>
            : <Button disabled={busy || !!conflict} onClick={() => void publish()}>{form.status === "closed" ? "Reopen" : "Publish"}</Button>}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label="More form actions" />}><MoreHorizontal /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56">
              <DropdownMenuItem className="min-h-10" disabled={busy || unsaved} onClick={() => void duplicate()}><Copy />{unsaved ? "Duplicate (save first)" : "Duplicate"}</DropdownMenuItem>
              <DropdownMenuItem className="min-h-10" render={<a href={`/api/feedback/forms/${form.id}/export`} />}><Download />Export responses as CSV</DropdownMenuItem>
              <DropdownMenuItem className="min-h-10" disabled={busy || !!conflict} onClick={() => setConfirmAction("rotate")}><RefreshCw />Make new public link…</DropdownMenuItem>
              <DropdownMenuSeparator />
              {owner
                ? <DropdownMenuItem className="min-h-10" variant="destructive" disabled={busy} onClick={() => setConfirmAction("delete")}><Trash2 />Delete form…</DropdownMenuItem>
                : <DropdownMenuItem className="min-h-10" variant="destructive" disabled={busy} onClick={() => setConfirmAction("leave")}><LogOut />Leave form…</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </>}
      />

      <section className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card px-4 py-3" aria-label="Public link">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{form.status === "active" ? "People answer at this link" : form.status === "draft" ? "Publish to start taking responses" : "Closed. The link shows that the form takes no responses."}</p>
          <p className="truncate font-mono text-xs text-muted-foreground">{publicUrl}</p>
        </div>
        <Button variant="outline" onClick={() => void copyFeedbackText(publicUrl, "Link copied")}><Link2 data-icon="inline-start" />Copy link</Button>
      </section>

      {error ? <p className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p> : null}

      {conflict ? <section tabIndex={-1} ref={comparison} className="mt-4 grid gap-3 rounded-xl border border-warning p-4" aria-label="Compare changes">
        <p role="alert">Someone else changed this form. Your edits are still here. Compare the versions before saving.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Version title="Your draft" content={content} other={conflict} />
          <Version title="Saved version" content={conflict} other={content} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => { setBaseline(conflict); setConflict(undefined); }}>Keep editing my draft</Button>
          <Button variant="outline" disabled={busy} onClick={() => { applySchema(conflict); setBaseline(conflict); setConflict(undefined); }}>Discard draft and use saved version</Button>
        </div>
        <p className="text-sm">Keeping your draft does not save it. Your next save will replace the version shown here.</p>
      </section> : null}
      <Tabs defaultValue="edit" className="mt-5">
        <TabsList variant="line" aria-label="Form sections" className="h-auto w-full justify-start gap-1 border-b p-0">
          <TabsTrigger value="edit" className="-mb-px h-11 flex-none rounded-none border-0 border-b-2 border-transparent px-3 after:hidden data-active:border-primary!">Edit{unsaved ? <><span className="size-1.5 rounded-full bg-warning" aria-hidden="true" /><span className="sr-only">, unsaved changes</span></> : null}</TabsTrigger>
          <TabsTrigger value="responses" className="-mb-px h-11 flex-none rounded-none border-0 border-b-2 border-transparent px-3 after:hidden data-active:border-primary!">Responses <span className="tabular-nums text-muted-foreground">{form.responseCount}</span>{unread ? <span className="rounded-full bg-primary px-1.5 text-xs font-semibold tabular-nums text-primary-foreground">{unread} new</span> : null}</TabsTrigger>
        </TabsList>
        <TabsContent value="responses" keepMounted className="mt-4 grid gap-2 data-hidden:hidden">
            {submissions.length ? submissions.map((submission) => <ResponseRow key={submission.id} submission={submission} />) : <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{form.status === "active" ? "No responses yet. Send the public link to the people who should answer." : "No responses yet. Publish the form, then send its link."}</p>}
            {loadMore}
        </TabsContent>
        <TabsContent value="edit" keepMounted className="mt-4 grid grid-cols-1 gap-4 data-hidden:hidden lg:grid-cols-[minmax(0,1fr)_22rem]">
            <form id="feedback-form-editor" className="grid min-w-0 grid-cols-1 gap-4 self-start" onSubmit={save}>
              <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="form-details-title">
                <h2 id="form-details-title" className="font-semibold">Details</h2>
                <div className="mt-4 grid gap-4 sm:grid-cols-[10rem_minmax(0,1fr)]">
                  <label className="grid content-start gap-1.5 text-sm font-medium">Language<NativeSelect className="w-full" value={language} onChange={(event) => setLanguage(event.target.value as FeedbackLanguage)}><option value="en">English</option><option value="de">German</option></NativeSelect></label>
                  <label className="grid content-start gap-1.5 text-sm font-medium">Title<Input maxLength={120} placeholder="Enter a title" value={title} onChange={(event) => setTitle(event.target.value)} /></label>
                </div>
                <label className="mt-4 grid gap-1.5 text-sm font-medium">Introduction<Textarea className="min-h-24" maxLength={2000} placeholder="Tell people why you ask and what happens with their answers" value={introduction} onChange={(event) => setIntroduction(event.target.value)} /></label>
                <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1 text-sm">
                  <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={questions.some((question) => question.id === "identity")} disabled={!canAddFeedbackIdentityQuestion(questions)} aria-describedby="feedback-identity-hint" onChange={(event) => setIdentityQuestion(event.target.checked)} />
                  <span>{language === "de" ? "Name oder Kontaktdaten abfragen" : "Ask for a name or contact details"}<span id="feedback-identity-hint" className="block text-xs text-muted-foreground">{canAddFeedbackIdentityQuestion(questions) ? "Optional for respondents. Leave off for anonymous feedback." : `This form has ${FEEDBACK_QUESTION_LIMIT} questions. Remove one to ask for a name or contact details.`}</span></span>
                </label>
              </section>
              <FeedbackQuestionEditor questions={questions} language={language} onChange={setQuestions} />
              <div className="sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3 shadow-[0_10px_30px_rgba(0,0,0,0.45)]" role="status">
                <p className={cn("min-w-0 flex-1 text-sm", unsaved ? "text-foreground" : "text-muted-foreground")}>{unsaved ? "You have unsaved changes" : "All changes saved"}</p>
                <Button type="submit" disabled={busy || !!conflict || !unsaved}>{busy ? "Saving…" : "Save"}</Button>
              </div>
            </form>
            <aside className="grid content-start gap-4">
              <LivePreview title={title} introduction={introduction} questions={questions} />
              <Sharing form={form} candidates={shareCandidates} busy={busy} run={run} />
              <SchemaAssistant content={content} onApply={applySchema} />
            </aside>
        </TabsContent>
      </Tabs>

      <ConfirmAction open={confirmAction !== undefined} onOpenChange={(open) => { if (!open) setConfirmAction(undefined); }} title={pending.title} description={pending.description} action={pending.action} onConfirm={pending.run} />
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}><DialogContent className="max-h-[90vh] w-[min(760px,calc(100vw_-_2rem))] overflow-y-auto"><DialogHeader><DialogTitle>Preview</DialogTitle><DialogDescription>Shows your current edits, saved or not. Answers in the preview are never sent.</DialogDescription></DialogHeader><PublicFeedbackPage form={{ ...form, ...content }} submitted={false} preview /></DialogContent></Dialog>
    </main>
  </>;
}

function Version({ title, content, other }: { title: string; content: FeedbackEditableContent; other: FeedbackEditableContent }) {
  return <div className="min-w-0 whitespace-pre-wrap wrap-anywhere rounded-lg bg-muted p-3 text-sm">
    <h3 className="font-semibold">{title}</h3>
    <p>{content.title} ({content.language})</p><p>{content.introduction}</p>
    <ol className="list-decimal pl-5">{content.questions.map((question, index) => <li key={question.id} className={sameQuestion(question, other.questions[index]) ? "text-muted-foreground" : "font-semibold"}>
      {question.prompt} · {question.kind === "short_text" ? "Short answer" : question.kind === "long_text" ? "Long answer" : "Choice"}{question.options ? `: ${question.options.join(" / ")}` : ""}
    </li>)}</ol>
  </div>;
}

/** Tracks the saved version the edits started from, adopting a reloaded version only when its content matches. */
function useEditBaseline(loaded: PersonalFeedbackForm) {
  const [baseline, setBaseline] = useState(loaded);
  useEffect(() => setBaseline((current) => loaded.updatedAt > current.updatedAt && sameContent(current, loaded) ? loaded : current), [loaded]);
  return [baseline, setBaseline] as const;
}

function LivePreview({ title, introduction, questions }: { title: string; introduction: string; questions: readonly FeedbackQuestion[] }) {
  const visible = questions.filter((question) => question.id !== "identity");
  const shown = visible.slice(0, 2);
  return <section className="hidden rounded-xl border bg-card p-4 lg:block" aria-labelledby="live-preview-title">
    <h2 id="live-preview-title" className="text-sm font-semibold">What people see</h2>
    <div className="mt-3 rounded-xl border bg-background p-4" aria-hidden="true">
      <p className="text-sm font-semibold">{title || "Untitled form"}</p>
      <p className="mt-1.5 line-clamp-3 text-xs text-muted-foreground">{introduction || "Add an introduction to explain this form."}</p>
      {shown.map((question) => <div key={question.id} className="mt-3 border-t pt-3">
        <p className="text-xs font-medium">{question.prompt || "Untitled question"}</p>
        {question.kind === "choice" ? <div className="mt-2 grid gap-1">{question.options?.slice(0, 3).map((option, index) => <div key={index} className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs text-muted-foreground"><span className="size-2.5 rounded-full border" />{option || "Option"}</div>)}</div> : <div className={cn("mt-2 rounded-md border", question.kind === "long_text" ? "h-12" : "h-7")} />}
      </div>)}
      {visible.length > shown.length ? <p className="mt-3 text-xs text-muted-foreground">and {visible.length - shown.length} more</p> : null}
    </div>
  </section>;
}

function Sharing({ form, candidates, busy, run }: { form: PersonalFeedbackForm; candidates: readonly string[]; busy: boolean; run: (action: () => Promise<unknown>) => Promise<void> }) {
  const router = useRouter();
  const [pick, setPick] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string>();
  const [sharing, setSharing] = useState(false);
  const shareable = candidates.filter((email) => !form.sharedWith.includes(email));
  async function share(event: FormEvent) {
    event.preventDefault();
    if (!pick) return;
    setShareError(undefined); setSharing(true);
    try { await shareFeedbackForm({ data: { formId: form.id, email: pick } }); setPick(null); await router.invalidate(); } catch (caught) { setShareError(message(caught)); } finally { setSharing(false); }
  }
  return <section className="rounded-xl border bg-card p-4" aria-labelledby="sharing-title">
    <h2 id="sharing-title" className="flex items-center gap-2 text-sm font-semibold"><Users className="size-4" />Sharing</h2>
    {form.access === "owner" ? <>
      <p className="mt-1 text-sm text-muted-foreground">People you add can edit this form and read its responses.</p>
      {form.sharedWith.length ? <ul className="mt-3 grid gap-1.5">{form.sharedWith.map((email) => <li key={email} className="flex min-h-11 items-center justify-between gap-2 rounded-lg border pl-3 pr-1 text-sm">
        <span className="min-w-0 truncate">{email}</span>
        <Button variant="ghost" size="icon" disabled={busy} aria-label={`Stop sharing with ${email}`} title="Stop sharing" onClick={() => void run(() => unshareFeedbackForm({ data: { formId: form.id, email } }))}><X /></Button>
      </li>)}</ul> : null}
      {shareable.length
        ? <form className="mt-3 flex gap-2" onSubmit={share}>
            <Combobox items={shareable} value={pick} onValueChange={(value) => setPick(value)}>
              <ComboboxInput className="h-10 min-w-0 flex-1" aria-label="Account to share with" placeholder="Search accounts" autoComplete="off" disabled={sharing} />
              <ComboboxContent><ComboboxEmpty>No matching account</ComboboxEmpty><ComboboxList>{(email: string) => <ComboboxItem key={email} value={email} className="min-h-10">{email}</ComboboxItem>}</ComboboxList></ComboboxContent>
            </Combobox>
            <Button type="submit" className="h-10" disabled={sharing || !pick}>Share</Button>
          </form>
        : <p className="mt-3 text-sm text-muted-foreground">{form.sharedWith.length ? "Everyone who can open Forms already has this form." : "No other accounts can open Forms yet. Ask the admin to give someone access."}</p>}
      {shareError ? <p className="mt-2 text-sm text-destructive" role="alert">{shareError}</p> : null}
    </> : <p className="mt-1 text-sm text-muted-foreground">Shared with you. You can edit it and manage its responses.{form.sharedWith.length ? ` Also shared with ${form.sharedWith.join(", ")}.` : ""}</p>}
  </section>;
}

function SchemaAssistant({ content, onApply }: { content: Parameters<typeof feedbackSchemaJson>[0]; onApply: (parsed: ReturnType<typeof parseFeedbackSchemaJson>) => void }) {
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string>();
  async function copy(kind: "json" | "prompt") {
    const value = kind === "json" ? feedbackSchemaJson(content) : feedbackSchemaPrompt(content);
    setText(value);
    const copied = await copyFeedbackText(value, kind === "json" ? "JSON copied" : "Prompt copied");
    setNotice(copied ? (kind === "json" ? "JSON copied." : "Prompt copied. Paste it into your AI chat.") : "Copying failed. Copy the text from the box instead.");
  }
  function apply() {
    try { onApply(parseFeedbackSchemaJson(text)); setNotice("Applied to the editor. Save to keep it."); } catch (caught) { setNotice(caught instanceof Error ? caught.message : "The pasted schema could not be read."); }
  }
  return <details className="group rounded-xl border bg-card p-4">
    <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden"><Sparkles className="size-4" />Write it with an AI assistant<span className="ml-auto text-xs font-normal text-muted-foreground group-open:hidden">Show</span></summary>
    <p className="mt-2 text-sm text-muted-foreground">Copy the prompt into an AI chat. It asks about the topic, audience, and goals, then writes the form as JSON. Paste the JSON back here.</p>
    <div className="mt-3 grid grid-cols-2 gap-2"><Button onClick={() => void copy("prompt")}>Copy prompt</Button><Button variant="outline" onClick={() => void copy("json")}>Copy JSON</Button></div>
    <Textarea className="mt-3 min-h-40 font-mono text-xs" placeholder="Paste the JSON here" value={text} onChange={(event) => setText(event.target.value)} />
    <Button variant="outline" className="mt-2 w-full" disabled={!text.trim()} onClick={apply}>Apply JSON</Button>
    {notice ? <p className="mt-2 text-xs text-muted-foreground" role="status">{notice}</p> : null}
  </details>;
}
