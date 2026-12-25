import { Link } from "@tanstack/react-router";
import { CheckIcon, ChevronRight, EyeIcon, HandIcon, ListChecksIcon, SplitIcon, TextIcon, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { NativeSelect } from "../../platform/ui/components/ui/native-select.js";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { isStuck, isWaiting, NO_PROJECT, REVIEW_CATEGORIES, type InboxRound, type ReviewCategory } from "./domain.js";
import { formatAgo, useNow } from "./time.js";

const CATEGORY_ICONS: Record<ReviewCategory, LucideIcon> = { go: CheckIcon, decide: SplitIcon, read: TextIcon, look: EyeIcon, do: HandIcon };
/** With only a few rounds, choosing a kind is slower than reading the list. */
const FILTER_FROM = 6;

/** A repository name never starts with a colon. */
const ALL_PROJECTS = ":all", WITHOUT_PROJECT = ":none";
const projectValue = (round: InboxRound) => round.project ?? WITHOUT_PROJECT;

/** What Max has to act on stays open. The rest is one row of names and counts. */
export function ReviewInbox({ rounds }: { rounds: readonly InboxRound[] }) {
  const now = useNow(rounds);
  const [chosenProject, setChosenProject] = useState<string>(ALL_PROJECTS);
  const projects = [...new Set(rounds.map(projectValue))].sort((a, b) => Number(a === WITHOUT_PROJECT) - Number(b === WITHOUT_PROJECT) || a.localeCompare(b));
  // The last round of a project can leave the inbox, so the list goes back to everything.
  const project = projects.includes(chosenProject) ? chosenProject : ALL_PROJECTS;
  const all = project === ALL_PROJECTS ? rounds : rounds.filter((round) => projectValue(round) === project);
  const [chosen, setChosen] = useState<ReviewCategory | "all">("all");
  const [unfolded, setUnfolded] = useState<string>();
  const waiting = all.filter(isWaiting), blocked = waiting.filter((round) => round.blocking).length;
  const count = (category: ReviewCategory) => waiting.filter((round) => round.category === category).length;
  const categories = (Object.keys(REVIEW_CATEGORIES) as ReviewCategory[]).filter(count);
  const filtered = waiting.length >= FILTER_FROM && categories.length > 1;
  // Answering the last round of a category removes its chip, so the list goes back to everything.
  const category = filtered && chosen !== "all" && categories.includes(chosen) ? chosen : "all";

  const stuck = all.filter((round) => now !== undefined && isStuck(round, now));
  const results = all.filter((round) => round.state === "done" && round.unread);
  const folds = [
    { title: "Later", rounds: all.filter((round) => round.state === "open" && round.later) },
    { title: "With the agent", rounds: all.filter((round) => (round.state === "sent" || round.state === "delivered") && !stuck.includes(round)) },
    { title: "Finished", rounds: all.filter((round) => round.state === "cancelled" || (round.state === "done" && !round.unread)) }
  ].filter((fold) => fold.rounds.length);
  const open = folds.find((fold) => fold.title === unfolded);

  return <div className="grid max-w-4xl grid-cols-1 gap-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-2xl leading-tight font-semibold tracking-[-0.01em]">
        {waiting.length ? `${waiting.length} ${waiting.length === 1 ? "needs" : "need"} you` : "Nothing needs you"}
        {blocked ? <>, <span className="text-warning">{blocked} {blocked === 1 ? "agent is" : "agents are"} waiting</span></> : null}
      </p>
      {projects.length > 1 ? <NativeSelect aria-label="Project" className="w-48" value={project} onChange={(event) => setChosenProject(event.currentTarget.value)}>
        <option value={ALL_PROJECTS}>All projects</option>
        {projects.map((value) => <option key={value} value={value}>{value === WITHOUT_PROJECT ? NO_PROJECT : value}</option>)}
      </NativeSelect> : null}
    </div>
    {filtered ? <Segmented label="Kind of request" className="flex w-fit flex-wrap" itemClassName="shrink-0" value={category} onValue={setChosen} options={[["all", "All"], ...categories.map((name) => [name, <>{REVIEW_CATEGORIES[name]} <span className="tabular-nums opacity-70">{count(name)}</span></>] as const)]} /> : null}
    {waiting.length ? <Section title="Needs you" count={waiting.length}><RoundList rounds={category === "all" ? waiting : waiting.filter((round) => round.category === category)} now={now} /></Section> : null}
    {stuck.length ? <Section title="No report for a day" count={stuck.length}><RoundList rounds={stuck} now={now} /></Section> : null}
    {results.length ? <Section title="New results" count={results.length}><RoundList rounds={results} now={now} /></Section> : null}
    {folds.length ? <div className="grid grid-cols-1 gap-2">
      <div className="-ml-2 flex flex-wrap gap-x-1">
        {folds.map((fold) => <button key={fold.title} type="button" aria-expanded={fold === open} onClick={() => setUnfolded(fold === open ? undefined : fold.title)}
          className="group flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:font-medium aria-expanded:text-foreground sm:min-h-9">
          <ChevronRight aria-hidden="true" className="size-4 transition-transform group-aria-expanded:rotate-90 motion-reduce:transition-none" />{fold.title} <span className="tabular-nums">{fold.rounds.length}</span>
        </button>)}
      </div>
      {open ? <section aria-label={open.title}><RoundList rounds={open.rounds} now={now} /></section> : null}
    </div> : null}
  </div>;
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return <section aria-label={title}>
    <h2 className="mb-2 text-sm font-semibold">{title} <span className="font-normal text-muted-foreground">{count}</span></h2>
    {children}
  </section>;
}

function RoundList({ rounds, now }: { rounds: readonly InboxRound[]; now: number | undefined }) {
  return <ul className="divide-y overflow-hidden rounded-xl border bg-card">
    {rounds.map((round) => {
      const Icon = CATEGORY_ICONS[round.category] ?? ListChecksIcon;
      const blocks = isWaiting(round) && round.blocking;
      const time = round.closedAt ?? round.sentAt ?? round.createdAt;
      return <li key={round.id}>
        <Link to="/reviews/$roundId" params={{ roundId: round.id }} preload="intent" className={cn("flex min-h-16 items-center gap-3 px-3.5 py-3 hover:bg-accent focus-visible:bg-accent", blocks && "shadow-[inset_3px_0_var(--warning)]")}>
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted"><Icon className="size-4.5" role="img" aria-label={REVIEW_CATEGORIES[round.category]} /></span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-[0.9375rem] leading-snug font-semibold">{round.title}</span>
            <span className="mt-0.5 line-clamp-2 text-sm sm:line-clamp-1 text-muted-foreground"><RoundLine round={round} /></span>
          </span>
          <span className="grid shrink-0 justify-items-end gap-1 text-xs tabular-nums text-muted-foreground">
            {round.state === "open" && round.answered.length > 1 && round.answered.some(Boolean) ? <span className="flex w-16 gap-0.5" role="img" aria-label={`${round.answered.filter(Boolean).length} of ${round.answered.length} answered`}>
              {round.answered.map((answered, index) => <span key={index} className={cn("h-1.5 flex-1 rounded-full bg-border", answered && "bg-positive")} />)}
            </span> : null}
            {blocks ? <span className="font-semibold text-warning">Agent waits</span> : <time dateTime={time} title={formatDateTime(time)}>{now === undefined ? "" : formatAgo(time, now)}</time>}
          </span>
        </Link>
      </li>;
    })}
  </ul>;
}

/** What to do in an open round, and what came of the others. */
function RoundLine({ round }: { round: InboxRound }) {
  const project = <> · {round.project ?? NO_PROJECT}</>;
  if (round.state === "open") return <><span className="font-medium text-foreground">{round.ask}</span>{project}</>;
  if (round.state === "cancelled") return <>Cancelled{project}</>;
  if (round.state === "done") return round.result ? <>{round.project ?? NO_PROJECT} · <span className="font-medium text-positive">Done:</span> {round.result}</> : <>Finished without a report{project}</>;
  return <>{round.state === "sent" ? "On its way to the agent" : "The agent has your answers"}{project}</>;
}
