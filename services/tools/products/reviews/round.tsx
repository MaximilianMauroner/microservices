import { useRouter } from "@tanstack/react-router";
import { CheckIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../platform/ui/components/ui/alert-dialog.js";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { Badge } from "../../platform/ui/components/ui/badge.js";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Checkbox } from "../../platform/ui/components/ui/checkbox.js";
import { Textarea } from "../../platform/ui/components/ui/textarea.js";
import { toast } from "../../platform/ui/components/ui/toast.js";
import { safeErrorMessage } from "../../platform/ui/lib/error-message.js";
import { useRefresh } from "../../platform/ui/lib/use-refresh.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { DocumentReview } from "./document.js";
import { OrderReview } from "./order.js";
import { Comparison, GoAhead, OwnPictures, pictureAddress, PICTURE_TYPES, PictureReview } from "./pictures.js";
import { answerLabel, hasAnswer as isAnswered, withChange, NEEDS_CONTEXT, NO_PROJECT, NONE_OF_THESE, sendProblems, type ReviewAnswer, type ReviewHistory, type ReviewItem, type ReviewRound } from "./domain.js";
import { scrollBehavior } from "../../platform/ui/lib/scroll-motion.js";
import { AnswerBar, RoundOutcome } from "./status.js";
import { addReviewPicture, markReviewRead, postponeReview, saveReviewDraft, sendReview, settleReview } from "./server-functions.js";

const EMPTY: ReviewAnswer = { picks: [], comment: "" };
const COMMENT_SAVE_DELAY_MS = 600;
/** While the agent has the answers, its report shows up without a reload. */
const REFRESH_MS = 10_000;

/** Shorter rounds are quicker to answer as a list. */
const ONE_BY_ONE_FROM = 4;

type Answers = Readonly<Record<string, ReviewAnswer>>;

/** One round. Answers save as drafts while Max works, and the agent sees nothing until they are sent. */
export function ReviewRoundPage({ round, history }: { round: ReviewRound; history: ReviewHistory }) {
  const router = useRouter();
  const editable = round.state === "open";
  const [answers, setAnswers] = useState<Answers>(() => Object.fromEntries(round.items.flatMap((item) => item.answer ? [[item.id, item.answer]] : [])));
  const [note, setNote] = useState(round.note);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [confirming, setConfirming] = useState<"send" | "settle">();
  const [busy, setBusy] = useState(false);
  const drafts = useDrafts(round.id);
  const [uploading, setUploading] = useState<string>();
  const [single, setSingle] = useState(false);
  const [at, setAt] = useState(0);
  const shown = single ? round.items.slice(at, at + 1) : round.items;
  /** An upload takes a while, so it adds to the answer as it is afterwards. */
  const latest = useRef(answers);
  useEffect(() => { latest.current = answers; }, [answers]);

  const unanswered = round.items.filter((item) => !isAnswered(answers[item.id]));
  const left = unanswered.length, answered = round.items.length - left;

  useRefresh(() => { if (round.state === "sent" || round.state === "delivered") void router.invalidate(); }, REFRESH_MS);

  useEffect(() => { if (round.unread) markReviewRead({ data: { roundId: round.id } }).catch(() => undefined); }, [round.id, round.unread]);

  function goTo(item: ReviewItem) {
    if (single) setAt(round.items.indexOf(item));
    requestAnimationFrame(() => {
      const card = document.getElementById(`item-${item.id}`);
      card?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
      card?.focus({ preventScroll: true });
    });
  }

  /** On a selected item, the part that changed also goes to the other selected items. What Max wrote on those stays. */
  function change(item: ReviewItem, answer: ReviewAnswer, delay = 0) {
    const targets = selected.has(item.id) ? round.items.filter((other) => selected.has(other.id) && canShareAnswer(item, other)) : [item];
    const updates = targets.map((target) => [target.id, target.id === item.id ? answer : withChange(answers[target.id] ?? EMPTY, answers[item.id] ?? EMPTY, answer)] as const);
    setAnswers((current) => ({ ...current, ...Object.fromEntries(updates) }));
    setProblems((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !targets.some((target) => target.id === id))));
    for (const [id, update] of updates) drafts.save(id, update, delay);
  }

  /** One at a time, a clear verdict moves on by itself. Change stays, because it needs a comment. */
  function advance(item: ReviewItem, answer: ReviewAnswer) {
    if (single && item.type === "rate" && ["keep", "drop"].includes(answer.picks[0] ?? "") && answer.picks[0] !== answers[item.id]?.picks[0]) setAt((current) => Math.min(current + 1, round.items.length));
  }

  async function addPictures(item: ReviewItem, files: readonly File[]) {
    setUploading(item.id);
    try {
      for (const file of files) {
        const form = new FormData();
        form.set("roundId", round.id); form.set("itemId", item.id); form.set("file", file);
        const { id } = await addReviewPicture({ data: form });
        const answer = latest.current[item.id] ?? EMPTY, next = { ...answer, pictures: [...answer.pictures ?? [], id] };
        latest.current = { ...latest.current, [item.id]: next };
        setAnswers((current) => ({ ...current, [item.id]: next }));
        drafts.save(item.id, next, 0);
      }
    } catch (error) { toast.add({ title: "The screenshot was not added", description: safeErrorMessage(error, "Use a PNG, JPEG, WebP or GIF up to 10 MB."), type: "error" }); }
    finally { setUploading(undefined); }
  }

  function requestSend() {
    const found = sendProblems(round.items.map((item) => ({ id: item.id, ...(answers[item.id] ? { answer: { ...answers[item.id]!, comment: answers[item.id]!.comment.trim() } } : {}) })));
    setProblems(found);
    const first = round.items.find((item) => found[item.id]);
    if (first) { setSingle(false); requestAnimationFrame(() => document.getElementById(`comment-${first.id}`)?.focus()); return; }
    if (left) setConfirming("send"); else void send();
  }

  async function run(action: () => Promise<unknown>, failure: string) {
    setBusy(true);
    try { await action(); await router.invalidate(); }
    catch (error) { toast.add({ title: failure, description: safeErrorMessage(error, "Check your connection and try again."), type: "error" }); }
    finally { setBusy(false); }
  }

  const send = () => run(async () => {
    await drafts.flush();
    const { next } = await sendReview({ data: { roundId: round.id, note } });
    toast.add({ title: "Answers sent", description: next ? `Next: ${next.title}` : "They go to the thread that asked.", type: "success" });
    if (next) await router.navigate({ to: "/reviews/$roundId", params: { roundId: next.id } });
  }, "The answers were not sent");

  const postpone = () => run(async () => {
    await drafts.flush();
    const { next } = await postponeReview({ data: { roundId: round.id, note, later: true } });
    toast.add({ title: "Moved to Later", description: next ? `Next: ${next.title}` : "Nothing else is waiting for you.", type: "success" });
    await (next ? router.navigate({ to: "/reviews/$roundId", params: { roundId: next.id } }) : router.navigate({ to: "/reviews" }));
  }, "The round was not moved");

  const bringBack = () => run(async () => {
    await drafts.flush();
    await postponeReview({ data: { roundId: round.id, note, later: false } });
  }, "The round was not moved");

  return <main id="main" className="tools-page">
    <div className={cn("mx-auto", round.items.some((item) => item.document || item.type === "compare") ? "max-w-5xl" : "max-w-3xl")}>
      <PageHeader title={round.title} parent={{ label: "Reviews", to: "/reviews" }} facts={<>{round.project ?? NO_PROJECT}{round.round > 1 ? ` · round ${round.round}` : ""}</>}
        actions={<>
          {editable && round.later ? <Badge variant="outline">Later</Badge> : null}
          {editable && round.blocking ? <Badge variant="warning">Agent waits</Badge> : null}
          {round.state === "done" || round.state === "cancelled" ? null : <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming("settle")}>{editable ? "Dismiss" : "Mark finished"}</Button>}
        </>} />

      <section aria-label="About this round" className="mb-4 grid gap-3 rounded-xl border bg-card p-4 text-sm">
        {editable ? null : <RoundOutcome round={round} />}
        {round.context ? <p className="whitespace-pre-wrap">{round.context}</p> : null}
        {editable ? <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">After you send</dt><dd>{round.next}</dd>
          <dt className="text-muted-foreground">Without an answer</dt><dd>{round.ifUnanswered}</dd>
        </dl> : null}
        {round.link ? <OutsideLink href={round.link} /> : null}
      </section>

      {editable && round.items.length >= ONE_BY_ONE_FROM ? <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented label="How to answer" options={[["list", "All at once"], ["single", "One at a time"]]} value={single ? "single" : "list"} onValue={(value) => { setSingle(value === "single"); setAt(Math.max(0, round.items.findIndex((item) => !isAnswered(answers[item.id])))); }} />
        {single ? <div className="ml-auto flex items-center gap-1 text-sm text-muted-foreground">
          <Button type="button" variant="ghost" size="sm" disabled={!at} onClick={() => setAt(at - 1)}>Back</Button><span className="tabular-nums">{Math.min(at + 1, round.items.length)} of {round.items.length}</span>
          <Button type="button" variant="ghost" size="sm" disabled={at >= round.items.length} onClick={() => setAt(at + 1)}>Next</Button></div> : null}
      </div> : null}
      {single && !shown.length ? <p className="rounded-xl border bg-card p-6 text-center text-sm">{left ? `That was the last one. ${left} still without an answer.` : "That was the last one. Everything has an answer."}</p> : null}

      <ol className="grid gap-4">
        {shown.map((item) => <li key={item.id}>
          <ItemCard roundId={round.id} item={item} number={round.items.indexOf(item) + 1} answer={answers[item.id] ?? EMPTY} previous={history[item.id]} editable={editable} problem={problems[item.id]}
            selected={selected.has(item.id)} selectable={editable && !single && round.items.some((other) => other.id !== item.id && canShareAnswer(item, other))}
            onSelect={(on) => setSelected((current) => { const next = new Set(current); if (on) next.add(item.id); else next.delete(item.id); return next; })}
            uploading={uploading === item.id} onAddPictures={(files) => void addPictures(item, files)}
            onChange={(answer, delay) => { change(item, answer, delay); advance(item, answer); }} onBlur={drafts.saveNow} />
        </li>)}
      </ol>

      {editable ? <div className="mt-4 grid gap-1.5">
        <label htmlFor="review-note" className="text-sm font-medium">Anything about the whole round <span className="font-normal text-muted-foreground">(optional)</span></label>
        <Textarea id="review-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={4000} rows={2} />
      </div> : round.note ? <p className="mt-4 rounded-xl border bg-card p-4 text-sm whitespace-pre-wrap">{round.note}</p> : null}

      {editable ? <div className="sticky bottom-0 z-10 mt-4 flex items-center gap-3 border-t bg-background py-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm" role="status">
            <span className="font-semibold tabular-nums">{left ? `${left} left` : "Ready to send"}</span>
            {drafts.failed ? <span className="block text-xs text-destructive">Your last change is not saved yet. Sending tries again.</span>
              : selected.size > 1 ? <span className="block text-xs text-muted-foreground">{selected.size} selected. An answer on one goes to all of them.</span> : null}
          </p>
          {round.items.length > 1 ? <AnswerBar items={round.items} answered={(item) => isAnswered(answers[item.id])} current={single ? round.items[at] : unanswered[0]} onGo={goTo} /> : null}
        </div>
        <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={busy || Boolean(uploading)} onClick={() => void (round.later ? bringBack() : postpone())}>{round.later ? "Move back" : "Later"}</Button>
        <Button type="button" className="h-11 px-5 sm:h-9" disabled={busy || Boolean(uploading) || (!answered && !note.trim())} onClick={requestSend}>{busy ? "Sending…" : "Send"}</Button>
      </div> : null}
    </div>

    <AlertDialog open={confirming === "send"} onOpenChange={(open) => { if (!open) setConfirming(undefined); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Send with {left} unanswered?</AlertDialogTitle>
          <AlertDialogDescription>The agent is told that you did not answer {left === 1 ? "it" : "them"}. That is not an approval.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep answering</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setConfirming(undefined); void send(); }}>Send anyway</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={confirming === "settle"} onOpenChange={(open) => { if (!open) setConfirming(undefined); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{editable ? "Dismiss this round?" : "Mark this round finished?"}</AlertDialogTitle>
          <AlertDialogDescription>{editable ? "Your answers are not sent. The agent finds out when it next checks, and it does not count as an approval." : "Do this when no agent will report back. Your answers stay here."}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setConfirming(undefined); void run(() => settleReview({ data: { roundId: round.id } }), "The round did not change"); }}>{editable ? "Dismiss" : "Mark finished"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </main>;
}

