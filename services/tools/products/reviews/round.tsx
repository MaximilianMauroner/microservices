import { useRouter } from "@tanstack/react-router";
import { AlarmClockIcon, CheckIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type ReactNode } from "react";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../platform/ui/components/ui/alert-dialog.js";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Checkbox } from "../../platform/ui/components/ui/checkbox.js";
import { Textarea } from "../../platform/ui/components/ui/textarea.js";
import { toast } from "../../platform/ui/components/ui/toast.js";
import { safeErrorMessage } from "../../platform/ui/lib/error-message.js";
import { useRefresh } from "../../platform/ui/lib/use-refresh.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { act, failedOr, lastAction, Unclear } from "./act.js";
import { ChangedElsewhere, NotSent } from "./conflict.js";
import { DocumentReview } from "./document.js";
import { draftsOf, EMPTY, type DraftServer } from "./drafts.js";
import { OrderReview } from "./order.js";
import { Comparison, GoAhead, OwnPictures, pictureAddress, PICTURE_TYPES, PictureReview } from "./pictures.js";
import { answerLabel, hasAnswer as isAnswered, withChange, NEEDS_CONTEXT, NO_PROJECT, NONE_OF_THESE, NOTE, sendProblems, type ActionReply, type ReviewAnswer, type ReviewHistory, type ReviewItem, type ReviewOption, type ReviewRound, type RoundAction } from "./domain.js";
import { Key, ShortcutsDialog, useKeys } from "./keys.js";
import { SnoozeDialog } from "./snooze.js";
import { formatAgo, formatWhen, useNow } from "./time.js";
import { scrollBehavior } from "../../platform/ui/lib/scroll-motion.js";
import { AnswerBar, RoundOutcome } from "./status.js";
import { addReviewPicture, dismissReview, markReviewRead, postponeReview, saveReviewDraft, saveReviewNote, sendReview, settleReview, undoReview } from "./server-functions.js";

const COMMENT_SAVE_DELAY_MS = 600;
/** While the agent has the answers, its report shows up without a reload. */
const REFRESH_MS = 10_000;

/** How long the pages offer Undo. The server allows a little more. */
export const NOTICE_MS = 8000;

/** Shorter rounds are quicker to answer as a list. */
const ONE_BY_ONE_FROM = 4;

/** What Max did with an open round. Undo takes back the action `id`, which happened `agoMs` before the page knew. */
export type Handled = Readonly<{ id: string; agoMs: number }> & Done;
type Done = Readonly<{ kind: "sent" | "dismissed" } | { kind: "snoozed"; until: Date }>;

/** The router would first show the inbox as it was before, with this round still in its old place. */
const forgetInbox = (router: ReturnType<typeof useRouter>) => router.clearCache({ filter: (match) => match.routeId === "/reviews/" });

export const describe = (handled: Handled) => handled.kind === "snoozed" ? `Snoozed until ${formatWhen(handled.until)}` : handled.kind === "sent" ? "Answers sent" : "Dismissed";

/** Undo can be tried again on the action `last`, because the request never arrived. */
export class NotUndone extends Error { constructor(message: string, readonly last: string | undefined) { super(message); } }

/** Throws `NotUndone` only when it is sure that nothing was taken back. */
export async function takeBack(roundId: string, handled: Handled, onUnknown: () => void = () => undefined) {
  const { reply } = await act(roundId, handled.id, (action) => undoReview({ data: { roundId, action } }), onUnknown);
  if ("unclear" in reply) throw new Unclear(reply.unclear);
  if ("refused" in reply) throw new NotUndone(reply.refused, reply.last);
}

