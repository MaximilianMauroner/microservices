"use client";

import { Link, useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Trash2 } from "lucide-react";
import { AppShell } from "../../platform/ui/components/app-shell.js";
import { favicons } from "../../platform/ui/favicons.js";
import { feedbackChoiceDetailsKey, localizeFeedbackForm, type FeedbackForm, type FeedbackInboxForm, type FeedbackInboxQuery, type FeedbackFollowUpState, type FeedbackLanguage, type FeedbackQuestion, type FeedbackReviewState, type FeedbackSubmission } from "./domain.js";
import { PublicFeedbackPage } from "./public-page.js";
import { buttonVariants } from "../../platform/ui/components/ui/button.js";
import { NativeSelect } from "../../platform/ui/components/ui/native-select.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../platform/ui/components/ui/dropdown-menu.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../platform/ui/components/ui/alert-dialog.js";
import {
  createFeedbackForm,
  deleteFeedbackForm,
  deleteFeedbackSubmission,
  getFeedbackInbox,
  rotateFeedbackToken,
  setFeedbackFormStatus,
  updateFeedbackForm,
  updateFeedbackSubmission
} from "./server-functions.js";
import { feedbackSchemaJson, feedbackSchemaPrompt, parseFeedbackSchemaJson } from "./schema-exchange.js";
import { copyFeedbackText } from "./clipboard.js";
import { FeedbackQuestionEditor, feedbackQuestionsForSave } from "./question-editor.js";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { countLabel } from "../../platform/ui/lib/count-label.js";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { toggleVisibleAll, toggleVisibleRange } from "../../platform/ui/lib/range-selection.js";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Segmented } from "../../platform/ui/components/segmented.js";

const button = buttonVariants({ variant: "outline", size: "lg" });
const primaryButton = buttonVariants({ size: "lg" });
const dangerButton = buttonVariants({ variant: "destructive-outline", size: "lg" });
const tab = (active: boolean) => buttonVariants({ variant: active ? "secondary" : "ghost", size: "lg" });
const input = "w-full rounded-lg border border-input bg-transparent px-3 py-2.5 text-sm outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-field";
const card = "rounded-xl border bg-card";
function editableTarget(target: EventTarget | null) { return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable); }

type InboxFilter = FeedbackInboxQuery["filter"];
type InboxPage = { forms: readonly FeedbackInboxForm[]; submissions: readonly FeedbackSubmission[]; hasMore?: boolean };

function pendingFollowUp(item?: FeedbackSubmission) {
  return item?.followUpState === "wanted" && item.reviewState !== "archived";
}

function inView(item: FeedbackSubmission, filter: InboxFilter) {
  if (filter === "follow-up") return pendingFollowUp(item);
  if (filter === "all") return item.reviewState !== "archived";
  return item.reviewState === filter;
}

