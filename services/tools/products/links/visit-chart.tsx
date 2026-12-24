import { useState } from "react";
import type { DailyVisits } from "./domain.js";

const dayFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const formatDay = (day: string) => dayFormatter.format(new Date(`${day}T00:00:00Z`));
const formatVisits = (visits: number) => visits === 1 ? "1 visit" : `${visits} visits`;

/** One bar per day for the last 30 days, scaled to the link's own busiest day. Pointing at a day names it below. */
export function VisitChart({ recent }: { recent: readonly DailyVisits[] }) {
  const [active, setActive] = useState<DailyVisits>();
  const total = recent.reduce((sum, { visits }) => sum + visits, 0);
  const busiest = recent.reduce<DailyVisits | undefined>((best, one) => one.visits > (best?.visits ?? 0) ? one : best, undefined);
  const summary = `${formatVisits(total)} in 30 days`;
  return <div className="w-full shrink-0 sm:w-37">
    <div role="img" aria-label={busiest ? `${summary}, most on ${formatDay(busiest.day)} with ${busiest.visits}` : summary} className="flex h-7 border-b" onPointerLeave={() => setActive(undefined)}>
      {recent.map((one) => <span key={one.day} data-day={one.day} className="flex h-full flex-1 items-end px-px hover:bg-muted" onPointerEnter={() => setActive(one)}>
        {one.visits && busiest ? <span className="w-full rounded-t-[2px] bg-primary" style={{ height: `${Math.max(one.visits / busiest.visits * 100, 8)}%` }} /> : null}
      </span>)}
    </div>
    <p className="mt-1 text-xs text-muted-foreground tabular-nums">{active ? `${formatDay(active.day)} · ${formatVisits(active.visits)}` : summary}</p>
  </div>;
}