/** One round on its own page, for a link to it, a snoozed round and results. What waits is answered in the inbox. */
export function ReviewRoundPage({ round, history }: { round: ReviewRound; history: ReviewHistory }) {
  const router = useRouter();
  const [help, setHelp] = useState(false);
  const wide = isWide(round);
  const shown = useRef(true);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);

  useRefresh(() => { if (round.state === "sent" || round.state === "delivered") void router.invalidate(); }, REFRESH_MS);
  useEffect(() => { if (round.unread) markReviewRead({ data: { roundId: round.id } }).catch(() => undefined); }, [round.id, round.unread]);
  useKeys((key) => {
    if (key === "h" || key === "escape") void router.navigate({ to: "/reviews" });
    else if (key === "?") setHelp(true);
    else return false;
    return true;
  });

  function finished(handled: Handled) {
    offerUndo(handled, performance.now() - handled.agoMs);
    forgetInbox(router);
    // The answer can come after Max has left for another page.
    if (shown.current) void router.navigate({ to: "/reviews" });
  }

  /** For as long as the inbox would, counted from `since`. */
  function offerUndo(handled: Handled, since: number) {
    const left = NOTICE_MS - (performance.now() - since);
    if (left <= 0) { toast.add({ title: describe(handled), type: "success" }); return; }
    const show = async () => { await router.navigate({ to: "/reviews/$roundId", params: { roundId: round.id } }); await router.invalidate(); };
    const undo = () => {
      toast.close(toastId);
      const unknown: string[] = [];
      takeBack(round.id, handled, () => { unknown.push(toast.add({ title: "It is not known yet whether this was undone", description: "Checking until the server answers.", timeout: 0 })); }).finally(() => unknown.forEach((id) => toast.close(id)))
        .then(() => show().catch(() => { toast.add({ title: "Undone. The review is back once you are online again.", type: "info" }); }), (error: unknown) => {
          if (error instanceof Unclear) show().catch(() => undefined);
          toast.add({ title: failedOr("This was not undone", error), description: safeErrorMessage(error, "Check your connection and try again."), type: "error" });
          if (error instanceof NotUndone && error.last && performance.now() - since < NOTICE_MS) offerUndo({ ...handled, id: error.last }, since);
        });
    };
    const toastId = toast.add({ title: describe(handled), type: "success", timeout: left, actionProps: { children: "Undo", onClick: undo } });
  }

  return <main id="main" className="tools-page">
    <div className={cn("mx-auto", wide ? "max-w-5xl" : "max-w-3xl")}>
      <PageHeader title={round.title} parent={{ label: "Reviews", to: "/reviews" }} facts={<RoundFacts round={round} />} />
      <RoundView round={round} history={history} current onDone={finished} reload={() => router.invalidate()} />
    </div>
    <ShortcutsDialog open={help} onOpenChange={setHelp} />
  </main>;
}

/** Texts with comments beside them and versions side by side need the room. */
export const isWide = (round: ReviewRound) => round.items.some((item) => item.document || item.type === "compare");

/** The line of small facts: project, age, and whether an agent waits. */
export function RoundFacts({ round }: { round: ReviewRound }) {
  const now = useNow(round);
  const parts: ReactNode[] = [round.project ?? NO_PROJECT];
  if (round.round > 1) parts.push(`round ${round.round}`);
  if (now !== undefined && round.state === "open") parts.push(formatAgo(round.createdAt, now));
  if (round.state === "open" && round.later) parts.push(round.snoozedUntil && now !== undefined ? `snoozed until ${formatWhen(round.snoozedUntil, now)}` : "snoozed");
  if (round.state === "open" && round.blocking) parts.push(<span className="font-medium text-warning">agent waits</span>);
  return <>{parts.map((part, index) => <span key={index}>{index ? " · " : ""}{part}</span>)}</>;
}

/**
 * The questions of one round and what to do with it. Answers save as drafts while Max works, and the agent sees nothing until they are sent.
 * Only the `current` round listens to the keyboard, because the inbox shows many.
 */