function ItemCard({ roundId, item, number, answer, previous, editable, problem, selected, selectable, uploading, onAddPictures, onSelect, onChange, onBlur }: {
  roundId: string; item: ReviewItem; number: number; answer: ReviewAnswer; previous: ReviewHistory[string] | undefined; editable: boolean; problem: string | undefined;
  selected: boolean; selectable: boolean; uploading: boolean; onAddPictures: (files: readonly File[]) => void; onSelect: (on: boolean) => void; onChange: (answer: ReviewAnswer, delay?: number) => void; onBlur: () => void;
}) {
  const answering = { answer, previous, replies: item.replies, editable, onChange, onBlur };
  const needsContext = answer.picks.includes(NEEDS_CONTEXT);

  function pick(id: string) {
    const on = answer.picks.includes(id);
    const alone = !item.multiple || id === NEEDS_CONTEXT || id === NONE_OF_THESE;
    onChange({ ...answer, picks: on ? answer.picks.filter((current) => current !== id) : alone ? [id] : [...answer.picks.filter((current) => current !== NEEDS_CONTEXT && current !== NONE_OF_THESE), id] });
  }

  function paste(event: ClipboardEvent) {
    const files = [...event.clipboardData.files].filter((file) => PICTURE_TYPES.includes(file.type));
    if (!editable || !files.length) return;
    event.preventDefault();
    onAddPictures(files);
  }

  return <article id={`item-${item.id}`} tabIndex={-1} onPaste={paste} aria-labelledby={`title-${item.id}`} className={cn("grid scroll-mt-20 gap-3 outline-none rounded-xl border bg-card p-4", selected && "border-primary", problem && "border-destructive")}>
    <div className="flex items-start gap-3">
      {editable && isAnswered(answer) ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-positive" aria-label="Answered" /> : <span className="min-w-4 pt-px text-center text-sm tabular-nums text-muted-foreground" aria-hidden="true">{number}</span>}
      <div className="min-w-0 flex-1">
        <h2 id={`title-${item.id}`} className="text-base font-medium whitespace-pre-wrap">{item.title}</h2>
        {item.body ? <p className="mt-1 text-sm whitespace-pre-wrap text-muted-foreground">{item.body}</p> : null}
      </div>
      {selectable ? <label className="-m-2 flex items-center gap-2 p-2 text-xs text-muted-foreground"><Checkbox checked={selected} onCheckedChange={(checked) => onSelect(checked === true)} />Select</label> : null}
    </div>

    {previous || item.changed ? <div className="grid gap-1 border-l-2 pl-3 text-sm">
      {previous ? <p><span className="text-muted-foreground">You said in round {previous.round}: </span>{[answerLabel(previous, previous.answer), previous.answer.comment].filter(Boolean).join(" · ")}</p> : null}
      {previous?.outcome ? <p><span className="text-muted-foreground">The agent did: </span>{previous.outcome}</p> : null}
      {item.changed ? <p><span className="text-muted-foreground">Changed since: </span>{item.changed}</p> : null}
    </div> : null}

    {item.pictures.some((picture) => picture.id === "main") ? <PictureReview {...answering} title={item.title} id="main" src={pictureAddress(roundId, item.id, "main")} /> : null}
    {item.brief ? <GoAhead {...answering} roundId={roundId} item={item} /> : null}
    {item.type === "compare" ? <Comparison {...answering} roundId={roundId} item={item} onPick={pick} /> : null}
    {item.type === "order" ? <OrderReview item={item} answer={answer} editable={editable} onChange={onChange} /> : null}
    {item.document ? <DocumentReview {...answering} title={item.title} document={item.document} /> : null}
    {item.link ? <OutsideLink href={item.link} /> : null}

    {editable ? <>
      {item.options.length && item.type !== "order" ? <div role="group" aria-label={`Answer for ${item.title}`} className={cn("grid gap-2", item.type === "rate" || item.type === "task" ? "grid-cols-3" : item.type === "approve" || item.type === "document" ? "sm:grid-cols-3" : "")}>
        {[...(item.type === "compare" ? [] : item.options), ...(item.type === "choice" || item.type === "compare" ? [{ id: NONE_OF_THESE, label: "None of these" }] : [])].map((option) => <Pick key={option.id} on={answer.picks.includes(option.id)} centered={item.type === "rate" || item.type === "task"} onClick={() => pick(option.id)}
          label={option.label} effect={"effect" in option ? option.effect : undefined} recommended={option.id === item.recommended} />)}
      </div> : null}
      {item.multiple ? <p className="-mt-1 text-xs text-muted-foreground">Choose as many as you like.</p> : null}
      {item.type === "rate" ? <div role="group" aria-label={`Score for ${item.title}`} className="flex items-center gap-1">
        {Array.from({ length: 10 }, (_, index) => index + 1).map((score) => <button key={score} type="button" aria-pressed={answer.score === score} aria-label={`${score} out of 10`}
          className="h-9 min-w-0 flex-1 rounded-md border text-xs tabular-nums text-muted-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground"
          onClick={() => { const { score: before, ...rest } = answer; onChange(before === score ? rest : { ...rest, score }); }}>{score}</button>)}
      </div> : null}
      <div className="grid gap-1.5">
        <Textarea id={`comment-${item.id}`} value={answer.comment} onChange={(event) => onChange({ ...answer, comment: event.target.value }, COMMENT_SAVE_DELAY_MS)} onBlur={onBlur} maxLength={4000} rows={item.type === "text" ? 4 : 2}
          aria-label={`${item.type === "text" ? "Answer" : "Comment"} for ${item.title}`} aria-invalid={Boolean(problem) || undefined} placeholder={item.type === "text" ? "Your answer" : answer.picks.includes("change") ? "What should change?" : answer.picks.includes("cannot") ? "What is in the way?" : item.document ? "Anything about the whole text" : "Comment"} />
        {problem ? <p className="text-sm text-destructive" role="alert">{problem}</p> : null}
        <button type="button" aria-pressed={needsContext} className="flex min-h-9 w-fit items-center gap-1.5 text-xs text-muted-foreground underline-offset-4 hover:underline aria-pressed:font-medium aria-pressed:text-foreground" onClick={() => pick(NEEDS_CONTEXT)}>
          {needsContext ? <CheckIcon className="size-3.5" aria-hidden="true" /> : null}I need more context
        </button>
      </div>
      <OwnPictures {...answering} roundId={roundId} item={item} uploading={uploading} onAdd={onAddPictures} />
    </> : <div className="grid gap-1 text-sm">
      {item.answer?.pictures ? <OwnPictures {...answering} roundId={roundId} item={item} uploading={false} onAdd={onAddPictures} /> : null}
      <p className="font-medium">{isAnswered(item.answer) ? answerLabel(item, item.answer!) || "Comment only" : "Not answered"}</p>
      {item.answer?.comment ? <p className="whitespace-pre-wrap">{item.answer.comment}</p> : null}
      {item.outcome ? <p className="mt-1 border-l-2 border-positive pl-3"><span className="text-muted-foreground">Agent: </span>{item.outcome}</p> : null}
    </div>}
  </article>;
}

function Pick({ on, label, effect, recommended, centered, onClick }: { on: boolean; label: string; effect?: string | undefined; recommended: boolean; centered: boolean; onClick: () => void }) {
  return <button type="button" aria-pressed={on} onClick={onClick} className={cn("flex min-h-11 flex-col justify-center rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary/10", centered && "items-center text-center")}>
    <span className="flex flex-wrap items-center gap-1.5 font-medium">{on ? <CheckIcon className="size-4 shrink-0 text-primary" aria-hidden="true" /> : null}{label}{recommended ? <span className="text-xs font-normal text-muted-foreground">Agent's pick</span> : null}</span>
    {effect ? <span className="mt-0.5 text-xs text-muted-foreground">{effect}</span> : null}
  </button>;
}

function OutsideLink({ href }: { href: string }) {
  return <a className="flex w-fit max-w-full items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline" href={href} target="_blank" rel="noreferrer"><ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{href.replace(/^https?:\/\//, "")}</span></a>;
}

function canShareAnswer(one: ReviewItem, other: ReviewItem) {
  return ["approve", "choice", "rate", "text", "task"].includes(one.type) && one.type === other.type && one.multiple === other.multiple && one.options.map((option) => option.id).join() === other.options.map((option) => option.id).join();
}

/** Saves drafts one at a time and in order, so a slow save never overwrites a newer answer. */
function useDrafts(roundId: string) {
  const waiting = useRef(new Map<string, ReviewAnswer>());
  const running = useRef<Promise<void>>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [failed, setFailed] = useState(false);

  async function drain() {
    while (waiting.current.size) {
      const [itemId, answer] = waiting.current.entries().next().value!;
      waiting.current.delete(itemId);
      try { await saveReviewDraft({ data: { roundId, itemId, answer } }); }
      catch (error) {
        if (!waiting.current.has(itemId)) waiting.current.set(itemId, answer);
        throw error;
      }
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timer.current);
    running.current ??= drain().then(() => setFailed(false), (error: unknown) => { setFailed(true); throw error; }).finally(() => { running.current = undefined; });
    return running.current;
  }

  const saveNow = () => { if (waiting.current.size) flush().catch(() => undefined); };

  function save(itemId: string, answer: ReviewAnswer, delay: number) {
    waiting.current.set(itemId, answer);
    clearTimeout(timer.current);
    if (delay) timer.current = setTimeout(saveNow, delay); else saveNow();
  }

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (waiting.current.size) { saveNow(); event.preventDefault(); } };
    window.addEventListener("beforeunload", warn);
    // Leaving for another Tools page keeps this script running, so the last comment still saves.
    return () => { window.removeEventListener("beforeunload", warn); saveNow(); };
  }, [roundId]);

  return { save, saveNow, flush, failed };
}
