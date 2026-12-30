import { useRouter } from "@tanstack/react-router";
import { AlarmClockIcon, ArrowDownIcon, ArrowUpIcon, CheckIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type MouseEvent, type ReactNode } from "react";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../platform/ui/components/ui/alert-dialog.js";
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
import { ModeButton, setAnswerMode, useAnswerMode } from "./mode.js";
import { movedInOrder, OrderReview, setAside } from "./order.js";
import { BeforeAfter, Comparison, GoAhead, OwnPictures, pictureAddress, PICTURE_TYPES, PictureReview } from "./pictures.js";
import { answerLabel, hasAnswer as isAnswered, withChange, NEEDS_CONTEXT, NO_PROJECT, NONE_OF_THESE, NOTE, isOwnVideo, pairOf, sendProblems, type ActionReply, type ReviewAnswer, type ReviewHistory, type ReviewItem, type ReviewOption, type ReviewRound, type RoundAction } from "./domain.js";
import { Key, ShortcutsDialog, useKeys } from "./keys.js";
import { SnoozeDialog } from "./snooze.js";
import { PictureViewer, type Shot } from "./viewer.js";
import { formatAgo, formatWhen, useNow } from "./time.js";
import { folderOf } from "./inbox.js";
import { scrollBehavior } from "../../platform/ui/lib/scroll-motion.js";
import { AnswerBar, RoundOutcome, StepTrack } from "./status.js";
import { addReviewPicture, dismissReview, markReviewRead, postponeReview, saveReviewDraft, saveReviewNote, sendReview, settleReview, undoReview } from "./server-functions.js";

const COMMENT_SAVE_DELAY_MS = 600;
/** While the agent has the answers, its report shows up without a reload. */
const REFRESH_MS = 10_000;

/** How long the pages offer Undo. The server allows a little more. */
export const NOTICE_MS = 8000;

/** A second Enter this soon after a new question was meant for the one before. */
const TOO_SOON_MS = 250;