export function RoundView({ round, history, current, onDone, reload }: { round: ReviewRound; history: ReviewHistory; current: boolean; onDone: (handled: Handled) => void; /** Gets the round again, because it was changed elsewhere. */ reload: () => Promise<void> }) {
  const router = useRouter();
  const editable = round.state === "open";
  const { drafts, here, failed, conflicts, uploads, frozen, unknown } = useDrafts(round);
  const answers = Object.fromEntries(round.items.map((item) => [item.id, drafts.answer(item.id)])), note = String(here.get(NOTE) ?? "");
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [confirming, setConfirming] = useState(false);
  /** The Send that Max is asked about finishing. The page can load a later one while the question is open. */
  const [finishing, setFinishing] = useState<string>();
  const [settling, setSettling] = useState(false);
  const busy = frozen || settling, uploading = uploads.length > 0, conflicted = Object.keys(conflicts);
  /** Counts up when an item takes the saved version. Its open editors hold the replaced one, so they start again. */
  const [replaced, setReplaced] = useState<Readonly<Record<string, number>>>({});
  const [single, setSingle] = useState(false);
  const [at, setAt] = useState(0);
  const [snoozing, setSnoozing] = useState(false);
  /** The question that the number keys answer, when Max went to one, clicked it or is in it. Otherwise it is the first without an answer. */
  const [chosen, setChosen] = useState<string>();
  const shown = single ? round.items.slice(at, at + 1) : round.items;
  const unanswered = round.items.filter((item) => !isAnswered(answers[item.id]));
  const left = unanswered.length, answered = round.items.length - left;

  const active = single ? round.items[at] : round.items.find((item) => item.id === chosen) ?? unanswered[0] ?? round.items.at(-1);

  function goTo(item: ReviewItem) {
    if (single) setAt(round.items.indexOf(item)); else setChosen(item.id);
    const show = () => {
      const card = document.getElementById(elementId(round, item));
      card?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
      card?.focus({ preventScroll: true });
    };
    // One at a time, the question is not on the page yet. Otherwise waiting would take the focus away from the next key.
    if (single) requestAnimationFrame(show); else show();
  }

  /** On a selected item, the part that changed also goes to the other selected items. What Max wrote on those stays. */
  function change(item: ReviewItem, answer: ReviewAnswer, delay = 0) {
    const targets = selected.has(item.id) ? round.items.filter((other) => selected.has(other.id) && canShareAnswer(item, other)) : [item];
    const updates = targets.map((target) => [target.id, target.id === item.id ? answer : withChange(answers[target.id] ?? EMPTY, answers[item.id] ?? EMPTY, answer)] as const);
    setProblems((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !targets.some((target) => target.id === id))));
    for (const [id, update] of updates) drafts.save(id, update, delay);
  }

  function choose(key: string, version: "here" | "saved") {
    if (version === "saved") setReplaced((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 }));
    drafts.choose(key, version);
  }

  /** Shows the first question with two versions. */
  function goToConflict([first = ""]: readonly string[]) {
    setSingle(false);
    requestAnimationFrame(() => document.getElementById(conflictId(round, first))?.scrollIntoView({ block: "start", behavior: scrollBehavior() }));
  }

  /** A number key answers like a click, and then shows the next question. */
  function pickByKey(number: number): boolean {
    const option = active && choicesOf(active)[number - 1];
    if (!active || !option) return false;
    const before = answers[active.id] ?? EMPTY, answer = togglePick(active, before, option.id);
    change(active, answer);
    if (NEEDS_WORDS.includes(option.id) && answer.picks.includes(option.id)) { setChosen(active.id); writeComment(active); return true; }
    if (single) { advance(active, answer); return true; }
    if (active.multiple || !answer.picks.length) { setChosen(active.id); return true; }
    const next = round.items.slice(round.items.indexOf(active) + 1).find((item) => !isAnswered(answers[item.id])) ?? unanswered.find((item) => item !== active);
    setChosen(next?.id ?? active.id);
    if (next) requestAnimationFrame(() => document.getElementById(elementId(round, next))?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() }));
    if (next?.type === "text") writeComment(next);
    return true;
  }

  function writeComment(item: ReviewItem) {
    const field = document.getElementById(`${elementId(round, item)}-comment`);
    // Right away, so that the first letters go into the field and are not taken for shortcuts.
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  }

  useKeys((key) => {
    if (!current || !editable || busy) return false;
    if (/^[1-9]$/.test(key)) return pickByKey(Number(key));
    if (key === "[" || key === "]") {
      const item = active && round.items[round.items.indexOf(active) + (key === "]" ? 1 : -1)];
      if (item) goTo(item);
    }
    else if (key === "r") { if (active) writeComment(active); }
    else if (key === "s") setSnoozing(true);
    else if (key === "b" && round.later) void bringBack();
    else if (key === "d") void dismiss();
    else if (key === "send") { if (!uploading) requestSend(); }
    else return false;
    return true;
  });

  /** One at a time, a clear verdict moves on by itself. Change stays, because it needs a comment. */
  function advance(item: ReviewItem, answer: ReviewAnswer) {
    if (single && item.type === "rate" && ["keep", "drop"].includes(answer.picks[0] ?? "") && answer.picks[0] !== answers[item.id]?.picks[0]) setAt((current) => Math.min(current + 1, round.items.length));
  }

  function addPictures(item: ReviewItem, files: readonly File[]) {
    drafts.upload(item.id, files).catch((error: unknown) => toast.add({ title: "The screenshot was not added", description: safeErrorMessage(error, "Use a PNG, JPEG, WebP or GIF up to 10 MB."), type: "error" }));
  }

  function requestSend() {
    if (conflicted.length) { goToConflict(conflicted); toast.add({ title: "Choose which version counts first", type: "info" }); return; }
    if (!answered && !note.trim()) { toast.add({ title: "Answer at least one question first", type: "info" }); return; }
    const found = sendProblems(round.items.map((item) => ({ id: item.id, ...(answers[item.id] ? { answer: { ...answers[item.id]!, comment: answers[item.id]!.comment.trim() } } : {}) })));
    setProblems(found);
    const first = round.items.find((item) => found[item.id]);
    if (first) { setSingle(false); requestAnimationFrame(() => document.getElementById(`${elementId(round, first)}-comment`)?.focus()); return; }
    if (left) setConfirming(true); else void send();
  }

  /** Saves everything as Max sees it now and then does `run`. The review takes no change until it is known whether that happened, and all of it stays when it did not. */
  async function finish(run: (action: RoundAction) => Promise<ActionReply>, failure: string, done: Done | (() => Promise<void>)) {
    if (!drafts.freeze()) { toast.add({ title: uploading ? "Wait until the screenshot is added" : "This review is still being saved", type: "info" }); return; }
    try {
      await drafts.flush();
      const { id, reply } = await act(round.id, lastAction(round), run, drafts.unknown);
      if ("done" in reply) { if (typeof done === "function") await done().catch(() => undefined); else onDone({ ...done, id, agoMs: reply.done.agoMs }); return; }
      if ("conflict" in reply) {
        drafts.conflict(reply.conflict);
        goToConflict(Object.keys(reply.conflict));
        throw new Error("You also changed this review in another tab or on another device. Choose which version counts first.");
      }
      // The next try follows what the page then shows.
      reload().catch(() => undefined);
      throw "unclear" in reply ? new Unclear(reply.unclear) : new Error(reply.refused);
    }
    catch (error) { toast.add({ title: failedOr(failure, error), description: safeErrorMessage(error, "Check your connection and try again."), type: "error" }); }
    finally { drafts.thaw(); }
  }

  const roundId = round.id;
  const send = () => { const shown = drafts.snapshot(); return finish((action) => sendReview({ data: { roundId, ...shown, action } }), "The answers were not sent", { kind: "sent" }); };
  const snooze = (until: Date) => finish((action) => postponeReview({ data: { roundId, later: true, until: until.toISOString(), action } }), "The review was not snoozed", { kind: "snoozed", until });
  const bringBack = () => finish((action) => postponeReview({ data: { roundId, later: false, action } }), "The review was not moved", async () => { forgetInbox(router); await router.navigate({ to: "/reviews", hash: `review-${roundId}` }); });
  const dismiss = () => { const { note: shown } = drafts.snapshot(); return finish((action) => dismissReview({ data: { roundId, note: shown, action } }), "The review was not dismissed", { kind: "dismissed" }); };
  async function settle(base: string) {
    setSettling(true);
    try {
      const { reply } = await act(roundId, base, (action) => settleReview({ data: { roundId, action } }), () => undefined);
      // The page refreshes by itself later when this fails.
      await router.invalidate().catch(() => undefined);
      if ("unclear" in reply) throw new Unclear(reply.unclear);
      if ("refused" in reply) throw new Error(reply.refused);
    }
    catch (error) { toast.add({ title: failedOr("The review did not change", error), description: safeErrorMessage(error, "Check your connection and try again."), type: "error" }); }
    finally { setSettling(false); }
  }

  const unsent = editable ? [] : drafts.unsent();
  return <div>
      <section aria-label="About this review" className="mb-5 grid gap-3">
        {editable ? null : <RoundOutcome round={round} />}
        {round.context ? <p className="max-w-3xl whitespace-pre-wrap">{round.context}</p> : null}
        {round.link ? <OutsideLink href={round.link} /> : null}
      </section>
      {unsent.length ? <NotSent items={round.items} drafts={new Map(unsent.map((key) => [key, here.get(key) ?? null]))} onDiscard={() => drafts.discard()} /> : null}

      <fieldset disabled={frozen} inert={frozen} className="min-w-0">
      {editable && round.items.length >= ONE_BY_ONE_FROM ? <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented label="How to answer" options={[["list", "All at once"], ["single", "One at a time"]]} value={single ? "single" : "list"} onValue={(value) => { setSingle(value === "single"); /* The checkboxes are hidden there, and an answer must not go to an item that is not on the screen. */ setSelected(new Set()); setAt(Math.max(0, round.items.findIndex((item) => !isAnswered(answers[item.id])))); }} />
        {single ? <div className="ml-auto flex items-center gap-1 text-sm text-muted-foreground">
          <Button type="button" variant="ghost" size="sm" disabled={!at} onClick={() => setAt(at - 1)}>Back</Button><span className="tabular-nums">{Math.min(at + 1, round.items.length)} of {round.items.length}</span>
          <Button type="button" variant="ghost" size="sm" disabled={at >= round.items.length} onClick={() => setAt(at + 1)}>Next</Button></div> : null}
      </div> : null}
      {single && !shown.length ? <p className="rounded-xl bg-muted p-6 text-center text-sm">{left ? `That was the last one. ${left} still without an answer.` : "That was the last one. Everything has an answer."}</p> : null}

      <ol className="grid gap-9">
        {shown.map((item) => <li key={item.id} onPointerDownCapture={() => setChosen(item.id)} onFocusCapture={() => setChosen(item.id)}>
          {editable && conflicts[item.id] ? <ChangedElsewhere id={conflictId(round, item.id)} roundId={round.id} item={item} saved={conflicts[item.id]!.draft} here={answers[item.id] ?? EMPTY} onChoose={(version) => choose(item.id, version)} /> : null}
          <ItemCard key={replaced[item.id] ?? 0} roundId={round.id} item={item} number={round.items.length > 1 ? round.items.indexOf(item) + 1 : undefined} active={current && item === active} answer={editable ? answers[item.id] ?? EMPTY : item.answer ?? EMPTY} previous={history[item.id]} editable={editable} problem={problems[item.id]}
            selected={selected.has(item.id)} selectable={editable && !single && round.items.some((other) => other.id !== item.id && canShareAnswer(item, other))}
            onSelect={(on) => setSelected((current) => { const next = new Set(current); if (on) next.add(item.id); else next.delete(item.id); return next; })}
            uploading={uploads.includes(item.id)} onAddPictures={(files) => addPictures(item, files)}
            onChange={(answer, delay) => { change(item, answer, delay); advance(item, answer); }} onBlur={drafts.saveNow} />
        </li>)}
      </ol>

      {editable && (round.items.length > 1 || note || conflicts[NOTE]) ? <div className="mt-8 grid gap-1.5">
        {conflicts[NOTE] ? <ChangedElsewhere id={conflictId(round, NOTE)} roundId={round.id} saved={conflicts[NOTE].draft} here={note} onChoose={(version) => choose(NOTE, version)} /> : null}
        <label htmlFor={`note-${round.id}`} className="text-sm font-medium">Anything about the whole review <span className="font-normal text-muted-foreground">(optional)</span></label>
        <Textarea id={`note-${round.id}`} value={note} onChange={(event) => drafts.save(NOTE, event.target.value, COMMENT_SAVE_DELAY_MS)} onBlur={drafts.saveNow} maxLength={4000} rows={2} />
      </div> : !editable && round.note ? <p className="mt-6 whitespace-pre-wrap">{round.note}</p> : null}
      </fieldset>

      {editable ? <dl className="mt-6 grid gap-x-4 text-sm sm:grid-cols-[auto_1fr] sm:gap-y-1">
        <dt className="text-muted-foreground">After you send</dt><dd className="max-sm:mb-2">{round.next}</dd>
        <dt className="text-muted-foreground">Without an answer</dt><dd>{round.ifUnanswered}</dd>
      </dl> : null}

      {editable ? <div className={cn("z-10 mt-4 flex flex-wrap items-center gap-x-1 gap-y-1 bg-background py-3", current && "sticky bottom-0 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 before:bg-linear-to-t before:from-background")}>
        {round.later
          ? <Button type="button" variant="ghost" className="-ml-2.5 h-11 text-muted-foreground sm:h-9" disabled={busy || uploading} onClick={() => void bringBack()}>Bring back<Key>B</Key></Button>
          : null}
        <Button type="button" variant="ghost" className={cn("h-11 text-muted-foreground sm:h-9", !round.later && "-ml-2.5")} disabled={busy || uploading} onClick={() => setSnoozing(true)}><AlarmClockIcon aria-hidden="true" />Snooze<Key>S</Key></Button>
        <Button type="button" variant="ghost" className="h-11 text-muted-foreground sm:h-9" disabled={busy || uploading} onClick={() => void dismiss()}><XIcon aria-hidden="true" />Dismiss<Key>D</Key></Button>
        <div className="ml-auto flex min-w-0 items-center gap-3">
          {round.items.length > 1 ? <div className="min-w-0 max-sm:hidden"><AnswerBar items={round.items} answered={(item) => isAnswered(answers[item.id])} current={active} onGo={goTo} /></div> : null}
          <p className="text-sm tabular-nums text-muted-foreground" role="status">{round.items.length > 1 ? left ? `${left} left` : "Ready" : null}</p>
          <Button type="button" className="h-11 px-4 sm:h-9" disabled={busy || uploading || (!answered && !note.trim())} onClick={requestSend}>{busy ? "Saving…" : "Send"}<Key className="bg-background/20 text-current">Ctrl ↵</Key></Button>
        </div>
        {conflicted.length ? <p className="w-full text-xs text-destructive">You also changed this review in another tab or on another device. Choose which version counts, then send.</p>
          : unknown ? <p className="w-full text-xs text-destructive" role="alert">The connection was lost. It is not known yet whether this arrived. Checking until the server answers.</p>
          : failed ? <p className="w-full text-xs text-destructive">{failed}</p>
          : selected.size > 1 ? <p className="w-full text-xs text-muted-foreground">{selected.size} selected. An answer on one goes to all of them.</p> : null}
      </div> : null}
      {round.state === "sent" || round.state === "delivered" ? <Button type="button" variant="outline" className="mt-6" disabled={busy} onClick={() => setFinishing(lastAction(round))}>Mark finished</Button> : null}

    <SnoozeDialog open={snoozing} onOpenChange={setSnoozing} onSnooze={(until) => void snooze(until)} />
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Send with {left} unanswered?</AlertDialogTitle>
          <AlertDialogDescription>The agent is told that you did not answer {left === 1 ? "it" : "them"}. That is not an approval.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep answering</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setConfirming(false); void send(); }}>Send anyway</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={finishing !== undefined} onOpenChange={(open) => { if (!open) setFinishing(undefined); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Mark this review finished?</AlertDialogTitle>
          <AlertDialogDescription>Do this when no agent will report back. Your answers stay here.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setFinishing(undefined); void settle(finishing ?? ""); }}>Mark finished</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

