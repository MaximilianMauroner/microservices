import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";
import { useRef, useState, type PointerEvent } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { cn } from "../../platform/ui/lib/utils.js";
import type { ReviewAnswer, ReviewItem, ReviewOption } from "./domain.js";

/** Moves one option by `by` places. */
export function movedInOrder(item: ReviewItem, answer: ReviewAnswer, id: string, by: number): ReviewAnswer {
  const order = [...answer.order ?? item.options.map((option) => option.id)], from = order.indexOf(id), to = from + by;
  if (from < 0 || to < 0 || to >= order.length) return answer;
  order.splice(from, 1);
  order.splice(to, 0, id);
  return { ...answer, order };
}

/** Sets an option aside, or puts it back at the end. */
export function setAside(item: ReviewItem, answer: ReviewAnswer, id: string): ReviewAnswer {
  const { later = [], ...rest } = answer, order = answer.order ?? item.options.map((option) => option.id), back = later.includes(id);
  const nextLater = back ? later.filter((entry) => entry !== id) : [...later, id];
  return { ...rest, order: back ? [...order, id] : order.filter((entry) => entry !== id), ...(nextLater.length ? { later: nextLater } : {}) };
}

/** Options to put in order. It starts with the agent's order, which counts as an answer only once Max moves something or agrees. */
export function OrderReview({ item, answer, editable, marked, onChange }: { item: ReviewItem; /** The option that the keys move. */ marked?: string | undefined; answer: ReviewAnswer; editable: boolean; onChange: (answer: ReviewAnswer) => void }) {
  const list = useRef<HTMLOListElement>(null);
  const [dragged, setDragged] = useState<string>();
  const order = answer.order ?? item.options.map((option) => option.id), later = answer.later ?? [];
  const option = (id: string) => item.options.find((entry) => entry.id === id)!;

  function save(next: readonly string[], put: readonly string[]) {
    const { later: _before, ...rest } = answer;
    onChange({ ...rest, order: next, ...(put.length ? { later: put } : {}) });
  }
  function move(id: string, to: number) {
    const next = order.filter((entry) => entry !== id);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
    if (next.join() !== order.join()) save(next, later);
  }
  function drag(event: PointerEvent) {
    if (!dragged) return;
    const rows = [...list.current?.children ?? []].map((row) => row.getBoundingClientRect());
    // The row moves once the pointer passes the middle of a neighbour.
    const from = order.indexOf(dragged);
    let to = from;
    while (to < rows.length - 1 && event.clientY > rows[to + 1]!.top + rows[to + 1]!.height / 2) to++;
    while (to > 0 && event.clientY < rows[to - 1]!.top + rows[to - 1]!.height / 2) to--;
    if (to !== from) move(dragged, to);
  }

  return <div className="grid gap-3">
    <ol ref={list} aria-label={`Order for ${item.title}`} className="grid gap-1.5" onPointerMove={drag} onPointerUp={() => setDragged(undefined)} onPointerCancel={() => setDragged(undefined)}>
      {order.map((id, index) => <li key={id} className={cn("flex items-center gap-2 rounded-lg border bg-card py-1.5 pr-1.5 pl-2", dragged === id && "border-primary shadow-lg", marked === id && "border-foreground ring-1 ring-foreground")}>
        {editable ? <span aria-hidden="true" className="-my-1.5 -ml-2 flex cursor-grab touch-none items-center self-stretch px-2 text-muted-foreground active:cursor-grabbing"
          // The list holds the pointer, because a row that moves in the page would lose it.
          onPointerDown={(event) => { event.preventDefault(); list.current?.setPointerCapture(event.pointerId); setDragged(id); }}><GripVerticalIcon className="size-4" /></span> : null}
        <span className="w-5 text-sm tabular-nums text-muted-foreground">{index + 1}</span>
        <OptionText option={option(id)} />
        {editable ? <>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${option(id).label} up`} disabled={!index} onClick={() => move(id, index - 1)}><ArrowUpIcon aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${option(id).label} down`} disabled={index === order.length - 1} onClick={() => move(id, index + 1)}><ArrowDownIcon aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="sm" aria-label={`${option(id).label}: not now`} onClick={() => save(order.filter((entry) => entry !== id), [...later, id])}>Not now</Button>
        </> : null}
      </li>)}
    </ol>
    {later.length ? <section aria-label="Not now" className="grid gap-1.5"><h3 className="text-sm font-semibold text-muted-foreground">Not now</h3>
      <ul className="grid gap-1.5">{later.map((id) => <li key={id} className={cn("flex items-center gap-2 rounded-lg border border-dashed py-1.5 pr-1.5 pl-3", marked === id && "border-foreground ring-1 ring-foreground")}><OptionText option={option(id)} />
        {editable ? <Button type="button" variant="ghost" size="sm" aria-label={`Put ${option(id).label} back`} onClick={() => save([...order, id], later.filter((entry) => entry !== id))}>Put back</Button> : null}</li>)}</ul>
    </section> : null}
    {editable && !answer.order ? <Button type="button" variant="outline" className="w-fit" onClick={() => save(order, later)}>This order is right</Button> : null}
  </div>;
}

function OptionText({ option }: { option: ReviewOption }) {
  return <span className="min-w-0 flex-1 text-sm"><span className="font-medium">{option.label}</span>{option.effect ? <span className="block text-xs text-muted-foreground">{option.effect}</span> : null}</span>;
}