/** The page scrolls by itself for about this long after a jump to a question. */
const JUMP_MS = 1000;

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
  const mode = useAnswerMode(), open = round.state === "open", steps = open && mode === "steps";
  const shown = useRef(true);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);

  useRefresh(() => { if (round.state === "sent" || round.state === "delivered") void router.invalidate(); }, REFRESH_MS);
  useEffect(() => { if (round.unread) markReviewRead({ data: { roundId: round.id } }).catch(() => undefined); }, [round.id, round.unread]);
  useKeys((key) => {
    if (key === "h") void router.navigate({ to: "/reviews" });
    // Back to the list that this review is in.
    else if (key === "escape") { const folder = folderOf(round); void router.navigate({ to: "/reviews", search: folder === "inbox" ? {} : { folder } }); }
    else if (key === "l" && open) setAnswerMode(steps ? "list" : "steps");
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
    <div className={cn("mx-auto", steps ? "max-w-[90rem]" : widthOf(round))}>
      <PageHeader title={round.title} parent={{ label: "Reviews", to: "/reviews" }} facts={<RoundFacts round={round} />} />
      {open ? <div className="-mt-2 mb-2 flex justify-end"><ModeButton mode={mode} /></div> : null}
      <RoundView round={round} history={history} current steps={steps} onDone={finished} reload={() => router.invalidate()} />
    </div>
    <ShortcutsDialog mode={steps ? "steps" : "list"} open={help} onOpenChange={setHelp} />
  </main>;
}

/** Texts with comments beside them need room, and screenshots side by side all there is. */
export const widthOf = (round: Pick<ReviewRound, "items">) => round.items.some((item) => (item.type === "compare" && item.pictures.length) || pairOf(item).length > 1) ? "max-w-[90rem]" : round.items.some((item) => item.document || item.type === "compare") ? "max-w-5xl" : "max-w-3xl";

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
 * With `steps` one question is on the screen, and Send is the last step. Every key is for what is on the screen: numbers and arrows only show or mark, and Enter decides.
 */
export function RoundView({ round, history, current, steps = false, soon = false, heading, onEdge, onDone, reload }: { round: ReviewRound; history: ReviewHistory; current: boolean; steps?: boolean; /** It comes next, so its pictures load now. */ soon?: boolean; /** Stands beside the steps. */ heading?: ReactNode; /** Goes to the review before or after this one, and tells whether there is one. */ onEdge?: (by: -1 | 1) => boolean; onDone: (handled: Handled) => void; /** Gets the round again, because it was changed elsewhere. */ reload: () => Promise<void> }) {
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
  /** The step on the screen. The one after the last question is Send. */
  const [at, setAt] = useState(() => { const first = round.items.findIndex((item) => !isAnswered(answers[item.id])); return first < 0 ? round.items.length : first; });
  /** What the keys pointed at, by item. It is no answer until Enter. */
  const [marks, setMarks] = useState<Readonly<Record<string, string | undefined>>>({});
  /** The items whose versions are side by side in a step. */
  const [besides, setBesides] = useState<Readonly<Record<string, boolean>>>({});
  /** What the last key did when the page itself does not show it. */
  const [said, setSaid] = useState("");
  const [snoozing, setSnoozing] = useState(false);
  /** The question that the number keys answer, when Max went to one, clicked it or is in it. Otherwise it is the first without an answer. */
  const [chosen, setChosen] = useState<string>();
  /** The item whose pictures are open over the page, and the one to start with. */
  const [viewing, setViewing] = useState<Readonly<{ item: string; picture: string }>>();
  /** The version on the screen, by item, where Max switches between them on the page. */
  const [versionAt, setVersionAt] = useState<Readonly<Record<string, number | undefined>>>({});
  const jumpedAt = useRef(-JUMP_MS), arrivedAt = useRef(-TOO_SOON_MS);
  const unanswered = round.items.filter((item) => !isAnswered(answers[item.id]));
  const left = unanswered.length, answered = round.items.length - left;

  const [stepped, setStepped] = useState(steps);
  if (stepped !== steps) {
    // The question stays the same one when Max changes between the steps and the list.
    setStepped(steps);
    if (steps) { const index = round.items.findIndex((item) => item.id === chosen); if (index >= 0) setAt(index); setSelected(new Set()); }
    else setChosen(round.items[at]?.id);
  }

  // On the step with Send there is no question.
  const active = steps ? round.items[at] : round.items.find((item) => item.id === chosen) ?? unanswered[0] ?? round.items.at(-1);

  const cardOf = (item: ReviewItem) => document.getElementById(elementId(round, item));

  // While Max scrolls on, the question on the screen takes the keys. One that is out of sight never does.
  const follow = useEffectEvent(() => {
    if (steps || performance.now() - jumpedAt.current < JUMP_MS || document.activeElement?.matches("input, textarea, select")) return;
    const card = active && cardOf(active);
    if (!card || inSight(card)) return;
    const find = (test: (card: HTMLElement) => boolean) => round.items.find((item) => { const other = cardOf(item); return other && test(other); });
    const read = find(isRead) ?? find(inSight);
    if (read) setChosen(read.id);
  });
  const follows = !steps && current && editable && round.items.length > 1;
  useEffect(() => {
    if (!follows) return;
    let frame = 0;
    const listen = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => follow()); };
    window.addEventListener("scroll", listen, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", listen); };
  }, [follows]);

  // Each step starts at its top.
  const stepBefore = useRef(at);
  useLayoutEffect(() => {
    if (stepBefore.current === at) return;
    stepBefore.current = at;
    arrivedAt.current = performance.now();
    if (steps && current) window.scrollTo({ top: 0, behavior: "instant" });
  }, [steps, current, at]);

  const root = useRef<HTMLDivElement>(null);
  /** Gives the pictures of a step all the height that the rest of it leaves, above the bar with Enter. */
  const fit = useEffectEvent(() => { if (steps && current && active && root.current) fitPictures(root.current, cardOf(active)); });
  // Any change can add or remove a line above the pictures.
  useLayoutEffect(() => fit());
  useEffect(() => {
    if (!steps || !current) return;
    const again = () => fit();
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, [steps, current]);

  const sendStep = useRef<HTMLElement>(null);
  function goToStep(step: number, write = false) {
    setAt(step);
    setSaid("");
    const item = round.items[step];
    // Its place is on the page only after the change.
    requestAnimationFrame(() => (item ? write ? document.getElementById(`${elementId(round, item)}-comment`) : cardOf(item) : sendStep.current)?.focus({ preventScroll: true }));
  }

  function goTo(item: ReviewItem, write = false) {
    if (steps) { goToStep(round.items.indexOf(item), write); return; }
    setChosen(item.id);
    jumpedAt.current = performance.now();
    const focus = () => (write ? document.getElementById(`${elementId(round, item)}-comment`) : cardOf(item))?.focus({ preventScroll: true });
    // Waiting would take the focus away from the next key.
    focus();
    // An answer can change the height of its question, so the page moves after that.
    requestAnimationFrame(() => {
      const card = cardOf(item);
      if (!card || allInSight(card)) return;
      card.scrollIntoView({ block: "start", behavior: scrollBehavior() });
      holdWhileLoading(card);
    });
  }

  // The list opens at the question that was on the screen.
  const listed = useRef(!steps);
  const openList = useEffectEvent(() => { if (current && active) goTo(active); });
  useEffect(() => {
    if (!steps && !listed.current) openList();
    listed.current = !steps;
  }, [steps]);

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
    if (steps) { const index = round.items.findIndex((item) => item.id === first); setAt(index < 0 ? round.items.length : index); }
    requestAnimationFrame(() => document.getElementById(conflictId(round, first))?.scrollIntoView({ block: "start", behavior: scrollBehavior() }));
  }

  /** The next question without an answer, or an earlier one that was left out. */
  function goOn(item: ReviewItem | undefined, except: readonly string[] = []) {
    const rest = unanswered.filter((other) => other !== item && !except.includes(other.id)), from = item ? round.items.indexOf(item) : -1;
    const later = rest.find((other) => round.items.indexOf(other) > from);
    // The steps only go forward. Send lists what was left out.
    const next = steps ? later : later ?? rest[0];
    // A touch screen would cover the question with its keyboard.
    if (next) goTo(next, next.type === "text" && !window.matchMedia("(pointer: coarse)").matches);
    else if (steps) goToStep(round.items.length);
    else if (item) { setChosen(item.id); cardOf(item)?.focus({ preventScroll: true }); }
  }

  /** Saves the answer. One that is complete goes on to the next question, and one that needs words goes to the comment. */
  function answer(item: ReviewItem, next: ReviewAnswer, delay = 0) {
    const before = answers[item.id] ?? EMPTY, picked = next.picks.find((pick) => !before.picks.includes(pick));
    change(item, next, delay);
    if (picked) setMarks((all) => ({ ...all, [item.id]: undefined }));
    // With one version on screen, a pick shows the picked one, so the screen never shows another version than the answer.
    const shown = item.type === "compare" ? item.options.findIndex((option) => option.id === picked) : -1;
    if (shown >= 0) setVersionAt((all) => all[item.id] === undefined ? all : { ...all, [item.id]: shown });
    if (picked && NEEDS_WORDS.includes(picked)) { setChosen(item.id); writeComment(item); return; }
    const agreed = !before.order && next.order && !next.later && next.order.join() === item.options.map((option) => option.id).join();
    if ((picked && !item.multiple) || agreed) goOn(item, selected.has(item.id) ? [...selected].filter((id) => canShareAnswer(item, round.items.find((other) => other.id === id)!)) : []);
  }

  /** A number key answers like a click. */
  function pickByKey(number: number): boolean {
    const option = active && choicesOf(active)[number - 1];
    if (!active || !option) return false;
    setChosen(active.id);
    answer(active, togglePick(active, answers[active.id] ?? EMPTY, option.id));
    return true;
  }

  function writeComment(item: ReviewItem) {
    const field = document.getElementById(`${elementId(round, item)}-comment`);
    // Right away, so that the first letters go into the field and are not taken for shortcuts.
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  }

  /** The place of the version on the screen, or nothing while they are side by side. */
  function versionOf(item: ReviewItem): number | undefined {
    if (!steps) return versionAt[item.id];
    if (versionsOf(item) < 2 || besides[item.id]) return undefined;
    return versionAt[item.id] ?? Math.max(0, item.type === "compare" ? item.options.findIndex((option) => answers[item.id]?.picks.includes(option.id)) : 0);
  }
  function showVersion(item: ReviewItem, version: number | undefined) {
    // A video that goes out of sight must not keep the keys.
    if (document.activeElement instanceof HTMLVideoElement) cardOf(item)?.focus({ preventScroll: true });
    if (!steps) { setVersionAt((before) => ({ ...before, [item.id]: version })); return; }
    setSaid("");
    setBesides((before) => ({ ...before, [item.id]: version === undefined }));
    if (version !== undefined) setVersionAt((before) => ({ ...before, [item.id]: version }));
    if (item.type === "compare") setMarks((before) => ({ ...before, [item.id]: version === undefined ? undefined : item.options[version]?.id }));
  }
  /** What Enter takes in a step. */
  function markOf(item: ReviewItem): string | undefined {
    // In an order, a mark is only the line that moves.
    if (item.multiple || item.type === "order") return undefined;
    const given = answers[item.id]?.picks[0], version = versionOf(item);
    return marks[item.id] ?? given ?? (item.type === "compare" && version !== undefined ? item.options[version]?.id : undefined);
  }

  /** Enter, or the button for it. */
  function decide() {
    if (performance.now() - arrivedAt.current < TOO_SOON_MS) return;
    if (!active) { if (!uploading) requestSend(); return; }
    const given = answers[active.id] ?? EMPTY, mark = markOf(active);
    if (mark && !given.picks.includes(mark)) answer(active, { ...given, picks: [mark] });
    else if (mark && NEEDS_WORDS.includes(mark) && !given.comment.trim() && !given.notes?.length) writeComment(active);
    else if (isAnswered(given) || active.type === "document") goOn(active);
    else if (active.type === "order") answer(active, { ...given, order: active.options.map((option) => option.id) });
    else if (active.type === "text") writeComment(active);
    else setSaid(active.type === "compare" && besides[active.id] && versionsOf(active) > 1 ? "Show one version first, with its number." : "Choose an answer first, with its number. ↓ goes on without one.");
  }

  /** Goes on without an answer, also to the review before or after this one. */
  function step(by: -1 | 1) {
    const next = at + by;
    if (next >= 0 && next <= round.items.length) goToStep(next);
    else if (!onEdge?.(by)) setSaid(by < 0 ? "This is the first question." : "This is the last step.");
  }

  /** The keys of a step. Every one of them does something or says why not. */
  function stepKey(key: string): boolean {
    if (/^[jkufhl?]$/.test(key) || key === "escape") return false;
    setSaid("");
    const given = active && (answers[active.id] ?? EMPTY), versions = active ? versionsOf(active) : 0;
    const nothing = () => setSaid(`${key === "[" ? "←" : key === "]" ? "→" : key.toUpperCase()} does nothing here.`);
    if (key === "up" || key === "down") step(key === "up" ? -1 : 1);
    else if (key === "enter") decide();
    else if (key === "send") {
      const written = active && document.activeElement?.id === `${elementId(round, active)}-comment`;
      if (!active) decide(); else if (written) goOn(active); else goToStep(round.items.length);
    }
    else if (key === "s") setSnoozing(true);
    else if (key === "d") void dismiss();
    else if (key === "i" && round.later) void bringBack();
    else if (!active || !given) { if (key === "r") document.getElementById(`note-${round.id}`)?.focus(); else nothing(); }
    else if (key === "r") writeComment(active);
    else if (key === "c") answer(active, togglePick(active, given, NEEDS_CONTEXT));
    else if (key === "v" && shotsOf(round, active, undefined).length) view(active);
    else if (key === "b" && versions > 1) showVersion(active, versionOf(active) === undefined ? versionAt[active.id] ?? 0 : undefined);
    else if (/^[[\]x]$/.test(key) && versions > 1) { const shown = versionOf(active); showVersion(active, shown === undefined ? key === "[" ? versions - 1 : 0 : (shown + (key === "[" ? -1 : 1) + versions) % versions); }
    else if (/^[[\]+=-]$/.test(key) && active.type === "rate") answer(active, { ...given, score: Math.min(10, Math.max(1, given.score === undefined ? 5 : given.score + (key === "[" || key === "-" ? -1 : 1))) });
    else if (active.type === "order" && /^[1-9]$/.test(key)) {
      const option = [...given.order ?? active.options.map((entry) => entry.id), ...given.later ?? []][Number(key) - 1];
      if (option) setMarks((before) => ({ ...before, [active.id]: option })); else nothing();
    }
    else if (active.type === "order" && (key === "moveup" || key === "movedown" || key === "n")) {
      const option = marks[active.id];
      if (!option) setSaid("Mark a line first, with its number.");
      else answer(active, key === "n" ? setAside(active, given, option) : movedInOrder(active, given, option, key === "moveup" ? -1 : 1));
    }
    else if (/^[1-9]$/.test(key)) {
      const index = Number(key) - 1, option = choicesOf(active)[index];
      if (!option) nothing();
      else if (active.multiple) answer(active, togglePick(active, given, option.id));
      else if (active.type === "compare" && versions > 1 && index < versions) showVersion(active, index);
      else setMarks((before) => ({ ...before, [active.id]: option.id }));
    }
    else if (key === "moveup" || key === "movedown") return false;
    else nothing();
    return true;
  }

  /** Opens the pictures large, from the version on the screen. */
  function view(item: ReviewItem, picture?: string) {
    const version = versionOf(item);
    setViewing({ item: item.id, picture: picture ?? (version === undefined ? "" : item.type === "compare" ? `option-${item.options[version]?.id}` : version ? "after" : "before") });
  }

  /** The page goes on with the version that was on the screen in the large view, so a pick is never for another one. */
  function keepVersion(item: ReviewItem, seen: string | undefined) {
    const version = item.type === "compare" ? item.options.findIndex((option) => seen === `option-${option.id}`) : seen === "before" ? 0 : seen === "after" ? 1 : -1, shown = versionOf(item);
    if (version >= 0 && shown !== undefined && shown !== version) showVersion(item, version);
  }

  useKeys((key) => {
    if (!current || !editable) return false;
    if (busy) { if (steps && key !== "escape") setSaid("Wait until this is done."); return false; }
    if (steps) return stepKey(key);
    // These keys are for one question. When it is out of sight, the first press only shows it.
    if (/^[1-9rcvx]$/.test(key) && active) {
      const card = cardOf(active);
      if (card && !inSight(card)) { goTo(active); return true; }
    }
    if (/^[1-9]$/.test(key)) return pickByKey(Number(key));
    if (key === "[" || key === "]") {
      const item = round.items[(active ? round.items.indexOf(active) : round.items.length) + (key === "]" ? 1 : -1)];
      if (item) goTo(item);
    }
    else if (key === "enter") { if (!left) return false; goOn(active); }
    else if (key === "c") { if (active) answer(active, togglePick(active, answers[active.id] ?? EMPTY, NEEDS_CONTEXT)); }
    else if (key === "x") {
      const count = active ? versionsOf(active) : 0;
      if (!active || count < 2) return false;
      showVersion(active, ((versionAt[active.id] ?? -1) + 1) % count);
    }
    else if (key === "v") { if (!active || !shotsOf(round, active, undefined).length) return false; view(active); }
    else if (key === "r") { if (active) writeComment(active); }
    else if (key === "s") setSnoozing(true);
    else if (key === "i" && round.later) void bringBack();
    else if (key === "d") void dismiss();
    else if (key === "send") {
      // In the comment of one question, the others still wait.
      const written = round.items.find((item) => document.activeElement?.id === `${elementId(round, item)}-comment`);
      if (written && unanswered.some((item) => item !== written)) goOn(written);
      else if (!uploading) requestSend();
    }
    else return false;
    return true;
  });

  function addPictures(item: ReviewItem, files: readonly File[]) {
    drafts.upload(item.id, files).catch((error: unknown) => toast.add({ title: "The file was not added", description: safeErrorMessage(error, "Use a PNG, JPEG, WebP, GIF, MP4 or WebM up to 10 MB."), type: "error" }));
  }

  function requestSend() {
    if (conflicted.length) { goToConflict(conflicted); toast.add({ title: "Choose which version counts first", type: "info" }); return; }
    if (!answered && !note.trim()) { toast.add({ title: "Answer at least one question first", type: "info" }); return; }
    const found = sendProblems(round.items.map((item) => ({ id: item.id, ...(answers[item.id] ? { answer: { ...answers[item.id]!, comment: answers[item.id]!.comment.trim() } } : {}) })));
    setProblems(found);
    const first = round.items.find((item) => found[item.id]);
    if (first) { if (steps) setAt(round.items.indexOf(first)); requestAnimationFrame(() => document.getElementById(`${elementId(round, first)}-comment`)?.focus()); return; }
    // The step with Send already shows what has no answer.
    if (left && !steps) setConfirming(true); else void send();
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

  const viewed = viewing && round.items.find((item) => item.id === viewing.item);
  const unsent = editable ? [] : drafts.unsent();
  const mark = active && steps ? markOf(active) : undefined, given = active && answers[active.id];
  /** What Enter does in this step. */
  const next = !active ? busy ? "Saving…" : "Send" : mark && !given?.picks.includes(mark) ? `${active.type === "compare" && mark !== NONE_OF_THESE ? "Pick " : ""}${choicesOf(active).find((option) => option.id === mark)?.label ?? ""}`
    : isAnswered(given) || active.type === "document" ? "Next" : active.type === "order" ? "This order is right" : active.type === "text" ? "Write the answer" : undefined;
  /** A button that was clicked would keep Enter for itself. */
  function release(event: MouseEvent) {
    const button = event.target instanceof Element ? event.target.closest("button, [role=radio], [role=checkbox]") : null;
    if (steps && event.detail && button && button === document.activeElement && !button.closest("[data-note-editor]")) (active ? cardOf(active) : sendStep.current)?.focus({ preventScroll: true });
  }
  return <div ref={root} onClick={release} className={cn(steps && "flex min-h-[calc(100dvh-3.8125rem)] flex-col max-sm:min-h-[calc(100dvh-10.625rem)]")}>
      {steps ? <div className="mb-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">{heading}<StepTrack items={round.items} answered={(item) => isAnswered(answers[item.id])} at={at} onGo={goToStep} /></div> : null}
      <section aria-label="About this review" className={cn("mb-5 grid gap-3", steps && (at > 0 || (!round.context && !round.link)) && "hidden")}>
        {editable ? null : <RoundOutcome round={round} />}
        {round.context ? <p className="max-w-3xl whitespace-pre-wrap">{round.context}</p> : null}
        {round.link ? <OutsideLink href={round.link} /> : null}
      </section>
      {unsent.length ? <NotSent items={round.items} drafts={new Map(unsent.map((key) => [key, here.get(key) ?? null]))} onDiscard={() => drafts.discard()} /> : null}

      <fieldset disabled={frozen} inert={frozen} className="min-w-0 scroll-mt-32 md:scroll-mt-18">
      <ol className="grid gap-9">
        {/* All questions stay on the page, so the pictures of the next one are there before it is. */}
        {round.items.map((item, index) => <li key={item.id} hidden={steps && index !== at} className={steps ? cn("mx-auto w-full motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-200", stepWidth(item)) : undefined} onPointerDownCapture={() => setChosen(item.id)} onFocusCapture={() => setChosen(item.id)}>
          {editable && conflicts[item.id] ? <ChangedElsewhere id={conflictId(round, item.id)} roundId={round.id} item={item} saved={conflicts[item.id]!.draft} here={answers[item.id] ?? EMPTY} onChoose={(version) => choose(item.id, version)} /> : null}
          <ItemCard key={replaced[item.id] ?? 0} roundId={round.id} item={item} number={!steps && round.items.length > 1 ? index + 1 : undefined} active={current && item === active} eager={current || soon} steps={steps} marked={steps ? marks[item.id] ?? (item.multiple ? undefined : markOf(item)) : undefined} answer={editable ? answers[item.id] ?? EMPTY : item.answer ?? EMPTY} previous={history[item.id]} editable={editable} problem={problems[item.id]}
            selected={selected.has(item.id)} selectable={editable && !steps && round.items.some((other) => other.id !== item.id && canShareAnswer(item, other))}
            onSelect={(on) => setSelected((current) => { const next = new Set(current); if (on) next.add(item.id); else next.delete(item.id); return next; })}
            uploading={uploads.includes(item.id)} onAddPictures={(files) => addPictures(item, files)}
            at={versionOf(item)} onSwitch={(version) => showVersion(item, version)}
            onView={(picture) => view(item, picture || undefined)} onNext={!steps && round.items.length > 1 && unanswered.some((other) => other !== item) ? () => goOn(item) : undefined}
            onChange={(next, delay) => answer(item, next, delay)} onBlur={drafts.saveNow} />
        </li>)}
      </ol>

      {steps ? <section ref={sendStep} hidden={at < round.items.length} tabIndex={-1} aria-labelledby={`send-${round.id}`} className="mx-auto w-full max-w-3xl outline-none motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-200">
        <h3 id={`send-${round.id}`} className="mb-4 text-2xl font-semibold tracking-[-0.012em]">{left === round.items.length ? "Nothing answered yet" : "Send these answers?"}</h3>
        <ul className="border-b">{round.items.map((item, index) => { const given = answers[item.id]; return <li key={item.id} className="border-t"><button type="button" onClick={() => goToStep(index)} className="grid min-h-11 w-full gap-x-6 py-2.5 text-left hover:bg-accent/60 sm:grid-cols-2">
          <span className="text-muted-foreground">{item.title}</span>
          <span className="min-w-0">{isAnswered(given) ? <><span className="font-medium">{answerLabel(item, given!)}</span>{given!.comment ? <span className="line-clamp-2 text-sm whitespace-pre-wrap">{given!.comment}</span> : null}</> : <span className="text-warning">No answer</span>}</span>
        </button></li>; })}</ul>
        {left ? <p className="mt-3 text-sm text-muted-foreground">The agent is told what has no answer. That is not an approval.</p> : null}
      </section> : null}
      {editable && (steps ? at === round.items.length : round.items.length > 1 || note || conflicts[NOTE]) ? <div className={cn("mt-8 grid gap-1.5", steps && "mx-auto max-w-3xl")}>
        {conflicts[NOTE] ? <ChangedElsewhere id={conflictId(round, NOTE)} roundId={round.id} saved={conflicts[NOTE].draft} here={note} onChoose={(version) => choose(NOTE, version)} /> : null}
        <label htmlFor={`note-${round.id}`} className="text-sm font-medium">Anything about the whole review <span className="font-normal text-muted-foreground">(optional)</span></label>
        <Textarea id={`note-${round.id}`} value={note} onChange={(event) => drafts.save(NOTE, event.target.value, COMMENT_SAVE_DELAY_MS)} onBlur={drafts.saveNow} maxLength={4000} rows={2} />
      </div> : !editable && round.note ? <p className="mt-6 whitespace-pre-wrap">{round.note}</p> : null}
      </fieldset>

      {editable && (!steps || at === round.items.length) ? <dl className={cn("mt-6 grid gap-x-4 text-sm sm:grid-cols-[auto_1fr] sm:gap-y-1", steps && "mx-auto max-w-3xl")}>
        <dt className="text-muted-foreground">After you send</dt><dd className="max-sm:mb-2">{round.next}</dd>
        <dt className="text-muted-foreground">Without an answer</dt><dd>{round.ifUnanswered}</dd>
      </dl> : null}

      {editable ? <div data-review-actions={current || undefined} className={cn("z-10 flex flex-wrap items-center gap-x-1 gap-y-1 bg-background", steps ? "mt-auto py-2 before:h-3" : "mt-4 py-3 before:h-5", current && "sticky bottom-0 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:bg-linear-to-t before:from-background")}>
        {round.later
          ? <Button type="button" variant="ghost" className="-ml-2.5 h-11 text-muted-foreground sm:h-9" disabled={busy || uploading} onClick={() => void bringBack()}>Bring back<Key>I</Key></Button>
          : null}
        <Button type="button" variant="ghost" className={cn("h-11 text-muted-foreground sm:h-9", !round.later && "-ml-2.5")} disabled={busy || uploading} onClick={() => setSnoozing(true)}><AlarmClockIcon aria-hidden="true" /><span className={cn(steps && "max-sm:sr-only")}>Snooze</span><Key>S</Key></Button>
        <Button type="button" variant="ghost" className="h-11 text-muted-foreground sm:h-9" disabled={busy || uploading} onClick={() => void dismiss()}><XIcon aria-hidden="true" /><span className={cn(steps && "max-sm:sr-only")}>Dismiss</span><Key>D</Key></Button>
        {/* The picture has the height, so the comment can stand out of sight below the answers. */}
        {steps && active?.pictures.some((picture) => !picture.own) ? <div className="flex items-center gap-1 max-lg:hidden">
          <Button type="button" variant="ghost" className="h-9 text-muted-foreground" onClick={() => writeComment(active)}>{given?.comment ? "Edit comment" : "Comment"}<Key>R</Key></Button>
        </div> : null}
        {steps ? <div className="ml-auto flex min-w-0 items-center justify-end gap-1 max-sm:flex-1 sm:flex-1 sm:basis-80">
          <p role="status" className="mr-2 line-clamp-2 min-w-0 text-sm leading-tight text-muted-foreground max-sm:sr-only">{said}</p>
          <Button type="button" variant="ghost" className="h-11 text-muted-foreground sm:h-9" aria-label="Previous question" disabled={!at} onClick={() => step(-1)}><ArrowUpIcon aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" className="h-11 text-muted-foreground sm:h-9" aria-label="Next question, without an answer" disabled={!active} onClick={() => step(1)}><ArrowDownIcon aria-hidden="true" /></Button>
          <Button type="button" className="h-11 min-w-0 px-4 max-sm:flex-1 sm:h-9 sm:max-w-80" disabled={busy || !next || (!active && (uploading || (!answered && !note.trim())))} onClick={decide}><span className="truncate">{next ?? "Choose an answer"}</span><Key className="bg-background/20 text-current">Enter</Key></Button>
        </div> : <div className="ml-auto flex min-w-0 items-center gap-3">
          {round.items.length > 1 ? <div className="min-w-0 max-sm:hidden"><AnswerBar items={round.items} answered={(item) => isAnswered(answers[item.id])} current={active} onGo={goTo} /></div> : null}
          <p className="text-sm tabular-nums text-muted-foreground" role="status">{round.items.length > 1 ? left ? `${left} left` : "Ready" : null}</p>
          <Button type="button" className="h-11 px-4 sm:h-9" disabled={busy || uploading || (!answered && !note.trim())} onClick={requestSend}>{busy ? "Saving…" : "Send"}<Key className="bg-background/20 text-current">Ctrl ↵</Key></Button>
        </div>}
        {conflicted.length ? <p className="w-full text-xs text-destructive">You also changed this review in another tab or on another device. Choose which version counts, then send.</p>
          : unknown ? <p className="w-full text-xs text-destructive" role="alert">The connection was lost. It is not known yet whether this arrived. Checking until the server answers.</p>
          : failed ? <p className="w-full text-xs text-destructive">{failed}</p>
          : selected.size > 1 ? <p className="w-full text-xs text-muted-foreground">{selected.size} selected. An answer on one goes to all of them.</p> : null}
      </div> : null}
      {round.state === "sent" || round.state === "delivered" ? <Button type="button" variant="outline" className="mt-6" disabled={busy} onClick={() => setFinishing(lastAction(round))}>Mark finished</Button> : null}

    {viewed && viewing ? <PictureViewer title={viewed.title} shots={shotsOf(round, viewed, editable ? answers[viewed.id] ?? EMPTY : undefined, viewing.picture)} first={viewing.picture} answer={(editable ? answers[viewed.id] : viewed.answer) ?? EMPTY} editable={editable && !busy}
      onChange={(next, delay) => answer(viewed, next, delay)} onBlur={drafts.saveNow} onClose={(seen) => { setViewing(undefined); keepVersion(viewed, seen); }}
      onPick={(option) => answer(viewed, { ...togglePick(viewed, EMPTY, option), ...withoutPicks(answers[viewed.id] ?? EMPTY) })} /> : null}
    <SnoozeDialog open={snoozing} onOpenChange={setSnoozing} onSnooze={(until) => void snooze(until)} />
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogContent onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.repeat) { event.preventDefault(); setConfirming(false); void send(); } }}>
        <AlertDialogHeader>
          <AlertDialogTitle>Send with {left} unanswered?</AlertDialogTitle>
          <AlertDialogDescription>The agent is told that you did not answer {left === 1 ? "it" : "them"}. That is not an approval.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep answering</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setConfirming(false); void send(); }}>Send anyway<Key className="bg-background/20 text-current">Ctrl ↵</Key></AlertDialogAction>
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

