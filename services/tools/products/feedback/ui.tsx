"use client";
import { displayFeedbackAnswer } from "./answer-display.js";

import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Check, ChevronLeft, Copy, Flag, Plus, Trash2 } from "lucide-react";
import { AppShell } from "../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { Button } from "../../platform/ui/components/ui/button.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../platform/ui/components/ui/dropdown-menu.js";
import { NativeSelect } from "../../platform/ui/components/ui/native-select.js";
import { favicons } from "../../platform/ui/favicons.js";
import { LocalTimestamp } from "../../platform/ui/components/local-time.js";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { toggleVisibleAll, toggleVisibleRange } from "../../platform/ui/lib/range-selection.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { useResponsePages } from "./response-pages.js";
import { feedbackChoiceDetailsKey, type SubmissionPage, type FeedbackFollowUpState, type FeedbackForm, type FeedbackLanguage, type FeedbackReviewState, type FeedbackSubmission, type PersonalFeedbackForm } from "./domain.js";
import { createFeedbackForm, deleteFeedbackForm, deleteFeedbackSubmission, duplicateFeedbackForm, updateFeedbackSubmission } from "./server-functions.js";
import { ConfirmAction, StatusBadge, editableTarget, message, responderName, responseSnippet, untitled } from "./ui-parts.js";

const touchButtonHeight = "max-sm:h-11";
/** Only what was pressed. The page can be out of date about the other one. */
type ResponseChange = Readonly<{ reviewState: FeedbackReviewState } | { followUpState: FeedbackFollowUpState }>;
const reviewLabel: Record<FeedbackReviewState, string> = { unread: "Unread", reviewed: "Reviewed", archived: "Archived" };

/** `change` events carry no `shiftKey`, so the input listens for `click` to support Shift range selection. */
function RowCheckbox({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: (shiftKey: boolean) => void }) {
  return <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-accent">
    <input type="checkbox" className="size-4.5 cursor-pointer accent-primary" aria-label={label} checked={checked} readOnly onClick={(event) => onToggle(event.shiftKey)} />
  </label>;
}

function useDeleteShortcut(enabled: boolean, open: () => void) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Delete" && enabled && !editableTarget(event.target)) { event.preventDefault(); open(); } };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, open]);
}

function SelectionBar({ count, children, onClear }: { count: number; children: ReactNode; onClear: () => void }) {
  return <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm" role="region" aria-label="Selection">
    <strong className="mr-1">{count} selected</strong>{children}<Button variant="ghost" className={cn("ml-auto", touchButtonHeight)} onClick={onClear}>Clear</Button>
  </div>;
}

type InboxFilter = "unread" | "follow-up" | "all" | "archived";

