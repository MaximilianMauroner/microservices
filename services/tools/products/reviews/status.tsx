import { CheckIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { LocalTimestamp } from "../../platform/ui/components/local-time.js";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { isStuck, type ReviewItem, type ReviewRound, type ReviewState } from "./domain.js";

const STEPS = ["Asked", "You answer", "Agent acts", "Finished"] as const;
const CURRENT_STEP: Record<Exclude<ReviewState, "cancelled">, number> = { open: 1, sent: 2, delivered: 2, done: 4 };
const TODO_SHOWN = 5;

/** Where the round stands, what Max still has to do, and what the agent did. */
export function RoundStatus({ round, left, onGo }: { round: ReviewRound; left: readonly ReviewItem[]; onGo: (item: ReviewItem) => void }) {
  // The server and the browser read different clocks, so the browser decides what is stuck after it loads.
  const [now, setNow] = useState<number>();
  useEffect(() => setNow(Date.now()), [round]);
  const stuck = now !== undefined && isStuck(round, now);
  const did = round.state === "done" && round.items.length > 1 ? round.items.filter((item) => item.outcome) : [];
  const times = [round.createdAt, round.sentAt, undefined, round.state === "done" ? round.closedAt : undefined];

  return <div className="grid gap-3">
    {round.state === "cancelled" ? null : <ol aria-label="Progress of this round" className="grid grid-cols-4 gap-2 text-xs">
      {STEPS.map((step, index) => {
        const at = CURRENT_STEP[round.state as keyof typeof CURRENT_STEP], done = index < at, time = times[index];
        return <li key={step} aria-current={index === at ? "step" : undefined} className={cn("border-t-2 pt-1.5", done ? "border-positive" : index === at ? "border-primary" : "text-muted-foreground")}>
          <span className={cn("flex items-center gap-1", index === at && "font-semibold")}>{done ? <CheckIcon className="size-3.5 shrink-0 text-positive" aria-label="Done:" /> : null}{step}</span>
          {time ? <span className="block text-muted-foreground"><LocalTimestamp value={time} fallback={formatDateTime(time)} /></span> : null}
        </li>;
      })}
    </ol>}
    <p role="status" className={cn("text-base font-medium", stuck && "text-warning")}>{headline(round, left.length, stuck)}</p>
    {round.state === "open" && round.items.length > 1 && left.length ? <ul aria-label="Still to answer" className="grid">
      {left.slice(0, TODO_SHOWN).map((item) => <li key={item.id}><button type="button" className="flex min-h-9 w-full items-center sm:min-h-7 gap-2 text-left text-primary underline-offset-4 hover:underline" onClick={() => onGo(item)}>
        <span className="tabular-nums text-muted-foreground">{round.items.indexOf(item) + 1}</span><span className="min-w-0 truncate">{item.title}</span></button></li>)}
      {left.length > TODO_SHOWN ? <li className="text-muted-foreground">and {left.length - TODO_SHOWN} more</li> : null}
    </ul> : null}
    {did.length ? <ul aria-label="What the agent did" className="grid gap-1.5">
      {did.map((item) => <li key={item.id}><span className="text-muted-foreground">{item.title}: </span>{item.outcome}</li>)}
    </ul> : null}
  </div>;
}

function headline(round: ReviewRound, left: number, stuck: boolean) {
  const all = round.items.length;
  if (stuck) return "The agent has not reported back for more than a day. Ask in its thread, or mark this finished.";
  switch (round.state) {
    case "open": return !left ? "Everything has an answer. Press Send when you are ready." : left < all ? `${left} of ${all} still to answer` : all === 1 ? "Your turn: 1 thing to answer" : `Your turn: ${all} things to answer`;
    case "sent": return "Nothing to do. Your answers are on their way to the agent.";
    case "delivered": return "Nothing to do. The agent has your answers and reports back here.";
    case "done": return round.items.some((item) => item.outcome) ? "Finished. The agent reported what it did." : "Finished without a report from the agent.";
    case "cancelled": return "Cancelled. No answers were sent.";
  }
}