/** A question with pictures takes all the room there is. */
const stepWidth = (item: ReviewItem) => item.pictures.length ? "max-w-[90rem]" : widthOf({ items: [item] });

/** Item ids repeat between rounds, and the inbox shows many rounds on one page. */
const elementId = (round: Pick<ReviewRound, "id">, item: Pick<ReviewItem, "id">) => `item-${round.id}-${item.id}`;

/** The part of the window between the bar at the top and the one with Send. */
const TOP = 60, BOTTOM = 72;
/** In a low window the picture gets smaller than the first of these only for the answers, and never smaller than the second. */
const SHOT_GOOD = 224, SHOT_MIN = 120;
/** Where it is on the page. An animation does not change it. */
const topOf = (element: HTMLElement) => { let top = 0; for (let at: Element | null = element; at instanceof HTMLElement; at = at.offsetParent) top += at.offsetTop; return top; };
/** Room above the bar, and between the parts below the pictures. The next part must not look out over the bar. */
const GAP = 12, PART_GAP = 8;

/** Sets the height for the pictures of a question: from their place down to the bar, without what must stay in sight below them. */
function fitPictures(root: HTMLElement, card: HTMLElement | null) {
  const shot = card?.querySelector<HTMLElement>("[data-shot]"), bar = root.querySelector<HTMLElement>("[data-review-actions]");
  if (!card || !shot || !bar) return;
  const height = (element: Element | null | undefined) => element instanceof HTMLElement && element.offsetHeight ? element.offsetHeight + PART_GAP : 0;
  const kept = (kind: string) => [...card.querySelectorAll(`[data-below="${kind}"]`)].map(height), sum = (all: readonly number[]) => all.reduce((one, other) => one + other, 0);
  const line = shot.nextElementSibling?.tagName === "P" ? shot.nextElementSibling : null;
  const withAnswers = window.innerHeight - bar.offsetHeight - GAP - topOf(shot) - Math.max(0, ...kept("version")) - sum(kept("")) - height(line);
  const withAll = withAnswers - sum(kept("extra"));
  card.style.setProperty("--shot", `${withAll >= SHOT_GOOD ? withAll : Math.max(SHOT_MIN, Math.min(SHOT_GOOD, withAnswers))}px`);
}
const allInSight = (card: HTMLElement) => { const box = card.getBoundingClientRect(); return box.top >= TOP && box.bottom <= window.innerHeight - BOTTOM; };
/** Max reads about here. The inbox uses the same line to tell which review is the current one. */
const isRead = (card: HTMLElement) => { const box = card.getBoundingClientRect(), line = window.innerHeight * .35; return box.top <= line && box.bottom > line; };
/** Its title is on the screen, or Max is in the middle of it. A strip of its end does not count. */
const inSight = (card: HTMLElement) => { const { top } = card.getBoundingClientRect(); return isRead(card) || (top >= TOP - 24 && top < window.innerHeight - BOTTOM - 48); };