export function FeedbackInbox({ forms: initialForms, ...page }: { forms: readonly FeedbackForm[] } & SubmissionPage) {
  const [forms, setForms] = useState(initialForms);
  useEffect(() => setForms(initialForms), [initialForms]);
  const { responses, setPage, loadMore } = useResponsePages(page);
  const [filter, setFilter] = useState<InboxFilter>("unread");
  const [formId, setFormId] = useState("");
  const [activeId, setActiveId] = useState<string | undefined>(responses.find((submission) => submission.reviewState === "unread")?.id ?? responses[0]?.id);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [reading, setReading] = useState(false);
  const unread = forms.reduce((sum, form) => sum + form.unreadCount, 0);
  const formsWithUnread = forms.filter((form) => form.unreadCount > 0).length;
  const followUp = responses.filter((submission) => submission.followUpState === "wanted" && submission.reviewState !== "archived").length;
  const visible = responses.filter((submission) => (!formId || submission.formId === formId) && (filter === "all" ? submission.reviewState !== "archived" : filter === "unread" ? submission.reviewState === "unread" : filter === "follow-up" ? submission.followUpState === "wanted" && submission.reviewState !== "archived" : submission.reviewState === "archived"));
  const selectedVisible = visible.filter((submission) => selectedIds.has(submission.id));
  const active = visible.find((submission) => submission.id === activeId) ?? visible[0];
  useEffect(() => { setSelectedIds(new Set()); setAnchor(undefined); }, [filter, formId]);
  useDeleteShortcut(selectedVisible.length > 0 && !busy && !confirmOpen, () => setConfirmOpen(true));
  function toggle(id: string, shiftKey: boolean) {
    setSelectedIds((current) => toggleVisibleRange(current, visible.map((submission) => submission.id), anchor, id, shiftKey));
    if (!shiftKey) setAnchor(id);
  }
  function removeUnread(submission: FeedbackSubmission) {
    if (submission.reviewState !== "unread") return;
    setForms(current => current.map(form => form.id === submission.formId ? { ...form, unreadCount: form.unreadCount - 1 } : form));
  }
  async function update(submission: FeedbackSubmission, change: ResponseChange) {
    setBusy(true); setError(undefined);
    try {
      const saved = await updateFeedbackSubmission({ data: { submissionId: submission.id, ...change } });
      if (!saved) throw new Error("This response no longer exists.");
      setPage(current => ({ ...current, submissions: current.submissions.map(item => item.id === submission.id ? { ...item, reviewState: saved.reviewState, followUpState: saved.followUpState } : item) }));
      if (saved.reviewState !== "unread") removeUnread(submission);
    } catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  }
  async function removeSelected() {
    const ids = selectedVisible;
    if (!ids.length || busy) return;
    setBusy(true); setError(undefined);
    const deleted: string[] = [];
    try {
      for (const submission of ids) {
        await deleteFeedbackSubmission({ data: { submissionId: submission.id } });
        deleted.push(submission.id);
        removeUnread(submission);
      }
    } catch (caught) { setError(`${deleted.length} deleted. ${message(caught)}`); }
    finally { setPage(current => ({ ...current, submissions: current.submissions.filter(item => !deleted.includes(item.id)) })); setSelectedIds(new Set()); setBusy(false); }
  }
  const filters: readonly (readonly [InboxFilter, string, number?])[] = [["unread", "Unread", unread], ["follow-up", "Follow-up", loadMore ? undefined : followUp], ["all", "All"], ["archived", "Archived"]];
  const allSelected = visible.length > 0 && visible.every((submission) => selectedIds.has(submission.id));

  return <>
    <AppShell product="Forms" icon={favicons.feedback} accent="rose" />
    <main id="main" className="tools-page">
      <PageHeader title="Inbox" facts={unread ? `${unread} unread in ${formsWithUnread} ${formsWithUnread === 1 ? "form" : "forms"}` : "You are all caught up"} actions={forms.length > 1 ? <NativeSelect className="w-48" aria-label="Show responses from" value={formId} onChange={(event) => setFormId(event.target.value)}><option value="">All forms</option>{forms.map((form) => <option key={form.id} value={form.id}>{untitled(form)}</option>)}</NativeSelect> : null} />
      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Response filters">
        {filters.map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => { setFilter(value); setReading(false); }}
          className={cn("inline-flex h-10 items-center gap-1.5 rounded-full border px-4 text-sm transition-colors sm:h-9", filter === value ? "border-primary bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
          {label}{count !== undefined ? <span className="tabular-nums text-muted-foreground">{count}</span> : null}
        </button>)}
      </div>
      {error ? <p className="mb-3 text-sm text-destructive" role="alert">{error}</p> : null}
      {selectedVisible.length ? <SelectionBar count={selectedVisible.length} onClear={() => setSelectedIds(new Set())}><Button variant="destructive-subtle" className={touchButtonHeight} disabled={busy} onClick={() => setConfirmOpen(true)}><Trash2 />Delete selected…</Button></SelectionBar> : null}
      <section className="grid min-h-[27rem] overflow-hidden rounded-xl border bg-card lg:grid-cols-[minmax(18rem,24rem)_minmax(0,1fr)]" aria-label="Response inbox">
        <div className={cn("min-w-0 lg:max-h-[70vh] lg:overflow-y-auto lg:border-r", reading ? "hidden lg:block" : "block")}>
          {visible.length ? <>
            <div className="flex items-center gap-1 border-b px-1 py-0.5 text-sm text-muted-foreground"><RowCheckbox label="Select all visible responses" checked={allSelected} onToggle={() => setSelectedIds((current) => toggleVisibleAll(current, visible.map((submission) => submission.id)))} />{visible.length} {visible.length === 1 ? "response" : "responses"}</div>
            <ul>{visible.map((submission) => {
              const current = active?.id === submission.id;
              const isUnread = submission.reviewState === "unread";
              return <li key={submission.id} className={cn("flex items-stretch border-b last:border-b-0", current && "bg-accent/70")}>
                <div className="flex items-start px-1 pt-1.5"><RowCheckbox label={`Select response from ${responderName(submission)}`} checked={selectedIds.has(submission.id)} onToggle={(shiftKey) => toggle(submission.id, shiftKey)} /></div>
                <button type="button" className="min-w-0 flex-1 py-3 pr-4 text-left focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50" aria-current={current ? "true" : undefined}
                  onClick={(event) => { if (event.shiftKey || event.ctrlKey || event.metaKey) toggle(submission.id, event.shiftKey); else { setActiveId(submission.id); setReading(true); } }}>
                  <span className="flex items-center gap-2">
                    {isUnread ? <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" /> : null}
                    <span className={cn("truncate text-sm", isUnread ? "font-semibold" : "font-medium")}>{responderName(submission)}</span>
                    {submission.followUpState === "wanted" ? <Flag className="size-3.5 shrink-0 text-warning" aria-label="Follow-up wanted" /> : null}
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground"><LocalTimestamp value={submission.submittedAt} fallback={formatDateTime(submission.submittedAt)} /></span>
                  </span>
                  <span className="mt-1 block truncate text-sm text-muted-foreground">{responseSnippet(submission)}</span>
                  {formId ? null : <span className="mt-0.5 block truncate text-xs text-muted-foreground">{submission.formTitle || "Untitled form"}</span>}
                </button>
              </li>;
            })}</ul>
          </> : <p className="p-8 text-center text-sm text-muted-foreground">{loadMore ? "No matching responses loaded yet." : filter === "unread" ? "No unread responses. Switch to All to see earlier ones." : "No responses in this view."}</p>}
          {loadMore}
        </div>
        <div className={cn("min-w-0 p-4 sm:p-5", reading ? "block" : "hidden lg:block")}>
          {reading ? <Button variant="ghost" className="-ml-2 mb-3 h-11 lg:hidden" onClick={() => setReading(false)}><ChevronLeft />All responses</Button> : null}
          {active ? <>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0"><h2 className="text-lg font-semibold">{responderName(active)}</h2><p className="text-sm text-muted-foreground">{active.formTitle || "Untitled form"} · <LocalTimestamp value={active.submittedAt} fallback={formatDateTime(active.submittedAt)} /></p></div>
              <span className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground">{reviewLabel[active.reviewState]}</span>
            </div>
            <Answers submission={active} />
            <div className="mt-5 flex flex-wrap gap-2">
              {active.reviewState === "unread" ? <Button variant="outline" className={touchButtonHeight} disabled={busy} onClick={() => void update(active, { reviewState: "reviewed" })}><Check />Mark reviewed</Button> : null}
              {active.followUpState !== "none" ? <Button variant="outline" className={touchButtonHeight} disabled={busy} onClick={() => void update(active, { followUpState: active.followUpState === "done" ? "wanted" : "done" })}>{active.followUpState === "done" ? "Reopen follow-up" : "Follow-up done"}</Button> : null}
              <Button variant="ghost" className={touchButtonHeight} disabled={busy} onClick={() => void update(active, { reviewState: active.reviewState === "archived" ? "reviewed" : "archived" })}>{active.reviewState === "archived" ? <><ArchiveRestore />Unarchive</> : <><Archive />Archive</>}</Button>
              <Link to="/feedback/responses/$submissionId" params={{ submissionId: active.id }} className={cn("ml-auto inline-flex h-9 items-center rounded-lg px-3 text-sm text-muted-foreground hover:bg-accent hover:text-foreground", touchButtonHeight)}>Open full page</Link>
            </div>
          </> : <p className="text-sm text-muted-foreground">Select a response to read it.</p>}
        </div>
      </section>
      <p className="mt-2 text-xs text-muted-foreground">Newest responses first; load older ones at the end of the list. Responses are encrypted at rest.</p>
      <ConfirmAction open={confirmOpen} onOpenChange={setConfirmOpen} title={`Delete ${selectedVisible.length} selected ${selectedVisible.length === 1 ? "response" : "responses"}?`} description="The selected responses will be permanently deleted. This cannot be undone." action="Delete responses" onConfirm={() => void removeSelected()} />
    </main>
  </>;
}

function Answers({ submission, large = false }: { submission: FeedbackSubmission; large?: boolean }) {
  const questions = submission.questionSnapshot.filter((question) => question.id !== "identity");
  if (!questions.length) return <p className="mt-4 text-sm text-muted-foreground">This response has no answers.</p>;
  return <dl className={cn("mt-4 grid", large ? "gap-3" : "divide-y")}>{questions.map((question) => {
    const details = question.kind === "choice" ? submission.answers[feedbackChoiceDetailsKey(question.id)] : undefined;
    const answer = displayFeedbackAnswer(question, submission.answers[question.id]);
    return <div key={question.id} className={large ? "rounded-xl border bg-card p-4 sm:p-5" : "py-3"}>
      <dt className="text-sm text-muted-foreground">{question.prompt}</dt>
      <dd className={cn("mt-1 whitespace-pre-wrap", large ? "text-base" : "text-sm")}>{answer || <span className="text-muted-foreground">No answer</span>}</dd>
      {details ? <dd className="mt-2 whitespace-pre-wrap border-l-2 pl-3 text-sm text-muted-foreground"><span className="block text-xs font-medium">Explanation</span>{details}</dd> : null}
    </div>;
  })}</dl>;
}

export function FeedbackHome({ forms }: { forms: readonly PersonalFeedbackForm[] }) {
  const router = useRouter();
  const navigate = useNavigate();
  const [items, setItems] = useState(forms);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => setItems(forms), [forms]);
  const deletable = items.filter((form) => selectedIds.has(form.id) && form.access === "owner");
  useDeleteShortcut(deletable.length > 0 && !busy && !confirmOpen, () => setConfirmOpen(true));
  async function openNew(action: () => Promise<{ id: string }>) {
    setBusy(true); setError(undefined);
    try { const form = await action(); await navigate({ to: "/feedback/forms/$formId", params: { formId: form.id } }); } catch (caught) { setError(message(caught)); } finally { setBusy(false); }
  }
  const create = (language: FeedbackLanguage) => void openNew(() => createFeedbackForm({ data: { language } }));
  function toggle(id: string, shiftKey: boolean) {
    setSelectedIds((current) => toggleVisibleRange(current, items.map((form) => form.id), anchor, id, shiftKey));
    if (!shiftKey) setAnchor(id);
  }
  async function removeSelected() {
    const selected = deletable;
    if (!selected.length || busy) return;
    setBusy(true); setError(undefined);
    const deleted: string[] = [];
    try {
      for (const form of selected) { await deleteFeedbackForm({ data: { formId: form.id } }); deleted.push(form.id); }
      void router.invalidate();
    } catch (caught) { setError(`${deleted.length} deleted. ${message(caught)}`); }
    finally { setItems((current) => current.filter((form) => !deleted.includes(form.id))); setSelectedIds(new Set()); setBusy(false); }
  }
  const openCount = items.filter((form) => form.status === "active").length;

  return <>
    <AppShell product="Forms" icon={favicons.feedback} accent="rose" />
    <main id="main" className="tools-page">
      <PageHeader title="All forms" facts={`${items.length} ${items.length === 1 ? "form" : "forms"} · ${openCount} open`} actions={<DropdownMenu>
        <DropdownMenuTrigger render={<Button disabled={busy} className={touchButtonHeight} />}><Plus data-icon="inline-start" />New form</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48"><DropdownMenuItem className="min-h-10" onClick={() => create("en")}>English form</DropdownMenuItem><DropdownMenuItem className="min-h-10" onClick={() => create("de")}>German form</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>} />
      {error ? <p className="mb-3 text-sm text-destructive" role="alert">{error}</p> : null}
      {selectedIds.size ? <SelectionBar count={selectedIds.size} onClear={() => setSelectedIds(new Set())}>
        {selectedIds.size === 1 ? <Button variant="outline" className={touchButtonHeight} disabled={busy} onClick={() => void openNew(() => duplicateFeedbackForm({ data: { formId: [...selectedIds][0]! } }))}><Copy />Duplicate</Button> : null}
        <Button variant="destructive-subtle" className={touchButtonHeight} disabled={busy || !deletable.length} title={deletable.length < selectedIds.size ? "Only the person who created a form can delete it." : undefined} onClick={() => setConfirmOpen(true)}><Trash2 />Delete selected…</Button>
      </SelectionBar> : null}
      {items.length ? <section className="overflow-hidden rounded-xl border bg-card" aria-label="Forms">
        <div className="flex items-center gap-1 border-b px-1 py-0.5 text-sm text-muted-foreground"><RowCheckbox label="Select all forms" checked={items.every((form) => selectedIds.has(form.id))} onToggle={() => setSelectedIds((current) => toggleVisibleAll(current, items.map((form) => form.id)))} />Select all</div>
        <ul className="divide-y">{items.map((form) => <li key={form.id} className={cn("flex items-stretch", selectedIds.has(form.id) && "bg-accent/50")}>
          <div className="flex items-center px-1"><RowCheckbox label={`Select ${untitled(form)}`} checked={selectedIds.has(form.id)} onToggle={(shiftKey) => toggle(form.id, shiftKey)} /></div>
          <Link to="/feedback/forms/$formId" params={{ formId: form.id }} preload="intent" className="flex min-h-16 min-w-0 flex-1 items-center gap-4 py-3 pr-4 transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{untitled(form)}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{form.language === "de" ? "German" : "English"} · {form.questions.length} {form.questions.length === 1 ? "question" : "questions"}{form.access === "shared" ? " · Shared with you" : form.sharedWith.length ? ` · Shared with ${form.sharedWith.length}` : ""}<span className="hidden lg:inline"> · Updated <LocalTimestamp value={form.updatedAt} fallback={formatDateTime(form.updatedAt)} /></span></span>
              <span className="mt-0.5 block text-xs text-muted-foreground sm:hidden">{form.responseCount} {form.responseCount === 1 ? "response" : "responses"}{form.unreadCount ? <span className="font-medium text-primary"> · {form.unreadCount} new</span> : null}</span>
            </span>
            <span className="hidden shrink-0 text-right text-sm tabular-nums sm:block">{form.responseCount} {form.responseCount === 1 ? "response" : "responses"}{form.unreadCount ? <span className="block text-xs font-medium text-primary">{form.unreadCount} new</span> : null}</span>
            <StatusBadge status={form.status} />
          </Link>
        </li>)}</ul>
      </section> : <section className="grid justify-items-center gap-3 rounded-xl border border-dashed p-10 text-center" aria-label="Forms">
        <h2 className="font-semibold">No forms yet</h2>
        <p className="max-w-sm text-sm text-muted-foreground">A form collects private feedback through a public link. Responses arrive in your inbox.</p>
        <div className="flex flex-wrap justify-center gap-2"><Button className={touchButtonHeight} disabled={busy} onClick={() => create("en")}>New English form</Button><Button variant="outline" className={touchButtonHeight} disabled={busy} onClick={() => create("de")}>New German form</Button></div>
      </section>}
      <ConfirmAction open={confirmOpen} onOpenChange={setConfirmOpen} title={`Delete ${deletable.length} selected ${deletable.length === 1 ? "form" : "forms"}?`} description={`The forms and their ${deletable.reduce((sum, form) => sum + form.responseCount, 0)} responses will be permanently deleted for everyone they are shared with. This cannot be undone.${deletable.length < selectedIds.size ? " Forms shared with you stay, because only their creator can delete them." : ""}`} action="Delete forms" onConfirm={() => void removeSelected()} />
    </main>
  </>;
}

export function FeedbackResponsePage({ submission }: { submission: FeedbackSubmission }) {
  const router = useRouter();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  async function update(change: ResponseChange) {
    setBusy(true); setError(undefined);
    try { await updateFeedbackSubmission({ data: { submissionId: submission.id, ...change } }); await router.invalidate(); } catch (caught) { setError(message(caught)); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true);
    try { await deleteFeedbackSubmission({ data: { submissionId: submission.id } }); await navigate({ to: "/feedback/forms/$formId", params: { formId: submission.formId } }); } catch (caught) { setError(message(caught)); setBusy(false); }
  }
  return <>
    <AppShell product="Forms" icon={favicons.feedback} accent="rose" />
    <main id="main" className="tools-page max-w-3xl">
      <PageHeader parent={{ label: submission.formTitle || "Untitled form", to: `/feedback/forms/${submission.formId}` }} title={responderName(submission)}
        facts={<><LocalTimestamp value={submission.submittedAt} fallback={formatDateTime(submission.submittedAt)} /> · {reviewLabel[submission.reviewState]}{submission.followUpState === "wanted" ? " · Follow-up wanted" : ""}</>} />
      <Answers submission={submission} large />
      {error ? <p className="mt-5 text-sm text-destructive" role="alert">{error}</p> : null}
      <div className="mt-6 flex flex-wrap gap-2">
        {submission.reviewState === "unread" ? <Button variant="outline" className={touchButtonHeight} disabled={busy} onClick={() => void update({ reviewState: "reviewed" })}><Check />Mark reviewed</Button> : null}
        {submission.followUpState !== "none" ? <Button variant="outline" className={touchButtonHeight} disabled={busy} onClick={() => void update({ followUpState: submission.followUpState === "done" ? "wanted" : "done" })}>{submission.followUpState === "done" ? "Reopen follow-up" : "Follow-up done"}</Button> : null}
        <Button variant="outline" className={touchButtonHeight} disabled={busy} onClick={() => void update({ reviewState: submission.reviewState === "archived" ? "reviewed" : "archived" })}>{submission.reviewState === "archived" ? "Unarchive" : "Archive"}</Button>
        <Button variant="destructive-outline" className={cn("sm:ml-auto", touchButtonHeight)} disabled={busy} onClick={() => setConfirmOpen(true)}>Delete permanently</Button>
      </div>
      <ConfirmAction open={confirmOpen} onOpenChange={setConfirmOpen} title="Delete this response?" description="This response will be permanently deleted. This cannot be undone." action="Delete response" onConfirm={() => void remove()} />
    </main>
  </>;
}
