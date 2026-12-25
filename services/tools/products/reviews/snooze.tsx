import { useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { Input } from "../../platform/ui/components/ui/input.js";
import { formatDateTimeLocal } from "../../platform/ui/lib/format-date.js";
import { Key } from "./keys.js";
import { formatWhen, snoozeTimes } from "./time.js";

/** Asks when a review comes back. The keys 1 to 3 pick a time right away. */
export function SnoozeDialog({ open, onOpenChange, onSnooze }: { open: boolean; onOpenChange: (open: boolean) => void; onSnooze: (until: Date) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="gap-4 sm:max-w-sm">{open ? <SnoozeTimes onSnooze={(until) => { onOpenChange(false); onSnooze(until); }} /> : null}</DialogContent>
  </Dialog>;
}

function SnoozeTimes({ onSnooze }: { onSnooze: (until: Date) => void }) {
  const [now] = useState(() => new Date());
  const [own, setOwn] = useState("");
  const [problem, setProblem] = useState(false);
  const times = snoozeTimes(now);

  function press(event: KeyboardEvent) {
    const time = event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey ? undefined : times[Number(event.key) - 1];
    if (time) { event.preventDefault(); onSnooze(time.until); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const until = new Date(own);
    if (until.getTime() > Date.now()) onSnooze(until); else setProblem(true);
  }

  return <div className="grid gap-4" onKeyDown={press}>
    <DialogHeader><DialogTitle>Snooze until</DialogTitle><DialogDescription>Your draft stays. The review comes back by itself.</DialogDescription></DialogHeader>
    <div className="-mx-2 grid">
      {times.map((time, index) => <button key={time.label} type="button" autoFocus={!index} onClick={() => onSnooze(time.until)} className="flex min-h-11 items-center gap-3 rounded-lg px-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
        <Key>{index + 1}</Key><span className="flex-1 font-medium">{time.label}</span><span className="text-muted-foreground tabular-nums">{formatWhen(time.until)}</span>
      </button>)}
    </div>
    <form className="grid gap-1.5 border-t pt-4" onSubmit={submit}>
      <label htmlFor="snooze-own" className="text-muted-foreground">Another time</label>
      <div className="flex gap-2">
        <Input id="snooze-own" type="datetime-local" required min={formatDateTimeLocal(now)} value={own} aria-invalid={problem || undefined} onChange={(event) => { setOwn(event.target.value); setProblem(false); }} className="h-11 min-w-0 flex-1 sm:h-9" />
        <Button type="submit" variant="outline" className="h-11 sm:h-9">Snooze</Button>
      </div>
      {problem ? <p role="alert" className="text-destructive">Choose a time in the future.</p> : null}
    </form>
  </div>;
}