/** A picture that loads during the jump moves the page, so the question goes to its place again, unless Max has moved on. */
function holdWhileLoading(card: HTMLElement) {
  const stop = new AbortController(), { signal } = stop;
  const again = (event: Event) => { if (event.target instanceof HTMLImageElement || event.target instanceof HTMLVideoElement) card.scrollIntoView({ block: "start", behavior: "instant" }); };
  for (const name of ["load", "loadedmetadata"]) document.addEventListener(name, again, { capture: true, signal });
  for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(name, () => stop.abort(), { capture: true, passive: true, signal });
  setTimeout(() => stop.abort(), JUMP_MS);
}

/** The agent's pictures of an item, in the order on screen, or Max's own when `from` is one of them. With an `answer`, versions can be picked. */
function shotsOf(round: Pick<ReviewRound, "id">, item: ReviewItem, answer: ReviewAnswer | undefined, from = ""): readonly Shot[] {
  const own = (answer ?? item.answer)?.pictures ?? [];
  if (own.includes(from)) return own.map((id, index) => ({ id, video: isOwnVideo(id), label: `${isOwnVideo(id) ? "Video" : "Screenshot"} ${index + 1}`, src: pictureAddress(round.id, item.id, id) }));
  return item.pictures.filter((picture) => !picture.own).map((picture) => {
    const index = item.options.findIndex((option) => picture.id === `option-${option.id}`), option = item.options[index];
    return { id: picture.id, video: picture.video === true, label: option?.label ?? picture.label, src: pictureAddress(round.id, item.id, picture.id), ...(option && answer ? { pick: { number: index + 1, option: option.id, on: answer.picks.includes(option.id) } } : {}) };
  });
}

