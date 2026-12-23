import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { LocalTimestamp } from "../../platform/ui/components/local-time.js";
import { Badge } from "../../platform/ui/components/ui/badge.js";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { isStuck, type ReviewRoundSummary } from "./domain.js";

/** Rounds by who has to act next. Stuck rounds are answers no agent has reported on for a day. */
export function ReviewInbox({ rounds }: { rounds: readonly ReviewRoundSummary[] }) {
  // The server and the browser read different clocks, so the browser decides what is stuck after it loads.
  const [now, setNow] = useState<number>();
  useEffect(() => setNow(Date.now()), [rounds]);
  const stuck = rounds.filter((round) => now !== undefined && isStuck(round, now));
  const open = rounds.filter((round) => round.state === "open");
  const working = rounds.filter((round) => (round.state === "sent" || round.state === "delivered") && !stuck.includes(round));
  const finished = rounds.filter((round) => round.state === "done" || round.state === "cancelled");
  return <div className="grid max-w-4xl gap-6">
    <RoundList title="Waiting for you" rounds={open} empty="Nothing to answer. Agents post here when they need your judgement." />
    {stuck.length ? <RoundList title="Stuck" hint="You answered more than 24 hours ago, and no agent has said what it did." rounds={stuck} /> : null}
    {working.length ? <RoundList title="With the agent" rounds={working} /> : null}
    {finished.length ? <RoundList title="Finished" rounds={finished} /> : null}
  </div>;
}

function RoundList({ title, hint, rounds, empty }: { title: string; hint?: string; rounds: readonly ReviewRoundSummary[]; empty?: string }) {
  return <section aria-label={title}>
    <h2 className="mb-2 text-sm font-semibold">{title} {rounds.length ? <span className="font-normal text-muted-foreground">{rounds.length}</span> : null}</h2>
    {hint ? <p className="mb-2 text-sm text-warning">{hint}</p> : null}
    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
      {rounds.length ? rounds.map((round) => <li key={round.id}>
        <Link to="/reviews/$roundId" params={{ roundId: round.id }} preload="intent" className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-accent focus-visible:bg-accent">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{round.title}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {round.project}{round.round > 1 ? ` · round ${round.round}` : ""} · <LocalTimestamp value={round.sentAt ?? round.createdAt} fallback={formatDateTime(round.sentAt ?? round.createdAt)} />
            </span>
          </span>
          {round.state === "open" && round.blocking ? <Badge variant="warning">Agent is waiting</Badge> : null}
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{progress(round)}</span>
        </Link>
      </li>) : <li className="p-5 text-sm text-muted-foreground">{empty}</li>}
    </ul>
  </section>;
}

function progress(round: ReviewRoundSummary) {
  if (round.state === "cancelled") return "Cancelled";
  if (round.state === "open" && !round.answeredCount) return round.itemCount === 1 ? "1 item" : `${round.itemCount} items`;
  return `${round.answeredCount} of ${round.itemCount} answered`;
}