export function FeedbackInbox({ forms: initialForms, submissions, hasMore: initialHasMore = false }: InboxPage) {
  const router = useRouter();
  const [{ forms, submissions: visible, hasMore }, setPage] = useState<InboxPage>({ forms: initialForms, submissions, hasMore: initialHasMore });
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<InboxFilter>("unread");
  const [formId, setFormId] = useState("");
  const [activeId, setActiveId] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [reading, setReading] = useState(false);
  const scopedForms = formId ? forms.filter((form) => form.id === formId) : forms;
  const unread = scopedForms.reduce((sum, form) => sum + form.unreadCount, 0);
  const followUp = scopedForms.reduce((sum, form) => sum + form.followUpCount, 0);
  const unreadForms = scopedForms.filter((form) => form.unreadCount > 0).length;
  const selectedVisible = visible.filter((submission) => selectedIds.has(submission.id));
  const active = visible.find((submission) => submission.id === activeId) ?? visible[0];
  // Route invalidation always reloads the first unread page. Keep a custom view or expanded list intact.
  useEffect(() => {
    if (filter === "unread" && !formId && !expanded) {
      setPage({ forms: initialForms, submissions, hasMore: initialHasMore });
    }
  }, [initialForms, submissions, initialHasMore]);
  useEffect(() => { const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Delete" && selectedVisible.length && !busy && !confirmOpen && !editableTarget(event.target)) { event.preventDefault(); setConfirmOpen(true); } }; window.addEventListener("keydown", onKeyDown); return () => window.removeEventListener("keydown", onKeyDown); }, [selectedVisible.length, busy, confirmOpen]);
  async function load(nextFilter: InboxFilter, nextFormId: string, append = false) {
    if (busy) return;
    setBusy(true); setError(undefined);
    try {
      const last = append ? visible.at(-1) : undefined;
      const page = await getFeedbackInbox({ data: {
        filter: nextFilter, formId: nextFormId || undefined,
        before: last && { submittedAt: last.submittedAt, id: last.id }
      } });
      setPage({ ...page, submissions: append ? [...visible, ...page.submissions] : page.submissions });
      setExpanded(append);
      if (!append) {
        setFilter(nextFilter); setFormId(nextFormId); setActiveId(undefined);
        setReading(false); setSelectedIds(new Set()); setAnchor(undefined);
      }
    } catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  }
  function applyChange(previous: FeedbackSubmission, next?: FeedbackSubmission) {
    setPage((page) => ({
      ...page,
      submissions: page.submissions.flatMap((item) => item.id !== previous.id ? [item] : next && inView(next, filter) ? [next] : []),
      forms: page.forms.map((form) => form.id !== previous.formId ? form : {
        ...form,
        responseCount: form.responseCount - (next ? 0 : 1),
        unreadCount: form.unreadCount + Number(next?.reviewState === "unread") - Number(previous.reviewState === "unread"),
        followUpCount: form.followUpCount + Number(pendingFollowUp(next)) - Number(pendingFollowUp(previous))
      })
    }));
  }
  function toggle(id: string, shiftKey: boolean) {
    setSelectedIds((current) => toggleVisibleRange(current, visible.map((submission) => submission.id), anchor, id, shiftKey));
    if (!shiftKey) setAnchor(id);
  }
  async function update(submission: FeedbackSubmission, reviewState: FeedbackReviewState, followUpState: FeedbackFollowUpState) {
    setBusy(true); setError(undefined);
    try {
      await updateFeedbackSubmission({ data: { submissionId: submission.id, reviewState, followUpState } });
      applyChange(submission, { ...submission, reviewState, followUpState });
      void router.invalidate();
    } catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  }
  async function removeSelected() {
    const ids = selectedVisible;
    if (!ids.length || busy) return;
    setBusy(true); setError(undefined);
    let deleted = 0;
    try {
      for (const submission of ids) {
        await deleteFeedbackSubmission({ data: { submissionId: submission.id } });
        deleted++;
        applyChange(submission);
      }
    } catch (caught) { setError(`${deleted} deleted. ${message(caught)}`); }
    finally {
      if (deleted) void router.invalidate();
      setSelectedIds(new Set()); setBusy(false);
    }
  }
  return <>
    <AppShell product="Forms" icon={favicons.feedback} accent="rose" />
    <main id="main" className="tools-page">
      <PageHeader title="Responses" facts={formId ? `${unread} unread in this form` : `${unread} unread in ${countLabel(unreadForms, "form")}`} actions={<NativeSelect className="w-44" aria-label="Form" disabled={busy} value={formId} onChange={(event) => void load(filter, event.target.value)}><option value="">All forms</option>{forms.map((form) => <option key={form.id} value={form.id}>{form.title || "Untitled form"}</option>)}</NativeSelect>} />
      <div className="mb-3 flex flex-wrap items-center gap-1.5"><Segmented label="Response filters" disabled={busy} value={filter} onValue={(value) => void load(value, formId)} options={[["unread", `Unread ${unread}`], ["follow-up", `Follow-up ${followUp}`], ["all", "All"], ["archived", "Archived"]] as const} />{visible.length ? <button type="button" className="ml-auto rounded-full border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent" onClick={() => setSelectedIds((current) => toggleVisibleAll(current, visible.map((submission) => submission.id)))}>{visible.every((submission) => selectedIds.has(submission.id)) ? "Clear visible" : "Select visible"}</button> : null}</div>
      {error ? <p className="mb-3 text-sm text-destructive" role="alert">{error}</p> : null}
      {selectedVisible.length ? <div className="mb-2 flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm"><strong>{selectedVisible.length} selected</strong><Button size="sm" variant="destructive-subtle" disabled={busy} onClick={() => setConfirmOpen(true)}><Trash2 />Delete selected…</Button><Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>Clear</Button></div> : null}
      <section className="grid min-h-[27rem] overflow-hidden rounded-xl border bg-card lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]" aria-label="Response inbox">
        <div key={`${filter}:${formId}`} className={`max-h-[70vh] overflow-y-auto border-r ${reading ? "hidden lg:block" : "block"}`}>{visible.length ? visible.map((submission) => <div key={submission.id} className={`flex items-start gap-2 border-b px-3 py-3 ${active?.id === submission.id ? "bg-accent" : ""}`}><input type="checkbox" className="mt-1 size-4 accent-primary" aria-label={`Select response from ${submission.answers.identity || "Anonymous"}`} checked={selectedIds.has(submission.id)} readOnly onClick={(event) => toggle(submission.id, event.shiftKey)} /><button type="button" className="min-w-0 flex-1 text-left" aria-current={active?.id === submission.id ? "true" : undefined} onClick={(event) => { if (event.shiftKey || event.ctrlKey || event.metaKey) toggle(submission.id, event.shiftKey); else { setActiveId(submission.id); setReading(true); } }}><span className="flex items-center justify-between gap-2"><strong className="truncate text-sm">{submission.answers.identity || "Anonymous"}{submission.followUpState === "wanted" ? " ⚑" : ""}</strong><time className="shrink-0 text-xs text-muted-foreground">{formatDateTime(submission.submittedAt)}</time></span><span className="mt-1 block truncate text-xs text-muted-foreground">{submission.formTitle} · {submission.answers.comfort || "Response"}</span></button>{submission.reviewState === "unread" ? <span className="mt-1 size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" /> : null}</div>) : hasMore ? null : forms.length ? <p className="p-5 text-sm text-muted-foreground">No responses in this view.</p> : <div className="grid gap-3 p-5 text-sm"><p className="font-medium">No forms yet</p><p className="text-muted-foreground">Responses appear here once a published form receives answers.</p><Link to="/feedback/forms" className={cn(buttonVariants({ size: "sm" }), "w-fit")}>Create a form</Link></div>}
          {hasMore ? <div className="p-3"><Button size="sm" className="w-full" variant="outline" disabled={busy} onClick={() => void load(filter, formId, true)}>Load older responses</Button></div> : null}
        </div>
        <div className={`${reading ? "block" : "hidden lg:block"} min-w-0 p-4`}>{reading ? <div className="mb-3 flex items-center justify-between gap-2 lg:hidden"><Button variant="ghost" size="sm" onClick={() => setReading(false)}>← Responses</Button></div> : null}{active ? <><div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-base font-semibold">{active.answers.identity || "Anonymous response"}</h2><p className="text-xs text-muted-foreground">{active.formTitle} · {formatDateTime(active.submittedAt)}</p></div><span className="rounded-full border px-2 py-1 text-xs capitalize text-muted-foreground">{active.reviewState}</span></div><div className="mt-4 grid gap-3">{active.questionSnapshot.map((question) => <div key={question.id} className="border-b pb-3"><h3 className="text-xs text-muted-foreground">{question.prompt}</h3><p className="mt-1 whitespace-pre-wrap text-sm">{displayAnswer(question, active.answers[question.id]) || <span className="text-muted-foreground">No answer</span>}</p>{question.kind === "choice" && active.answers[feedbackChoiceDetailsKey(question.id)] ? <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{active.answers[feedbackChoiceDetailsKey(question.id)]}</p> : null}</div>)}</div><div className="mt-4 flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => void update(active, "reviewed", active.followUpState)}><Check />Mark reviewed</Button>{active.followUpState !== "none" ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void update(active, active.reviewState, active.followUpState === "done" ? "wanted" : "done")}>{active.followUpState === "done" ? "Reopen follow-up" : "Follow-up done"}</Button> : null}<Button size="sm" variant="ghost" disabled={busy} onClick={() => void update(active, active.reviewState === "archived" ? "reviewed" : "archived", active.followUpState)}>{active.reviewState === "archived" ? "Unarchive" : "Archive"}</Button></div></> : <p className="text-sm text-muted-foreground">{hasMore ? "Load older responses to keep reading." : forms.length ? "Nothing to read in this view." : "Create and share a form to collect responses."}</p>}</div>
      </section>
      <p className="mt-2 text-xs text-muted-foreground">Showing {countLabel(visible.length, "response")}. Responses remain encrypted at rest.</p>
      <ConfirmAction open={confirmOpen} onOpenChange={setConfirmOpen} title={`Delete ${selectedVisible.length} selected ${selectedVisible.length === 1 ? "response" : "responses"}?`} description="The selected responses will be permanently deleted. This cannot be undone." action="Delete responses" onConfirm={() => void removeSelected()} />
    </main>
  </>;
}