/** Item ids repeat between rounds, and the inbox shows many rounds on one page. */
const elementId = (round: Pick<ReviewRound, "id">, item: Pick<ReviewItem, "id">) => `item-${round.id}-${item.id}`;

const conflictId = (round: Pick<ReviewRound, "id">, key: string) => `conflict-${round.id}-${key}`;

/** These picks only help with a reason. */
const NEEDS_WORDS = ["change", "cannot"];

/** What the number keys pick, in the order on screen. */
function choicesOf(item: ReviewItem): readonly ReviewOption[] {
  if (item.type === "order") return [];
  return [...item.options, ...(item.type === "choice" || item.type === "compare" ? [{ id: NONE_OF_THESE, label: "None of these" }] : [])];
}

function togglePick(item: ReviewItem, answer: ReviewAnswer, id: string): ReviewAnswer {
  const on = answer.picks.includes(id);
  const alone = !item.multiple || id === NEEDS_CONTEXT || id === NONE_OF_THESE;
  return { ...answer, picks: on ? answer.picks.filter((current) => current !== id) : alone ? [id] : [...answer.picks.filter((current) => current !== NEEDS_CONTEXT && current !== NONE_OF_THESE), id] };
}

function ItemCard({ roundId, item, number, active, answer, previous, editable, problem, selected, selectable, uploading, onAddPictures, onSelect, onChange, onBlur }: {
  roundId: string; item: ReviewItem; number: number | undefined; active: boolean; answer: ReviewAnswer; previous: ReviewHistory[string] | undefined; editable: boolean; problem: string | undefined;
  selected: boolean; selectable: boolean; uploading: boolean; onAddPictures: (files: readonly File[]) => void; onSelect: (on: boolean) => void; onChange: (answer: ReviewAnswer, delay?: number) => void; onBlur: () => void;
}) {
  const answering = { answer, previous, replies: item.replies, editable, onChange, onBlur };
  const needsContext = answer.picks.includes(NEEDS_CONTEXT);

  const id = elementId({ id: roundId }, item), choices = choicesOf(item);
  const pick = (option: string) => onChange(togglePick(item, answer, option));

  function paste(event: ClipboardEvent) {
    const files = [...event.clipboardData.files].filter((file) => PICTURE_TYPES.includes(file.type));
    if (!editable || !files.length) return;
    event.preventDefault();
    onAddPictures(files);
  }

  return <div role="group" id={id} tabIndex={-1} onPaste={paste} aria-labelledby={`${id}-title`} className={cn("grid scroll-mt-32 scroll-mb-24 gap-3 outline-none", selected && "-mx-3 rounded-xl bg-muted/60 p-3")}>
    <div className="flex items-start gap-3">
      {number ? <span className={cn("min-w-4 text-sm leading-6 tabular-nums text-muted-foreground", active && "font-semibold text-foreground")}>{editable && isAnswered(answer) ? <CheckIcon className="mt-1 size-4 text-positive" aria-label="Answered" /> : number}</span> : null}
      <div className="min-w-0 flex-1">
        <h3 id={`${id}-title`} className="text-base font-semibold whitespace-pre-wrap">{item.title}</h3>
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
      {choices.length ? <div role="group" aria-label={`Answer for ${item.title}`} className={cn("-mx-3 grid gap-0.5", item.type === "rate" && "grid-cols-3")}>
        {choices.map((option, index) => item.type === "compare" && option.id !== NONE_OF_THESE ? null
          : <Pick key={option.id} number={index + 1} active={active} on={answer.picks.includes(option.id)} onClick={() => pick(option.id)} label={option.label} effect={option.effect} recommended={option.id === item.recommended} />)}
      </div> : null}
      {item.multiple ? <p className="-mt-1 text-xs text-muted-foreground">Choose as many as you like.</p> : null}
      {item.type === "rate" ? <div role="group" aria-label={`Score for ${item.title}`} className="flex items-center gap-1">
        {Array.from({ length: 10 }, (_, index) => index + 1).map((score) => <button key={score} type="button" aria-pressed={answer.score === score} aria-label={`${score} out of 10`}
          className="h-9 min-w-0 flex-1 rounded-md border text-xs tabular-nums text-muted-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground"
          onClick={() => { const { score: before, ...rest } = answer; onChange(before === score ? rest : { ...rest, score }); }}>{score}</button>)}
      </div> : null}
      <div className="grid gap-1.5">
        <Textarea id={`${id}-comment`} value={answer.comment} onChange={(event) => onChange({ ...answer, comment: event.target.value }, COMMENT_SAVE_DELAY_MS)} onBlur={onBlur} maxLength={4000} rows={item.type === "text" ? 4 : 2}
          aria-label={`${item.type === "text" ? "Answer" : "Comment"} for ${item.title}`} aria-invalid={Boolean(problem) || undefined} placeholder={item.type === "text" ? "Your answer" : answer.picks.includes("change") ? "What should change?" : answer.picks.includes("cannot") ? "What is in the way?" : item.document ? "Anything about the whole text" : "Comment"} />
        {problem ? <p className="text-sm text-destructive" role="alert">{problem}</p> : null}
      </div>
      <OwnPictures {...answering} roundId={roundId} item={item} uploading={uploading} onAdd={onAddPictures}>
        <button type="button" aria-pressed={needsContext} className="flex min-h-11 w-fit items-center gap-1.5 sm:min-h-9 text-sm text-muted-foreground hover:text-foreground aria-pressed:font-medium aria-pressed:text-foreground" onClick={() => pick(NEEDS_CONTEXT)}>
          {needsContext ? <CheckIcon className="size-3.5" aria-hidden="true" /> : null}I need more context
        </button>
      </OwnPictures>
    </> : <div className="grid gap-1 text-sm">
      {item.answer?.pictures ? <OwnPictures {...answering} roundId={roundId} item={item} uploading={false} onAdd={onAddPictures} /> : null}
      <p className="font-medium">{isAnswered(item.answer) ? answerLabel(item, item.answer!) || "Comment only" : "Not answered"}</p>
      {item.answer?.comment ? <p className="whitespace-pre-wrap">{item.answer.comment}</p> : null}
      {item.outcome ? <p className="mt-1 border-l-2 border-positive pl-3"><span className="text-muted-foreground">Agent: </span>{item.outcome}</p> : null}
    </div>}
  </div>;
}