/** How many pictures Max can switch between: the versions of a comparison, or before and after. */
const versionsOf = (item: ReviewItem) => item.type === "compare" ? item.pictures.some((picture) => picture.id.startsWith("option-")) ? item.options.length : 0 : pairOf(item).length;

const withoutPicks = ({ picks: _picks, ...rest }: ReviewAnswer) => rest;

const conflictId = (round: Pick<ReviewRound, "id">, key: string) => `conflict-${round.id}-${key}`;

/** These picks only help with a reason. */
const NEEDS_WORDS = ["change", "cannot", NEEDS_CONTEXT];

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

function ItemCard({ roundId, item, number, active, eager, answer, previous, editable, problem, selected, selectable, uploading, onAddPictures, onSelect, at, onSwitch, onView, onNext, onChange, onBlur, steps, marked }: {
  roundId: string; item: ReviewItem; number: number | undefined; active: boolean; eager: boolean; answer: ReviewAnswer; previous: ReviewHistory[string] | undefined; editable: boolean; problem: string | undefined;
  selected: boolean; selectable: boolean; uploading: boolean; onAddPictures: (files: readonly File[]) => void; onSelect: (on: boolean) => void; at: number | undefined; onSwitch: (at: number | undefined) => void; onView: (picture: string) => void; /** Missing when no other question waits. */ onNext: (() => void) | undefined; onChange: (answer: ReviewAnswer, delay?: number) => void; onBlur: () => void; steps: boolean; marked: string | undefined;
}) {
  const answering = { answer, previous, replies: item.replies, editable, eager, onChange, onBlur };
  const needsWords = answer.picks.some((pick) => NEEDS_WORDS.includes(pick));
  const needsContext = answer.picks.includes(NEEDS_CONTEXT);

  const id = elementId({ id: roundId }, item), choices = choicesOf(item);
  const pick = (option: string) => onChange(togglePick(item, answer, option));

  function paste(event: ClipboardEvent) {
    const files = [...event.clipboardData.files].filter((file) => PICTURE_TYPES.includes(file.type));
    if (!editable || !files.length) return;
    event.preventDefault();
    onAddPictures(files);
  }

  // With pictures to switch between, the question shares its line with the buttons for that.
  const heading = <div className="flex items-start gap-3">
    {number ? <span className={cn("min-w-4 text-sm leading-6 tabular-nums text-muted-foreground", active && "font-semibold text-foreground")}>{editable && isAnswered(answer) ? <CheckIcon className="mt-1 size-4 text-positive" aria-label="Answered" /> : number}</span> : null}
    <div className="min-w-0 flex-1">
      <h3 id={`${id}-title`} className={cn("font-semibold whitespace-pre-wrap", steps ? "text-xl leading-tight tracking-[-0.012em] sm:text-2xl" : "text-base")}>{item.title}</h3>
      {item.body ? <p className="mt-1 text-sm whitespace-pre-wrap text-muted-foreground">{item.body}</p> : null}
    </div>
    {selectable ? <label className="-m-2 flex items-center gap-2 p-2 text-xs text-muted-foreground"><Checkbox checked={selected} onCheckedChange={(checked) => onSelect(checked === true)} />Select</label> : null}
  </div>;
  const before = previous || item.changed ? <div className="grid gap-1 border-l-2 pl-3 text-sm">
    {previous ? <p><span className="text-muted-foreground">You said in round {previous.round}: </span>{[answerLabel(previous, previous.answer), previous.answer.comment].filter(Boolean).join(" · ")}</p> : null}
    {previous?.outcome ? <p><span className="text-muted-foreground">The agent did: </span>{previous.outcome}</p> : null}
    {item.changed ? <p><span className="text-muted-foreground">Changed since: </span>{item.changed}</p> : null}
  </div> : null;
  const paired = !item.brief && pairOf(item).length > 0;
  const inBar = steps && (item.type === "compare" || Boolean(item.brief) || paired), pictured = item.pictures.some((picture) => !picture.own);
  const bar = inBar ? <div className="grid gap-2">{heading}{before}</div> : null;

  // The answers of a comparison stand right below its pictures, before anything else.
  const versions = steps && editable && item.type === "compare" && pictured;
  /** The first click on a version that is not on the screen shows it. One on what is there decides. */
  const choose = (option: string, index: number) => versions && at !== undefined && index < item.options.length && index !== at ? onSwitch(index) : pick(option);
  const answers = choices.length ? <div role="group" data-below={item.type === "compare" && !versions ? undefined : ""} aria-label={`Answer for ${item.title}`} className={cn("grid", steps ? "gap-2" : "-mx-3 gap-0.5", item.type === "rate" && "grid-cols-3", versions ? "grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]" : steps && pictured && choices.length <= 3 && "sm:grid-cols-3")}>
    {choices.map((option, index) => !versions && item.type === "compare" && option.id !== NONE_OF_THESE ? null
      : <Pick key={option.id} number={index + 1} active={active} on={answer.picks.includes(option.id)} marked={marked === option.id} steps={steps} short={versions} onClick={() => choose(option.id, index)} label={option.label} effect={option.effect} recommended={option.id === item.recommended} />)}
  </div> : null;

  return <div role="group" id={id} data-question="" tabIndex={-1} onPaste={paste} aria-labelledby={`${id}-title`} aria-current={(active && number !== undefined) || undefined} className={cn("relative grid scroll-mt-32 gap-3 outline-none md:scroll-mt-18", steps && (item.brief ? "[--shot:max(14rem,calc(100dvh-18rem))]" : "[--shot:max(14rem,calc(100dvh-13rem))]"), active && number !== undefined && "before:absolute before:inset-y-0 before:-left-3 before:w-0.75 before:rounded-full before:bg-primary", selected && "-mx-3 rounded-xl bg-muted/60 p-3")}>
    {inBar ? null : heading}

    {inBar ? null : before}

    {item.pictures.some((picture) => picture.id === "main") ? <PictureReview {...answering} onView={onView} title={item.title} video={item.pictures.find((picture) => picture.id === "main")?.video} id="main" src={pictureAddress(roundId, item.id, "main")} /> : null}
    {item.brief ? <GoAhead {...answering} steps={steps} heading={bar} at={at} onSwitch={onSwitch} onView={onView} roundId={roundId} item={item} /> : null}
    {paired ? <BeforeAfter {...answering} steps={steps} heading={bar} at={at} onSwitch={onSwitch} onView={onView} roundId={roundId} item={item} /> : null}
    {item.type === "compare" ? <Comparison {...answering} steps={steps} heading={item.brief ? null : bar} answers={versions ? answers : undefined} marked={marked} at={at} onSwitch={onSwitch} onView={onView} roundId={roundId} item={item} onPick={pick} /> : null}
    {item.type === "order" ? <OrderReview item={item} answer={answer} editable={editable} marked={marked} onChange={onChange} /> : null}
    {item.document ? <DocumentReview {...answering} title={item.title} document={item.document} /> : null}
    {item.link ? <OutsideLink href={item.link} /> : null}

    {editable ? <>
      {versions ? null : answers}
      {item.multiple ? <p className="-mt-1 text-xs text-muted-foreground">Choose as many as you like.</p> : null}
      {item.type === "rate" ? <div role="group" aria-label={`Score for ${item.title}`} className="flex items-center gap-1">
        {Array.from({ length: 10 }, (_, index) => index + 1).map((score) => <button key={score} type="button" aria-pressed={answer.score === score} aria-label={`${score} out of 10`}
          className="h-9 min-w-0 flex-1 rounded-md border text-xs tabular-nums text-muted-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground"
          onClick={() => { const { score: before, ...rest } = answer; onChange(before === score ? rest : { ...rest, score }); }}>{score}</button>)}
      </div> : null}
      <div className="grid gap-1.5">
        <Textarea id={`${id}-comment`} className="scroll-mb-24" value={answer.comment} onChange={(event) => onChange({ ...answer, comment: event.target.value }, COMMENT_SAVE_DELAY_MS)} onBlur={onBlur} maxLength={4000} rows={item.type === "text" ? 4 : 2}
          aria-label={`${item.type === "text" ? "Answer" : "Comment"} for ${item.title}`} aria-invalid={Boolean(problem) || undefined} placeholder={item.type === "text" ? "Your answer" : answer.picks.includes("change") ? "What should change?" : answer.picks.includes("cannot") ? "What is in the way?" : needsContext ? "What do you need to know?" : item.document ? "Anything about the whole text" : "Comment"} />
        {problem ? <p className="text-sm text-destructive" role="alert">{problem}</p> : null}
      </div>
      <OwnPictures {...answering} onView={onView} roundId={roundId} item={item} uploading={uploading} onAdd={onAddPictures}>
        <button type="button" aria-pressed={needsContext} className="flex min-h-11 w-fit items-center gap-1.5 sm:min-h-9 text-sm text-muted-foreground hover:text-foreground aria-pressed:font-medium aria-pressed:text-foreground" onClick={() => pick(NEEDS_CONTEXT)}>
          {needsContext ? <CheckIcon className="size-3.5" aria-hidden="true" /> : null}I need more context{active ? <Key>C</Key> : null}
        </button>
        {onNext && (item.multiple || item.type === "text" || item.type === "order" || needsWords) ? <Button type="button" variant="outline" size="sm" className="ml-auto max-sm:h-11" onClick={onNext}>Next question<Key>{item.type === "text" || needsWords ? "Ctrl ↵" : "→"}</Key></Button> : null}
      </OwnPictures>
    </> : <div className="grid gap-1 text-sm">
      {item.answer?.pictures ? <OwnPictures {...answering} onView={onView} roundId={roundId} item={item} uploading={false} onAdd={onAddPictures} /> : null}
      <p className="font-medium">{isAnswered(item.answer) ? answerLabel(item, item.answer!) || "Comment only" : "Not answered"}</p>
      {item.answer?.comment ? <p className="whitespace-pre-wrap">{item.answer.comment}</p> : null}
      {item.outcome ? <p className="mt-1 border-l-2 border-positive pl-3"><span className="text-muted-foreground">Agent: </span>{item.outcome}</p> : null}
    </div>}
  </div>;
}