export function FeedbackHome({ forms }: { forms: readonly FeedbackForm[] }) {
  const router = useRouter();
  const navigate = useNavigate();
  const [items, setItems] = useState(forms);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => setItems(forms), [forms]);
  useEffect(() => { const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Delete" && selectedIds.size && !busy && !confirmOpen && !editableTarget(event.target)) { event.preventDefault(); setConfirmOpen(true); } }; window.addEventListener("keydown", onKeyDown); return () => window.removeEventListener("keydown", onKeyDown); }, [selectedIds, busy, confirmOpen]);
  async function create(language: FeedbackLanguage) {
    setBusy(true); setError(undefined);
    try {
      const form = await createFeedbackForm({ data: { language } });
      await navigate({ to: "/feedback/forms/$formId", params: { formId: form.id } });
    } catch (caught) { setError(message(caught)); } finally { setBusy(false); }
  }
  function toggle(id: string, shiftKey: boolean) {
    setSelectedIds((current) => toggleVisibleRange(current, items.map((form) => form.id), anchor, id, shiftKey));
    if (!shiftKey) setAnchor(id);
  }
  async function removeSelected() {
    const selected = items.filter((form) => selectedIds.has(form.id));
    if (!selected.length || busy) return;
    setBusy(true); setError(undefined);
    const deleted: string[] = [];
    try {
      for (const form of selected) { await deleteFeedbackForm({ data: { formId: form.id } }); deleted.push(form.id); }
      void router.invalidate();
    } catch (caught) { setError(`${deleted.length} deleted. ${message(caught)}`); }
    finally { setItems((current) => current.filter((form) => !deleted.includes(form.id))); setSelectedIds(new Set()); setBusy(false); }
  }
  return <>
    <AppShell product="Forms" icon={favicons.feedback} accent="rose" />
    <main id="main" className="tools-page">
      <PageHeader title="Forms" facts={`${items.filter((form) => form.status === "active").length} active forms`} actions={<DropdownMenu><DropdownMenuTrigger render={<Button size="sm" />}>New form</DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem disabled={busy} onClick={() => void create("en")}>English form</DropdownMenuItem><DropdownMenuItem disabled={busy} onClick={() => void create("de")}>German form</DropdownMenuItem></DropdownMenuContent></DropdownMenu>} />
      {error ? <p className="mb-3 text-sm text-destructive" role="alert">{error}</p> : null}
      {selectedIds.size ? <div className="mb-2 flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm"><strong>{selectedIds.size} selected</strong><Button size="sm" variant="destructive-subtle" disabled={busy} onClick={() => setConfirmOpen(true)}><Trash2 />Delete selected…</Button><Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>Clear</Button></div> : null}
      <section className="overflow-x-auto rounded-xl border bg-card" aria-label="Forms"><table className="a3-select-table w-full text-sm"><thead className="border-b text-left text-xs text-muted-foreground"><tr><th className="w-10 px-3 py-2"><input type="checkbox" className="size-4 accent-primary" aria-label="Select all forms" checked={items.length > 0 && items.every((form) => selectedIds.has(form.id))} readOnly onClick={() => setSelectedIds((current) => toggleVisibleAll(current, items.map((form) => form.id)))} /></th><th className="px-3 py-2">Form</th><th className="px-3 py-2">Status</th><th className="hidden px-3 py-2 text-right sm:table-cell">Responses</th><th className="hidden px-3 py-2 text-right sm:table-cell">Unread</th><th className="hidden px-3 py-2 lg:table-cell">Updated</th></tr></thead><tbody className="divide-y">{items.map((form) => <tr key={form.id}><td className="px-3 py-2"><input type="checkbox" className="size-4 accent-primary" aria-label={`Select ${form.title || "Untitled form"}`} checked={selectedIds.has(form.id)} readOnly onClick={(event) => toggle(form.id, event.shiftKey)} /></td><td className="min-w-40 px-3 py-2"><Link to="/feedback/forms/$formId" params={{ formId: form.id }} preload="intent" className="block font-medium hover:text-primary">{form.title || `Untitled ${form.language === "de" ? "German" : "English"} form`}</Link><span className="text-xs text-muted-foreground">{form.language === "de" ? "German" : "English"} · {form.questions.length} questions<span className="sm:hidden"> · {form.responseCount} responses</span></span></td><td className="px-3 py-2"><span className="rounded-full border px-2 py-1 text-xs capitalize">{form.status}</span></td><td className="hidden px-3 py-2 text-right tabular-nums sm:table-cell">{form.responseCount}</td><td className="hidden px-3 py-2 text-right tabular-nums sm:table-cell">{form.unreadCount}</td><td className="hidden px-3 py-2 text-xs text-muted-foreground lg:table-cell">{formatDateTime(form.updatedAt)}</td></tr>)}</tbody></table>{items.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">No forms yet. Create an English or German form to begin.</p> : null}</section>
      <ConfirmAction open={confirmOpen} onOpenChange={setConfirmOpen} title={`Delete ${selectedIds.size} selected ${selectedIds.size === 1 ? "form" : "forms"}?`} description={`The forms and their ${items.filter((form) => selectedIds.has(form.id)).reduce((sum, form) => sum + form.responseCount, 0)} responses will be permanently deleted. This cannot be undone.`} action="Delete forms" onConfirm={() => void removeSelected()} />
    </main>
  </>;
}

export function FeedbackFormPage({ form, submissions, publicOrigin }: { form: FeedbackForm; submissions: readonly FeedbackSubmission[]; publicOrigin: string }) {
  const router = useRouter(); const navigate = useNavigate();
  const [language, setLanguage] = useState<FeedbackLanguage>(form.language); const [title, setTitle] = useState(form.title); const [introduction, setIntroduction] = useState(form.introduction); const [busy, setBusy] = useState(false); const [error, setError] = useState<string>();
  const [questions, setQuestions] = useState<readonly FeedbackQuestion[]>(form.questions);
  const [schemaText, setSchemaText] = useState("");
  const [schemaNotice, setSchemaNotice] = useState<string>();
  const [activePanel, setActivePanel] = useState<"responses" | "edit">("edit");
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"delete" | "rotate">();
  const allowLeave = useRef(false);
  const editableContent = { language, title, introduction, questions: feedbackQuestionsForSave(questions) };
  const unsaved = language !== form.language || title !== form.title || introduction !== form.introduction || JSON.stringify(editableContent.questions) !== JSON.stringify(form.questions);
  useBlocker({ disabled: !unsaved, enableBeforeUnload: unsaved, shouldBlockFn: () => !allowLeave.current && !window.confirm("Discard unsaved form changes?") });
  const publicUrl = `${publicOrigin}/feedback/f/${form.publicToken}`;
  async function run(action: () => Promise<unknown>) { setBusy(true); setError(undefined); try { await action(); await router.invalidate(); } catch (caught) { setError(message(caught)); } finally { setBusy(false); } }
  async function save(event: FormEvent) { event.preventDefault(); await run(() => updateFeedbackForm({ data: { formId: form.id, ...editableContent } })); }
  function setIdentityQuestion(enabled: boolean) {
    const identity = identityQuestion(language);
    setQuestions((current) => enabled ? current.some((question) => question.id === "identity") ? current.map((question) => question.id === "identity" ? identity : question) : [...current, identity] : current.filter((question) => question.id !== "identity"));
  }
  async function copySchema(kind: "json" | "prompt") {
    const text = kind === "json" ? feedbackSchemaJson(editableContent) : feedbackSchemaPrompt(editableContent);
    setSchemaText(text);
    const copied = await copyFeedbackText(text, kind === "json" ? "JSON copied" : "Prompt copied");
    setSchemaNotice(copied ? (kind === "json" ? "Schema copied." : "Prompt copied.") : "Clipboard access failed. Copy the text from the box instead.");
  }
  function applySchema() {
    try {
      const parsed = parseFeedbackSchemaJson(schemaText);
      setLanguage(parsed.language); setTitle(parsed.title); setIntroduction(parsed.introduction); setQuestions(parsed.questions);
      setSchemaNotice("Schema applied to the editor. Save the form to store it."); setError(undefined);
    } catch (caught) { setSchemaNotice(message(caught)); }
  }
  async function remove() { await run(async () => { await deleteFeedbackForm({ data: { formId: form.id } }); allowLeave.current = true; try { await navigate({ to: "/feedback" }); } catch (error) { allowLeave.current = false; throw error; } }); }
  return <>
    <AppShell product="Forms" icon={favicons.feedback} accent="rose" />
    <main id="main" className="tools-page">
      <PageHeader parent={{ label: "Forms", to: "/feedback/forms" }} title={<>{form.title || "Untitled form"} <span className="rounded-full border px-2 py-0.5 text-xs font-medium capitalize text-muted-foreground">{form.status}</span></>} facts={`${countLabel(form.responseCount, "response")} · ${form.unreadCount} unread · ${language === "de" ? "German" : "English"}`} actions={<Button variant="ghost" size="sm" onClick={() => setPreviewOpen(true)}>Preview</Button>} />
      <div className="mb-3 flex min-w-0 items-center gap-2 rounded-lg border bg-card px-3 py-2 text-xs"><span className="shrink-0 font-medium">Public link</span><code className="min-w-0 flex-1 truncate text-muted-foreground">{publicUrl}</code><Button size="sm" onClick={() => void copyFeedbackText(publicUrl, "Link copied")}>Copy</Button></div>
      {/* Status changes, link rotation, deletion, and saving can all fail; the message must show on every tab. */}
      {error ? <p role="alert" className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p> : null}
      <div className="mt-6 flex gap-2" role="tablist" aria-label="Feedback form sections"><button type="button" role="tab" aria-selected={activePanel === "responses"} aria-controls="feedback-responses" className={tab(activePanel === "responses")} onClick={() => setActivePanel("responses")}>Responses ({submissions.length})</button><button type="button" role="tab" aria-selected={activePanel === "edit"} aria-controls="feedback-form-editor" className={tab(activePanel === "edit")} onClick={() => setActivePanel("edit")}>Edit form{unsaved ? " · Unsaved" : ""}</button></div>
      <section className={`mt-5 ${activePanel === "responses" ? "lg:hidden" : "hidden"}`} aria-label="Form overview">
        <div className="grid grid-cols-[1.2fr_1fr] gap-2"><button className={primaryButton} type="button" onClick={() => setPreviewOpen(true)}>Preview form</button><button className={button} type="button" onClick={() => void copyFeedbackText(publicUrl, "Link copied")}>Copy link</button></div>
        <div className="mt-3 grid grid-cols-2 gap-2"><div className={`${card} p-4`}><strong className="block text-2xl">{form.responseCount}</strong><span className="text-xs text-muted-foreground">Total responses</span></div><div className={`${card} p-4`}><strong className="block text-2xl">{form.unreadCount}</strong><span className="text-xs text-muted-foreground">Unread answers</span></div></div>
        <div className="mt-5 flex items-center justify-between"><h2 className="font-semibold">Recent responses</h2><span className="text-xs text-muted-foreground">Newest first</span></div>
        <div className="mt-2 grid gap-2">{submissions.length ? submissions.slice(0, 3).map((submission) => <SubmissionLink key={submission.id} submission={submission} />) : <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">No responses yet.</p>}</div>
        {submissions.length > 3 ? <details className="mt-2 rounded-xl border bg-card/50"><summary className="cursor-pointer px-4 py-3 text-center text-sm font-semibold">View all {submissions.length} responses</summary><div className="grid gap-2 border-t p-2">{submissions.slice(3).map((submission) => <SubmissionLink key={submission.id} submission={submission} />)}</div></details> : null}
      </section>
      <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="grid gap-6 self-start">
          <form id="feedback-form-editor" className={`rounded-xl border bg-card ${activePanel === "edit" ? "block" : "hidden"} p-4 sm:p-5`} onSubmit={save}>
            <h2 className="font-semibold">Form text</h2><p className="mt-1 text-sm text-muted-foreground">This content is shown in one language only.</p>
            <div className="mt-5 grid gap-4 sm:grid-cols-2"><label className="grid gap-1.5 text-sm font-medium">Language<NativeSelect className="w-full" value={language} onChange={(event) => setLanguage(event.target.value as FeedbackLanguage)}><option value="de">German</option><option value="en">English</option></NativeSelect></label><label className="grid gap-1.5 text-sm font-medium">Title<input className={input} maxLength={120} placeholder="Enter a title" value={title} onChange={(event) => setTitle(event.target.value)} /></label></div>
            <label className="mt-4 grid gap-1.5 text-sm font-medium">Introduction<textarea className={`${input} min-h-28`} maxLength={2000} placeholder="Explain what this feedback is for" value={introduction} onChange={(event) => setIntroduction(event.target.value)} /></label>
            <label className="mt-4 flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={questions.some((question) => question.id === "identity")} onChange={(event) => setIdentityQuestion(event.target.checked)} />{language === "de" ? "Name oder Kontaktdaten abfragen" : "Include name or contact details"}</label>
            <FeedbackQuestionEditor questions={questions} language={language} onChange={setQuestions} />
            {unsaved ? <p className="mt-4 text-sm text-warning" role="status">Unsaved changes</p> : null}<button className={cn(primaryButton, "mt-5 w-full")} disabled={busy}>Save form</button>
          </form>
          <section id="feedback-responses" className={activePanel === "responses" ? "hidden lg:block" : "hidden"}><h2 className="text-lg font-semibold">Responses</h2><div className="mt-3 grid gap-2">{submissions.length ? submissions.map((submission) => <SubmissionLink key={submission.id} submission={submission} />) : <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">No responses yet.</p>}</div></section>
        </div>
        <aside className="grid gap-4 self-start">
          <section className="hidden rounded-xl border bg-card p-4 lg:block" aria-label="Live preview"><div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">Preview</h2><span className="text-xs text-muted-foreground">What people see</span></div><div className="mx-auto mt-3 max-w-xs rounded-[1.5rem] border bg-background p-4"><h3 className="text-sm font-semibold">{title || "Untitled form"}</h3><p className="mt-2 line-clamp-3 text-xs text-muted-foreground">{introduction || "Add an introduction to explain this form."}</p>{questions.filter((question) => question.id !== "identity").slice(0, 2).map((question) => <div key={question.id} className="mt-4 border-t pt-3"><strong className="text-xs">{question.prompt || "Untitled question"}</strong><div className="mt-2 text-xs text-muted-foreground">{question.kind === "choice" ? question.options?.slice(0, 3).map((option) => <div key={option} className="mt-1 rounded border px-2 py-1">○ {option}</div>) : <div className="h-9 rounded border" />}</div></div>)}<div className="mt-4 rounded-md bg-primary px-3 py-2 text-center text-xs text-primary-foreground">Send feedback</div></div></section>
          <button className="rounded-2xl border bg-card/80 p-5 text-left font-semibold lg:hidden" type="button" aria-expanded={mobileToolsOpen} aria-controls="feedback-more-tools" onClick={() => setMobileToolsOpen((open) => !open)}>More tools <span className="mt-1 block text-xs font-normal text-muted-foreground">Link settings, schema, export, and deletion</span></button>
          <div id="feedback-more-tools" className={`${mobileToolsOpen ? "grid" : "hidden"} gap-4 lg:grid`}>
          <details className={`${card} p-5`} open><summary className="cursor-pointer font-semibold">Schema prompt <span className="ml-2 rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">Version 2</span></summary><p className="mt-3 text-sm text-muted-foreground">The prompt collects the form topic, audience, goals, constraints, language, and tone before generating it.</p><div className="mt-3 rounded-xl border border-emerald-500/20 bg-background/70 p-3 font-mono text-xs leading-5 text-positive">Ask before writing JSON:<br />language · topic · audience · goals · constraints · tone</div><div className="mt-3 grid grid-cols-2 gap-2"><button className={button} type="button" onClick={() => copySchema("json")}>Copy JSON</button><button className={primaryButton} type="button" onClick={() => copySchema("prompt")}>Copy prompt</button></div><textarea className={`${input} mt-3 min-h-48 font-mono text-xs`} placeholder="Paste Feedback schema JSON here" value={schemaText} onChange={(event) => setSchemaText(event.target.value)} /><button className={cn(button, "mt-2 w-full")} type="button" disabled={!schemaText.trim()} onClick={applySchema}>Apply pasted JSON</button>{schemaNotice ? <p className="mt-2 text-xs text-muted-foreground" role="status">{schemaNotice}</p> : null}</details>
          <section className={`${card} p-5`}><h2 className="font-semibold">Public link</h2><p className="mt-1 break-all text-xs text-muted-foreground">{publicUrl}</p><div className="mt-3 grid grid-cols-2 gap-2"><button className={button} type="button" onClick={() => void copyFeedbackText(publicUrl, "Link copied")}>Copy link</button><button className={button} type="button" onClick={() => setPreviewOpen(true)}>Preview form</button></div><div className="mt-2 grid grid-cols-2 gap-2"><button className={button} disabled={busy} onClick={() => run(() => setFeedbackFormStatus({ data: { formId: form.id, status: form.status === "active" ? "closed" : "active" } }))}>{form.status === "active" ? "Close" : "Activate"}</button><button className={button} disabled={busy} onClick={() => setConfirmAction("rotate")}>Rotate link</button></div><a className={cn(button, "mt-2 w-full")} href={`/api/feedback/forms/${form.id}/export`}>Export CSV</a></section>
          <section className="rounded-2xl border border-destructive/35 p-5"><h2 className="font-semibold text-destructive">Delete form</h2><p className="mt-1 text-sm text-muted-foreground">This permanently deletes every response.</p><button className={cn(dangerButton, "mt-3 w-full")} disabled={busy} onClick={() => setConfirmAction("delete")}>Delete permanently</button></section>
          </div>
        </aside>
      </div>
      <ConfirmAction open={confirmAction !== undefined} onOpenChange={(open) => { if (!open) setConfirmAction(undefined); }} title={confirmAction === "rotate" ? "Rotate this link?" : `Delete ${form.title || "this form"}?`} description={confirmAction === "rotate" ? "The current public link will stop working. Share the new link with respondents." : `This permanently deletes the form and all ${form.responseCount} responses. This cannot be undone.`} action={confirmAction === "rotate" ? "Rotate link" : "Delete form"} onConfirm={() => { if (confirmAction === "rotate") void run(() => rotateFeedbackToken({ data: { formId: form.id } })); else void remove(); }} />
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}><DialogContent className="max-h-[90vh] w-[min(760px,calc(100vw_-_2rem))] overflow-y-auto"><DialogHeader><DialogTitle>Form preview</DialogTitle><DialogDescription>Shows your current editor changes. Preview answers are never submitted.</DialogDescription></DialogHeader><PublicFeedbackPage form={localizeFeedbackForm({ ...form, ...editableContent })} submitted={false} preview /></DialogContent></Dialog>
    </main>
  </>;
}

export function FeedbackResponsePage({ submission }: { submission: FeedbackSubmission }) {
  const router = useRouter(); const navigate = useNavigate(); const [busy, setBusy] = useState(false); const [error, setError] = useState<string>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  async function update(reviewState: FeedbackReviewState, followUpState: FeedbackFollowUpState) { setBusy(true); setError(undefined); try { await updateFeedbackSubmission({ data: { submissionId: submission.id, reviewState, followUpState } }); await router.invalidate(); } catch (caught) { setError(message(caught)); } finally { setBusy(false); } }
  async function remove() { setBusy(true); try { await deleteFeedbackSubmission({ data: { submissionId: submission.id } }); await navigate({ to: "/feedback/forms/$formId", params: { formId: submission.formId } }); } catch (caught) { setError(message(caught)); setBusy(false); } }
  return <><AppShell product="Forms" icon={favicons.feedback} accent="rose" /><main id="main" className="mx-auto w-[min(780px,calc(100%_-_2rem))] pb-20 pt-8"><Link to="/feedback/forms/$formId" params={{ formId: submission.formId }} className="text-sm text-muted-foreground hover:text-foreground">Back to {submission.formTitle}</Link><div className="mt-5 flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-3xl font-semibold">{submission.answers.identity || "Anonymous response"}</h1><time className="mt-2 block text-sm text-muted-foreground">{formatDateTime(submission.submittedAt)}</time></div><span className="rounded-full border px-3 py-1 text-sm capitalize">{submission.reviewState}</span></div><div className="mt-8 grid gap-5">{submission.questionSnapshot.map((question) => <section key={question.id} className="rounded-xl border bg-card p-5"><h2 className="text-sm font-semibold text-muted-foreground">{question.prompt}</h2><p className="mt-2 whitespace-pre-wrap">{displayAnswer(question, submission.answers[question.id]) || <span className="text-muted-foreground">No answer</span>}</p>{question.kind === "choice" && submission.answers[feedbackChoiceDetailsKey(question.id)] ? <div className="mt-4 border-t pt-4"><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Additional context</h3><p className="mt-2 whitespace-pre-wrap">{submission.answers[feedbackChoiceDetailsKey(question.id)]}</p></div> : null}</section>)}</div>{error ? <p className="mt-5 text-sm text-destructive">{error}</p> : null}<div className="mt-6 flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={() => update("reviewed", submission.followUpState)}>Mark reviewed</button><button className={button} disabled={busy} onClick={() => update("archived", submission.followUpState)}>Archive</button>{submission.followUpState !== "none" ? <button className={button} disabled={busy} onClick={() => update(submission.reviewState, submission.followUpState === "done" ? "wanted" : "done")}>{submission.followUpState === "done" ? "Reopen follow-up" : "Follow-up done"}</button> : null}<button className={dangerButton} disabled={busy} onClick={() => setConfirmOpen(true)}>Delete permanently</button></div><ConfirmAction open={confirmOpen} onOpenChange={setConfirmOpen} title="Delete this response?" description="This response will be permanently deleted. This cannot be undone." action="Delete response" onConfirm={() => void remove()} /></main></>;
}

function ConfirmAction({ open, onOpenChange, title, description, action, onConfirm }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description: string; action: string; onConfirm: () => void }) {
  return <AlertDialog open={open} onOpenChange={onOpenChange}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { onOpenChange(false); onConfirm(); }}>{action}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>;
}

function message(error: unknown) { return error instanceof Error ? error.message : "The feedback action failed."; }
function identityQuestion(language: FeedbackLanguage): FeedbackQuestion { return { id: "identity", kind: "short_text", prompt: language === "de" ? "Dein Name oder deine Kontaktdaten" : "Your name or contact details" }; }
function displayAnswer(question: FeedbackQuestion, answer: string | undefined) { if (!answer || question.kind !== "choice") return answer; const index = question.options?.indexOf(answer) ?? -1; return index >= 0 ? question.optionLabels?.[index] ?? answer : answer; }
function SubmissionLink({ submission }: { submission: FeedbackSubmission }) { return <Link to="/feedback/responses/$submissionId" params={{ submissionId: submission.id }} className="rounded-xl border bg-card/80 p-4 transition-colors hover:bg-accent"><div className="flex justify-between gap-4"><span className="font-medium">{submission.answers.identity || "Anonymous response"}</span><time className="shrink-0 text-xs text-muted-foreground">{formatDateTime(submission.submittedAt)}</time></div><p className="mt-1 text-sm text-muted-foreground">{submission.answers.comfort ? `${submission.answers.comfort} · ` : null}{submission.reviewState}</p></Link>; }
