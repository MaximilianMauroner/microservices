import { cn } from "../../platform/ui/lib/utils.js";
import { isStuck, type ReviewItem, type ReviewRound } from "./domain.js";
import { formatAgo, useNow } from "./time.js";

/** After Send: whether Max still has to do anything, and what the agent did. */
export function RoundOutcome({ round }: { round: ReviewRound }) {
  const now = useNow(round);
  const stuck = now !== undefined && isStuck(round, now);
  const results = new Map<string, ReviewItem[]>();
  for (const item of round.items) if (item.outcome) results.set(item.outcome, [...results.get(item.outcome) ?? [], item]);
  const sent = round.sentAt && now !== undefined ? formatAgo(round.sentAt, now) : undefined;
  const [headline, detail] = stuck ? ["No report for a day", "Ask in the thread that posted this, or mark it finished."]
    : round.state === "done" ? ["Done", results.size ? "" : "The agent did not report anything."]
    : round.state === "cancelled" ? ["Cancelled", "No answers were sent."]
    : ["Nothing to do", round.state === "sent" ? "Your answers are on their way to the agent. The result shows up here." : "The agent has your answers. The result shows up here."];
  return <div role="status" className="grid gap-2">
    <p className={cn("text-2xl leading-tight font-semibold tracking-[-0.01em]", stuck ? "text-warning" : round.state === "done" && "text-positive")}>{headline}</p>
    {detail ? <p className="text-muted-foreground">{detail}{sent && round.state !== "done" && round.state !== "cancelled" ? ` Sent ${sent === "now" ? "just now" : `${sent} ago`}.` : ""}</p> : null}
    {results.size ? <ul className="grid gap-1.5">
      {[...results].map(([outcome, items]) => <li key={outcome}>{round.items.length > 1 ? <span className="text-muted-foreground">{items[0]!.title}{items.length > 1 ? ` and ${items.length - 1} more` : ""}: </span> : null}{outcome}</li>)}
    </ul> : null}
  </div>;
}

/** One segment per item. It shows how much is left, and each segment jumps to its item. */
export function AnswerBar({ items, answered, current, onGo }: { items: readonly ReviewItem[]; answered: (item: ReviewItem) => boolean; current: ReviewItem | undefined; onGo: (item: ReviewItem) => void }) {
  return <div className="flex max-w-64" role="group" aria-label="Items in this round">
    {items.map((item, index) => <button key={item.id} type="button" title={item.title} aria-current={item === current || undefined} aria-label={`${index + 1}. ${item.title}: ${answered(item) ? "answered" : "not answered"}`}
      onClick={() => onGo(item)} className="group min-w-0 flex-1 px-px py-2.5">
      <span className={cn("block h-1.5 rounded-full bg-border group-hover:bg-muted-foreground", answered(item) ? "bg-positive" : item === current && "bg-foreground")} />
    </button>)}
  </div>;
}
