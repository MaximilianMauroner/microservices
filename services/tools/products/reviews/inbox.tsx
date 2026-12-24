import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { LocalTimestamp } from "../../platform/ui/components/local-time.js";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { Badge } from "../../platform/ui/components/ui/badge.js";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { isStuck, isWaiting, REVIEW_CATEGORIES, type ReviewCategory, type ReviewRoundSummary } from "./domain.js";

/** Rounds by who has to act next. Stuck rounds are answers no agent has reported on for a day. */
export function ReviewInbox({ rounds: all }: { rounds: readonly ReviewRoundSummary[] }) {
  // The server and the browser read different clocks, so the browser decides what is stuck after it loads.
  const [now, setNow] = useState<number>();
  useEffect(() => setNow(Date.now()), [all]);
  const [chosen, setChosen] = useState<ReviewCategory | "all">("all");
  const waiting = (category: ReviewCategory) => all.filter((round) => isWaiting(round) && round.category === category).length;
  const categories = (Object.keys(REVIEW_CATEGORIES) as ReviewCategory[]).filter((category) => waiting(category));
  // Answering the last round of a category removes its chip, so the list goes back to everything.
  const category = chosen !== "all" && categories.includes(chosen) ? chosen : "all";
  const rounds = category === "all" ? all : all.filter((round) => round.category === category);
  const stuck = rounds.filter((round) => now !== undefined && isStuck(round, now));
  const open = rounds.filter(isWaiting);
  const later = rounds.filter((round) => round.state === "open" && round.later);
  const working = rounds.filter((round) => (round.state === "sent" || round.state === "delivered") && !stuck.includes(round));
  const finished = rounds.filter((round) => round.state === "done" || round.state === "cancelled");
  return <div className="grid max-w-4xl gap-6">
    {categories.length > 1 ? <Segmented label="Kind of request" className="flex w-fit flex-wrap" itemClassName="shrink-0" value={category} onValue={setChosen} options={[["all", "All"], ...categories.map((name) => [name, <>{REVIEW_CATEGORIES[name]} <span className="tabular-nums opacity-70">{waiting(name)}</span></>] as const)]} /> : null}
    <RoundList title="Waiting for you" rounds={open} empty="Nothing to answer. Agents post here when they need your judgement." />
    {later.length ? <RoundList title="Later" rounds={later} /> : null}
    {stuck.length ? <RoundList title="Stuck" hint="You answered more than 24 hours ago, and no agent has said what it did." rounds={stuck} /> : null}
    {working.length ? <RoundList title="With the agent" rounds={working} /> : null}
    {finished.length ? <RoundList title="Finished" rounds={finished} collapsed /> : null}
  </div>;
}

function RoundList({ title, hint, rounds, empty, collapsed }: { title: string; hint?: string; rounds: readonly ReviewRoundSummary[]; empty?: string; collapsed?: boolean }) {
  const heading = <h2 className="text-sm font-semibold">{title} {rounds.length ? <span className="font-normal text-muted-foreground">{rounds.length}</span> : null}</h2>;
  const list = <ul className="divide-y overflow-hidden rounded-xl border bg-card">
    {rounds.length ? rounds.map((round) => <li key={round.id}>
      <Link to="/reviews/$roundId" params={{ roundId: round.id }} preload="intent" className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-accent focus-visible:bg-accent">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{round.title}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {REVIEW_CATEGORIES[round.category]} · {round.project}{round.round > 1 ? ` · round ${round.round}` : ""} · <LocalTimestamp value={round.sentAt ?? round.createdAt} fallback={formatDateTime(round.sentAt ?? round.createdAt)} />
          </span>
        </span>
        {round.state === "open" && round.blocking ? <Badge variant="warning">Agent is waiting</Badge> : null}
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{progress(round)}</span>
      </Link>
    </li>) : <li className="p-5 text-sm text-muted-foreground">{empty}</li>}
  </ul>;
  if (collapsed) return <section aria-label={title}>
    <details className="group">
      <summary className="-mx-2 flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 rounded-lg px-2 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        {heading}
      </summary>
      <div className="mt-1">{list}</div>
    </details>
  </section>;
  return <section aria-label={title}>
    <div className="mb-2">{heading}</div>
    {hint ? <p className="mb-2 text-sm text-warning">{hint}</p> : null}
    {list}
  </section>;
}

function progress(round: ReviewRoundSummary) {
  if (round.state === "cancelled") return "Cancelled";
  if (round.state === "open" && !round.answeredCount) return round.itemCount === 1 ? "1 item" : `${round.itemCount} items`;
  return `${round.answeredCount} of ${round.itemCount} answered`;
}
