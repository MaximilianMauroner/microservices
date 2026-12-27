import { Link, useRouter } from "@tanstack/react-router";
import { CheckIcon, KeyboardIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { NativeSelect } from "../../platform/ui/components/ui/native-select.js";
import { toast } from "../../platform/ui/components/ui/toast.js";
import { safeErrorMessage } from "../../platform/ui/lib/error-message.js";
import { useRefresh } from "../../platform/ui/lib/use-refresh.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { isStuck, NO_PROJECT, REVIEW_CATEGORIES, UNDO_MS, type InboxRound, type ReviewCategory, type ReviewHistory, type ReviewRound } from "./domain.js";
import { folderOf, FOLDERS, isFresh, RoundList, Section, type Folder } from "./inbox.js";
import { Key, ShortcutsDialog, useKeys } from "./keys.js";
import { failedOr, Unclear } from "./act.js";
import { ModeButton, setAnswerMode, useAnswerMode } from "./mode.js";
import { describe, widthOf, NOTICE_MS, NotUndone, RoundFacts, RoundView, takeBack, type Handled } from "./round.js";
import { getReviewInbox } from "./server-functions.js";
import { formatWhen, useNow } from "./time.js";

export type Feed = Readonly<{ rounds: readonly InboxRound[]; waiting: readonly Readonly<{ round: ReviewRound; history: ReviewHistory }>[]; /** When this page asked for it, in milliseconds since it opened. The server's first feed has 0. */ startedAt: number }>;

/** Agents post at any time, so a new round shows up while the inbox is open. */
const REFRESH_MS = 10_000;
/** With only a few rounds, choosing a kind is slower than scrolling. */
const FILTER_FROM = 6;
/** The page scrolls by itself for about this long after a jump. The review that Max went to stays the current one. */
const JUMP_MS = 700;

/** A repository name never starts with a colon. */
const ALL = ":all", WITHOUT_PROJECT = ":none";
const projectValue = (round: Pick<InboxRound, "project">) => round.project ?? WITHOUT_PROJECT;
const LEFT = { sent: "Sent", snoozed: "Snoozed", dismissed: "Dismissed" } as const;

type Left = Handled & Readonly<{ title: string; /** A feed that was asked for after this moment knows better. */ at: number }>;

/** What changed since the page loaded, without loading every round again. */
const signature = (rounds: readonly InboxRound[]) => rounds.map((round) => [round.id, round.state, round.later, round.unread].join()).join(";");

/** Every waiting review on one page. Max answers one, and the page moves on to the next until none is left. */
export function ReviewFeed({ feed, folder, reload }: { feed: Feed; folder: Folder; /** Gets a new feed. The page keeps the one it has when that fails. */ reload: () => Promise<void> }) {
  const router = useRouter();
  const now = useNow(feed);
  const mode = useAnswerMode(), steps = mode === "steps";
  const [chosenProject, setProject] = useState<string>(ALL), [chosenKind, setKind] = useState<ReviewCategory | typeof ALL>(ALL);
  /** A new round goes to the end, so nothing moves while Max answers. */
  const [order, setOrder] = useState<readonly string[]>(() => feed.waiting.map(({ round }) => round.id));
  const [left, setLeft] = useState<ReadonlyMap<string, Left>>(() => new Map());
  const [chosen, setChosen] = useState<string>();
  const [help, setHelp] = useState(false);
  /** The round whose Undo is in the header. A message at the bottom would cover Send of the next review. */
  const [notice, setNotice] = useState<string>();
  /** The reply to an Undo was lost. */
  const [unknown, setUnknown] = useState(false);
  const jump = useRef<string>(undefined), jumpedAt = useRef(-JUMP_MS), undoable = useRef<string[]>([]), byPointer = useRef(false);
  /** The folder that was asked for, so that F pressed twice goes two folders on. */
  const asked = useRef(folder);
  useEffect(() => { asked.current = folder; }, [folder]);

  const projects = [...new Set([...feed.rounds, ...feed.waiting.map(({ round }) => round)].map(projectValue))].sort((a, b) => Number(a === WITHOUT_PROJECT) - Number(b === WITHOUT_PROJECT) || a.localeCompare(b));
  // The last round of a project or a kind can leave the inbox, so the page goes back to everything.
  const project = projects.includes(chosenProject) ? chosenProject : ALL;
  const inProject = <T extends Pick<InboxRound, "project">>(round: T) => project === ALL || projectValue(round) === project;
  const unanswered = new Map(feed.waiting.filter(({ round }) => !left.has(round.id)).map((entry) => [entry.round.id, entry]));
  const waiting = new Map([...unanswered].filter(([, { round }]) => inProject(round)));
  const kinds = (Object.keys(REVIEW_CATEGORIES) as ReviewCategory[]).filter((kind) => [...waiting.values()].some(({ round }) => round.category === kind));
  const kind = chosenKind !== ALL && kinds.includes(chosenKind) ? chosenKind : ALL;
  const ids = [...order, ...feed.waiting.map(({ round }) => round.id).filter((id) => !order.includes(id))];
  const open = ids.filter((id) => waiting.has(id) && (kind === ALL || waiting.get(id)!.round.category === kind));
  const current = chosen && open.includes(chosen) ? chosen : open[0];

  const listed = feed.rounds.filter(inProject), inFolder = (name: Folder) => listed.filter((round) => folderOf(round) === name);
  const counts: Record<Folder, number> = { inbox: waiting.size, snoozed: inFolder("snoozed").length, agents: inFolder("agents").length, done: inFolder("done").length };
  const stuck = now === undefined ? [] : listed.filter((round) => isStuck(round, now)), fresh = listed.filter(isFresh).length;

  useRefresh(() => {
    void getReviewInbox().then((rounds) => { if (signature(rounds) !== signature(feed.rounds) || [...left.values()].some((entry) => entry.at > feed.startedAt)) return reload(); }).catch(() => undefined);
  }, REFRESH_MS);

  // A round that was handled stays a line that says what happened. When a later feed still lists it, it waits again: a snooze ended, or it was taken back in another tab.
  useEffect(() => {
    const listedNow = new Set(feed.waiting.map(({ round }) => round.id));
    setOrder((before) => [...before, ...[...listedNow].filter((id) => !before.includes(id))]);
    setLeft((before) => new Map([...before].flatMap(([id, entry]) => listedNow.has(id) && feed.startedAt >= entry.at ? [] : [[id, entry]])));
  }, [feed]);

  // Runs once the answered review has shrunk to a line, so the page lands on the next one.
  useLayoutEffect(() => {
    const target = jump.current;
    if (target === undefined) return;
    jump.current = undefined;
    jumpedAt.current = performance.now();
    const article = target ? document.getElementById(`review-${target}`) : null;
    if (steps) { window.scrollTo({ top: 0, behavior: "instant" }); article?.focus({ preventScroll: true }); }
    else if (article) { article.scrollIntoView({ block: "start" }); article.focus({ preventScroll: true }); } else window.scrollTo({ top: 0 });
  });

  // While Max scrolls, the review that he reads is the current one.
  useEffect(() => {
    // In the steps only the current one is on the page.
    if (steps) return;
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (performance.now() - jumpedAt.current < JUMP_MS || document.activeElement?.matches("input, textarea, select")) return;
        const line = window.innerHeight * .35;
        const read = [...document.querySelectorAll<HTMLElement>("[data-review]")].find((article) => { const box = article.getBoundingClientRect(); return box.top <= line && box.bottom > line; });
        if (read) setChosen(read.dataset.review);
      });
    };
    window.addEventListener("scroll", follow, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", follow); };
  }, [steps]);

  useEffect(() => {
    if (!notice) return;
    const entry = left.get(notice);
    const timer = setTimeout(() => setNotice(undefined), entry ? NOTICE_MS - entry.agoMs - (performance.now() - entry.at) : 0);
    return () => clearTimeout(timer);
  }, [notice, left]);

  /** A select takes letters for itself, so after a choice with the mouse the shortcuts get them back. */
  function release(select: HTMLSelectElement) { if (byPointer.current) select.blur(); }

  /** An empty id is the top of the page. */
  function goTo(id: string) { jump.current = id; setChosen(id || open[0]); setHelp(false); }
  function openFolder(next: Folder) { asked.current = next; jump.current = ""; void router.navigate({ to: "/reviews", search: next === "inbox" ? {} : { folder: next }, resetScroll: false }); }

  function finished(round: ReviewRound, handled: Handled) {
    const at = open.indexOf(round.id), next = open[at + 1] ?? open.find((id) => id !== round.id) ?? "";
    undoable.current.push(round.id);
    setLeft((before) => new Map(before).set(round.id, { ...handled, title: round.title, at: performance.now() }));
    setNotice(handled.agoMs < NOTICE_MS ? round.id : undefined);
    goTo(next);
    // The refresh tries again when this fails.
    reload().catch(() => undefined);
  }

  /** U takes back the last one for as long as the server would. A later U would hit a review that Max has long moved on from. */
  async function undo(id = undoable.current.at(-1)) {
    const last = id === undefined ? undefined : left.get(id), entry = last && performance.now() - last.at + last.agoMs < UNDO_MS ? last : undefined;
    if (id === undefined || !entry) { toast.add({ title: "Nothing to undo", type: "info" }); return; }
    undoable.current = undoable.current.filter((other) => other !== id);
    setNotice(undefined);
    try {
      await takeBack(id, entry, () => setUnknown(true)).finally(() => setUnknown(false));
      // The new feed can already show the review again. When it does not load, the next refresh brings the review back.
      setLeft((before) => new Map(before).set(id, { ...entry, at: performance.now() }));
      try { await reload(); } catch { toast.add({ title: "Undone. The review is back once you are online again.", type: "info" }); return; }
      setLeft((before) => { const next = new Map(before); next.delete(id); return next; });
      if (folder !== "inbox") openFolder("inbox");
      goTo(id);
    } catch (error) {
      const last = error instanceof NotUndone ? error.last : undefined;
      if (error instanceof Unclear) reload().catch(() => undefined);
      if (last) {
        setLeft((before) => new Map(before).set(id, { ...entry, id: last }));
        undoable.current.push(id);
        if (performance.now() - entry.at + entry.agoMs < NOTICE_MS) setNotice(id);
      }
      toast.add({ title: failedOr("This was not undone", error), description: safeErrorMessage(error, "Check your connection and try again."), type: "error" });
    }
  }

  /** The review before or after the current one. */
  function goBy(by: -1 | 1): boolean {
    const next = current && open[open.indexOf(current) + by];
    if (next) goTo(next);
    return Boolean(next);
  }

  useKeys((key) => {
    if (key === "j" || key === "k") {
      if (folder !== "inbox") {
        const rows = [...document.querySelectorAll<HTMLElement>("[data-review-row]")].filter((row) => row.checkVisibility?.() ?? true);
        const from = rows.indexOf(document.activeElement as HTMLElement);
        rows[from < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, from + (key === "j" ? 1 : -1)))]?.focus();
        return rows.length > 0;
      }
      if (!current) return false;
      if (!goBy(key === "j" ? 1 : -1) && key === "k" && !steps) goTo("");
    }
    else if (key === "u") void undo();
    else if (key === "f") { const names = Object.keys(FOLDERS) as Folder[]; openFolder(names[(names.indexOf(asked.current) + 1) % names.length]!); }
    else if (key === "h" || key === "escape") { if (folder !== "inbox") openFolder("inbox"); else if (key === "h" || !steps) goTo(""); }
    else if (key === "l" && folder === "inbox") { jump.current = steps ? current : ""; setAnswerMode(steps ? "list" : "steps"); }
    else if (key === "?") setHelp(true);
    else return false;
    return true;
  });

  const filters = projects.length > 1 || (folder === "inbox" && (kind !== ALL || (waiting.size >= FILTER_FROM && kinds.length > 1))) ? <div className={cn("flex flex-wrap gap-2", steps ? "min-w-0 max-sm:max-w-36 max-sm:flex-1" : "mx-auto max-w-3xl pt-4")}>
      {projects.length > 1 ? <NativeSelect aria-label="Project" className="w-40 max-sm:min-w-0 max-sm:flex-1" value={project} onPointerDown={() => { byPointer.current = true; }} onKeyDown={() => { byPointer.current = false; }} onChange={(event) => { setProject(event.currentTarget.value); release(event.currentTarget); }}>
        <option value={ALL}>All projects</option>
        {projects.map((value) => <option key={value} value={value}>{value === WITHOUT_PROJECT ? NO_PROJECT : value}</option>)}
      </NativeSelect> : null}
      {folder === "inbox" && (kind !== ALL || (waiting.size >= FILTER_FROM && kinds.length > 1)) ? <NativeSelect aria-label="Kind of request" className="w-40 max-sm:min-w-0 max-sm:flex-1" value={kind} onPointerDown={() => { byPointer.current = true; }} onKeyDown={() => { byPointer.current = false; }} onChange={(event) => { setKind(event.currentTarget.value as ReviewCategory | typeof ALL); release(event.currentTarget); }}>
        <option value={ALL}>All kinds</option>
        {kinds.map((name) => <option key={name} value={name}>{REVIEW_CATEGORIES[name]} ({[...waiting.values()].filter(({ round }) => round.category === name).length})</option>)}
      </NativeSelect> : null}
    </div> : null;

  return <div className="mx-auto max-w-[90rem]">
    <header className="sticky top-13 z-20 -mx-3 border-b bg-background px-3 py-2 md:top-0">
      <div className={cn("mx-auto flex flex-wrap items-center gap-x-4 gap-y-1", !steps && "max-w-3xl")}>
        <h1 className="text-lg max-sm:mr-auto font-semibold tracking-[-0.01em]">{folder !== "inbox" ? FOLDERS[folder] : waiting.size ? `${waiting.size} to go` : "Reviews"}</h1>
        <div role="status" className="flex min-h-9 min-w-0 items-center text-sm sm:mr-auto">{unknown ? <span className="text-muted-foreground">Not known yet whether this was undone. Checking…</span> : notice && left.has(notice) ? <><span className="truncate text-muted-foreground">{describe(left.get(notice)!)}</span>
          <Button type="button" variant="ghost" size="sm" className="font-semibold max-sm:h-11" onClick={() => void undo(notice)}>Undo<Key>U</Key></Button></> : null}</div>
        {steps ? filters : null}
        <nav aria-label="Review folders" className="-mx-2 flex max-sm:order-last max-sm:w-full">
          {(Object.keys(FOLDERS) as Folder[]).map((name) => <Link key={name} to="/reviews" search={name === "inbox" ? {} : { folder: name }} activeOptions={{ exact: true, includeSearch: true }}
            className="flex min-h-11 pointer-coarse:min-h-12 items-center gap-1 rounded-md px-2 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground sm:min-h-9">
            {FOLDERS[name]}{name === "done" ? fresh ? <span className="rounded-full bg-positive/15 px-1.5 text-xs leading-5 font-semibold tabular-nums text-positive">{fresh}<span className="sr-only"> new</span></span> : null
              : counts[name] ? <span className="font-normal tabular-nums opacity-70">{counts[name]}</span> : null}
          </Link>)}
        </nav>
        {folder === "inbox" && open.length ? <ModeButton mode={mode} /> : null}
        <Button type="button" variant="ghost" size="icon-sm" className="hidden text-muted-foreground lg:inline-flex" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={() => setHelp(true)}><KeyboardIcon aria-hidden="true" /></Button>
      </div>
    </header>

    {steps ? null : filters}

    {folder !== "inbox" ? <div className="mx-auto max-w-3xl pt-4">{counts[folder] ? <RoundList rounds={inFolder(folder)} /> : <p className="py-16 text-center text-muted-foreground">Nothing here.</p>}</div> : null}
    <div hidden={folder !== "inbox"}>
      {/* A review that a filter or a folder hides stays on the page, so nothing that Max wrote in it is lost. */}
      <ol hidden={!open.length} className="[&>li:not([hidden])~li:not([hidden])]:border-t">
        {ids.map((id) => {
          const entry = unanswered.get(id), done = left.get(id);
          if (done) return <li key={id} hidden={steps} className="mx-auto flex max-w-3xl items-center gap-3 py-3 text-sm text-muted-foreground"><CheckIcon className="size-4 shrink-0 text-positive" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{done.title}</span>{LEFT[done.kind]}</li>;
          if (!entry) return null;
          const { round, history } = entry;
          const heading = <div className={cn(steps && "flex min-w-0 flex-wrap items-baseline gap-x-3")}>
            <p className={cn("text-sm text-muted-foreground", steps && "order-last max-sm:hidden")}><RoundFacts round={round} /></p>
            <h2 id={`review-title-${id}`} className={cn("font-semibold", steps ? "text-base" : "mt-1 mb-2 text-xl leading-snug tracking-[-0.012em]")}>{round.title}</h2>
          </div>;
          return <li key={id} hidden={!open.includes(id) || (steps && id !== current)}>
            <article id={`review-${id}`} data-review={id} tabIndex={-1} aria-labelledby={`review-title-${id}`} aria-current={id === current || undefined} onPointerDownCapture={() => setChosen(id)} onFocusCapture={() => setChosen(id)}
              className={cn("mx-auto scroll-mt-35 outline-none transition-opacity duration-150 motion-reduce:transition-none sm:scroll-mt-26 md:scroll-mt-13", steps ? "pt-2" : cn("pt-8 pb-4", widthOf(round)), id !== current && "opacity-55 hover:opacity-80")}>
              {steps ? null : heading}
              <RoundView round={round} history={history} current={folder === "inbox" && id === current} steps={steps} heading={heading} soon={steps && open[open.indexOf(current ?? "") + 1] === id} onEdge={goBy} onDone={(handled) => finished(round, handled)} reload={reload} />
            </article>
          </li>;
        })}
      </ol>
      {open.length ? null : <AllDone feed={feed} now={now} filtered={feed.waiting.some(({ round }) => !left.has(round.id))} onAll={() => { setProject(ALL); setKind(ALL); }} />}
      <div className="mx-auto max-w-3xl">
        {stuck.length && (!steps || !open.length) ? <Section title="No report for a day" count={stuck.length}><RoundList rounds={stuck} /></Section> : null}
      </div>
      {/* Room below, so the last review can also reach the top. */}
      {open.length && !steps ? <div aria-hidden="true" className="h-[45vh]" /> : null}
    </div>
    <ShortcutsDialog mode={mode} open={help} onOpenChange={setHelp} />
  </div>;
}

function AllDone({ feed, now, filtered, onAll }: { feed: Feed; now: number | undefined; filtered: boolean; onAll: () => void }) {
  const agents = feed.rounds.filter((round) => folderOf(round) === "agents").length;
  const next = feed.rounds.flatMap((round) => folderOf(round) === "snoozed" && round.snoozedUntil ? [round.snoozedUntil] : []).sort()[0];
  return <div role="status" className="grid justify-items-center gap-2 py-24 text-center">
    <CheckIcon className="size-9 text-positive" aria-hidden="true" />
    <p className="text-2xl font-semibold tracking-[-0.01em]">{filtered ? "Nothing left here" : "All done"}</p>
    {filtered ? <Button type="button" variant="outline" className="mt-2" onClick={onAll}>Show all reviews</Button>
      : <p className="text-muted-foreground">{[agents ? `${agents} with agents` : "No agent is waiting for you", next && now !== undefined ? `next snoozed review: ${formatWhen(next, now)}` : ""].filter(Boolean).join(" · ")}</p>}
  </div>;
}