function Pick({ number, active, on, marked, steps, short = false, label, effect, recommended, onClick }: { number: number; active: boolean; on: boolean; /** Enter takes this one. */ marked: boolean; steps: boolean; /** Several stand on one line, so it takes less room. */ short?: boolean; label: string; effect?: string | undefined; recommended: boolean; onClick: () => void }) {
  return <button type="button" aria-pressed={on} onClick={onClick} className={cn("group flex min-h-11 items-start gap-3 rounded-lg px-3 py-2.5 text-left text-[0.9375rem] leading-5 hover:bg-accent/60 aria-pressed:bg-accent", steps && "border", short && "gap-2 py-2", marked && "border-foreground ring-1 ring-foreground")}>
    <span aria-hidden="true" className={cn("grid size-5 shrink-0 place-items-center rounded-sm bg-foreground/10 font-mono text-[0.6875rem] font-medium text-muted-foreground", active && "text-foreground", on && "bg-primary text-primary-foreground")}>
      {on ? <CheckIcon className="size-3.5" /> : <><span className="max-lg:hidden">{number}</span><span className="size-1.5 rounded-full bg-current opacity-50 lg:hidden" /></>}
    </span>
    <span className="min-w-0 flex-1"><span className="font-medium">{label}</span>{recommended && short ? <span className="ml-1.5 text-xs text-muted-foreground">Agent's pick</span> : null}{effect ? <span className={cn("mt-0.5 block text-sm text-muted-foreground", short && "max-sm:hidden")}>{effect}</span> : null}</span>
    {recommended && !short ? <span className="shrink-0 text-sm text-muted-foreground">Agent's pick</span> : null}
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