function Pick({ number, active, on, label, effect, recommended, onClick }: { number: number; active: boolean; on: boolean; label: string; effect?: string | undefined; recommended: boolean; onClick: () => void }) {
  return <button type="button" aria-pressed={on} onClick={onClick} className="group flex min-h-11 items-start gap-3 rounded-lg px-3 py-2.5 text-left text-[0.9375rem] leading-5 hover:bg-accent/60 aria-pressed:bg-accent">
    <span aria-hidden="true" className={cn("grid size-5 shrink-0 place-items-center rounded-sm bg-foreground/10 font-mono text-[0.6875rem] font-medium text-muted-foreground", active && "text-foreground", on && "bg-primary text-primary-foreground")}>
      {on ? <CheckIcon className="size-3.5" /> : <><span className="max-lg:hidden">{number}</span><span className="size-1.5 rounded-full bg-current opacity-50 lg:hidden" /></>}
    </span>
    <span className="min-w-0 flex-1"><span className="font-medium">{label}</span>{effect ? <span className="mt-0.5 block text-sm text-muted-foreground">{effect}</span> : null}</span>
    {recommended ? <span className="shrink-0 text-sm text-muted-foreground">Agent's pick</span> : null}
  </button>;
}

function OutsideLink({ href }: { href: string }) {
  return <a className="flex w-fit max-w-full items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline" href={href} target="_blank" rel="noreferrer"><ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{href.replace(/^https?:\/\//, "")}</span></a>;
}

function canShareAnswer(one: ReviewItem, other: ReviewItem) {
  return ["approve", "choice", "rate", "text", "task"].includes(one.type) && one.type === other.type && one.multiple === other.multiple && one.options.map((option) => option.id).join() === other.options.map((option) => option.id).join();
}

const draftServer: DraftServer = {
  save: (roundId, key, draft, write) => key === NOTE
    ? saveReviewNote({ data: { roundId, note: draft as string, write } })
    : saveReviewDraft({ data: { roundId, itemId: key, answer: draft as ReviewAnswer, write } }),
  async addPicture(roundId, itemId, file) {
    const form = new FormData();
    form.set("roundId", roundId); form.set("itemId", itemId); form.set("file", file);
    return (await addReviewPicture({ data: form })).id;
  }
};

function useDrafts(round: ReviewRound) {
  const [drafts] = useState(() => draftsOf(round, draftServer));
  const state = useSyncExternalStore(drafts.subscribe, drafts.state, drafts.state);
  const { title } = round;
  useEffect(() => {
    drafts.saveNow();
    // Leaving for another Tools page keeps this script running, so the last comment still saves. When it does not, it waits in this tab.
    return () => { drafts.flush().catch((error: unknown) => toast.add({ title: drafts.uncertain() ? `Not known yet whether this was saved: ${title}` : `Not saved yet: ${title}`, description: `${safeErrorMessage(error, "Check your connection.")} What you wrote is kept in this tab. Open the review to see it.`, type: "error" })); };
  }, [drafts, title]);
  return { drafts, ...state };
}
