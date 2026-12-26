import { CheckIcon } from "lucide-react";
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

/** The questions of a review and Send as its last step. `at` is the step on the screen. */
export function StepTrack({ items, answered, at, onGo }: { items: readonly ReviewItem[]; answered: (item: ReviewItem) => boolean; at: number; onGo: (at: number) => void }) {
  const step = "grid h-11 min-w-11 place-items-center rounded-full border px-3 text-sm tabular-nums text-muted-foreground hover:bg-accent aria-[current=step]:border-foreground aria-[current=step]:bg-foreground aria-[current=step]:font-semibold aria-[current=step]:text-background sm:h-8 sm:min-w-8 sm:px-2.5";
  return <nav aria-label="Questions" className="flex flex-wrap items-center gap-1.5">
    <p className={cn("text-sm tabular-nums text-muted-foreground", items.length > 6 ? "sm:hidden" : "hidden")}>{at < items.length ? `${at + 1} of ${items.length}` : "Send"}</p>
    {items.map((item, index) => <button key={item.id} type="button" title={item.title} aria-current={index === at ? "step" : undefined} aria-label={`${index + 1}. ${item.title}: ${answered(item) ? "answered" : "not answered"}`} onClick={() => onGo(index)}
      className={cn(step, items.length > 6 && "max-sm:hidden", answered(item) && "border-positive/50 text-positive")}>{answered(item) ? <CheckIcon className="size-4" aria-hidden="true" /> : index + 1}</button>)}
    <button type="button" aria-current={at === items.length ? "step" : undefined} aria-label="Go to Send" onClick={() => onGo(items.length)} className={cn(step, items.length > 6 && "max-sm:hidden")}>Send</button>
  </nav>;
}
