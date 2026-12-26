import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { formatDateTime } from "../../platform/ui/lib/format-date.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { isStuck, NO_PROJECT, type InboxRound } from "./domain.js";
import { formatAgo, formatWhen, useNow } from "./time.js";

/** The parts of the inbox, in the order the key F goes through them. */
export const FOLDERS = { inbox: "Inbox", snoozed: "Snoozed", agents: "With agents", done: "Done" } as const;
export type Folder = keyof typeof FOLDERS;
export const isFolder = (value: unknown): value is Folder => typeof value === "string" && Object.hasOwn(FOLDERS, value);

export function folderOf(round: Pick<InboxRound, "state" | "later">): Folder {
  if (round.state === "open") return round.later ? "snoozed" : "inbox";
  return round.state === "sent" || round.state === "delivered" ? "agents" : "done";
}

/** The agent's report that Max has not opened yet. */
export const isFresh = (round: InboxRound) => round.state === "done" && round.unread;

export function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return <section aria-label={title} className="mt-10">
    <h2 className="mb-1 text-sm font-semibold">{title} <span className="font-normal text-muted-foreground tabular-nums">{count}</span></h2>
    {children}
  </section>;
}

/** Rounds that need no answer right now, one per row. Each opens on its own page. */
export function RoundList({ rounds }: { rounds: readonly InboxRound[] }) {
  const now = useNow(rounds);
  return <ul className="-mx-3">
    {rounds.map((round) => {
      const time = round.closedAt ?? round.sentAt ?? round.createdAt, fresh = isFresh(round);
      return <li key={round.id}>
        <Link data-review-row="" to="/reviews/$roundId" params={{ roundId: round.id }} preload="intent" className="flex min-h-14 items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-accent/60 focus-visible:bg-accent">
          <span className="min-w-0 flex-1">
            <span className={cn("line-clamp-2 leading-snug font-medium", fresh && "font-semibold")}>{round.title}</span>
            <span className="mt-0.5 line-clamp-2 text-sm text-muted-foreground"><RoundLine round={round} now={now} /></span>
          </span>
          {fresh ? <span className="shrink-0 text-xs font-semibold text-positive">New</span> : null}
          <time className="shrink-0 text-sm tabular-nums text-muted-foreground" dateTime={time} title={formatDateTime(time)}>{now === undefined ? "" : formatAgo(time, now)}</time>
        </Link>
      </li>;
    })}
  </ul>;
}

/** When a round comes back, or what came of it. */
function RoundLine({ round, now }: { round: InboxRound; now: number | undefined }) {
  const project = `${round.project ?? NO_PROJECT} · `;
  if (round.state === "open") return <>{project}{round.snoozedUntil ? now === undefined ? "Snoozed" : `Back ${formatWhen(round.snoozedUntil, now)}` : "Snoozed without a time"}{round.answered.some(Boolean) ? " · draft" : ""}</>;
  if (round.state === "cancelled") return <>{project}{round.dismissal ? "Dismissed" : "Dismissed or cancelled"}</>;
  if (round.state === "done") return <>{project}{round.result || "Finished without a report"}</>;
  if (now !== undefined && isStuck(round, now)) return <>{project}<span className="text-warning">No report for a day</span></>;
  return <>{project}{round.state === "sent" ? "On its way to the agent" : "The agent has your answers"}</>;
}
