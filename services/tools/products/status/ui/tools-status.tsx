import type {
  PublicCatalogEntry,
  PublicDowntimeRecord,
  PublicMonitorStatus,
  PublicSnapshotDocument,
  PrivateSnapshotDocument
} from "#domain";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ChevronRight, LockKeyhole } from "lucide-react";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { favicons } from "../../../platform/ui/favicons.js";
import { LocalDate, LocalTimeRange, LocalTimestamp } from "../../../platform/ui/components/local-time.js";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { TooltipContent, TooltipTrigger } from "../../../platform/ui/components/ui/tooltip.js";
import { formatTimestamp, resolveBrowserLink } from "../../dashboard/ui/tools-directory-helpers.js";
import { projectPrivateCatalog } from "../../dashboard/ui/private-catalog-projection.js";
import { countLabel } from "../../../platform/ui/lib/count-label.js";

type OverallState = "operational" | "attention" | "outage" | "unknown";

export function ToolsStatus({ snapshot, publicOrigin }: { snapshot: PublicSnapshotDocument | PrivateSnapshotDocument; publicOrigin: string }) {
  if ("catalog" in snapshot) {
    return <ToolsStatusView snapshot={projectPrivateCatalog(snapshot)} publicOrigin={publicOrigin} view="combined" />;
  }
  return <ToolsStatusView snapshot={snapshot} publicOrigin={publicOrigin} view="public" />;
}

function ToolsStatusView({ snapshot, publicOrigin, view }: { snapshot: PublicSnapshotDocument; publicOrigin: string; view: "public" | "combined" }) {
  const entries = [...snapshot.entries].sort(byOrderThenId);
  const overall = overallState(entries, snapshot.statuses);
  const up = entries.filter(({ id }) => snapshot.statuses[id]?.status === "up").length;
  const down = entries.filter(({ id }) => snapshot.statuses[id]?.status === "down");
  const checked = entries.flatMap(({ id }) => snapshot.statuses[id]?.checkedAt ? [snapshot.statuses[id]!.checkedAt!] : []).sort().at(-1);
  // Same rolling 90 UTC days as each service row, so a stale monitor's old days do not count in the headline.
  const days90 = new Set(rollingDays(snapshot.generatedAt));
  const measured = entries.flatMap(({ id }) => (snapshot.statuses[id]?.uptimeDays ?? []).filter((day) => days90.has(day.day)));
  const successfulChecks = measured.reduce((sum, day) => sum + day.successfulChecks, 0);
  const totalChecks = measured.reduce((sum, day) => sum + day.totalChecks, 0);
  const latencies = entries.flatMap(({ id }) => snapshot.statuses[id]?.latencyMs === null || snapshot.statuses[id]?.latencyMs === undefined ? [] : [snapshot.statuses[id]!.latencyMs!]).sort((a, b) => a - b);
  const incidents = entries.flatMap((entry) => (snapshot.statuses[entry.id]?.downtimeRecords ?? []).map((record) => ({ entry, record }))).sort((a, b) => b.record.startedAt.localeCompare(a.record.startedAt));
  const recentIncidents = incidents.filter(({ record }) => !record.resolvedAt || new Date(record.startedAt).getTime() >= new Date(snapshot.generatedAt).getTime() - 30 * 86_400_000);
  const summary = overallSummary(overall, entries.length - up - down.length);

  return <>
    <AppShell product="Status" accent="cyan" icon={favicons.status} />
    <main id="main" className="tools-page status-compact">
      <PageHeader title="Status" facts={<>Checked every 30 minutes · {checked ? <>last check <LocalTimestamp value={checked} fallback={formatTimestamp(checked)} /></> : "no checks recorded"}</>} />
      <div className="grid gap-3">
        <section className="overflow-hidden rounded-xl border bg-card" aria-label="Status summary">
          <div className="flex items-start gap-3 p-4"><StatusMark state={overall} /><div><h2 className="text-base font-semibold">{down.length ? `${countLabel(down.length, "service")} ${down.length === 1 ? "is" : "are"} down` : summary.title}</h2><p className="mt-1 text-sm text-muted-foreground">{down.length ? `${down.map((entry) => entry.name).join(", ")} ${down.length === 1 ? "has" : "have"} failed the latest check. ${up} of ${countLabel(entries.length, "service")} ${up === 1 ? "is" : "are"} operational.` : summary.detail}</p>{summary.coverage ? <p className="mt-1 text-xs text-muted-foreground">{summary.coverage}</p> : null}</div></div>
          <dl className="status-stats grid grid-cols-2 border-t sm:grid-cols-4"><div className="p-3"><dt className="text-xs text-muted-foreground">Operational</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{up} of {entries.length}</dd></div><div className="p-3"><dt className="text-xs text-muted-foreground">Observed uptime, 90 days</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{totalChecks ? formatPercentage(successfulChecks, totalChecks) : "No data"}</dd></div><div className="p-3"><dt className="text-xs text-muted-foreground">Incidents, 30 days</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{recentIncidents.length}</dd></div><div className="p-3"><dt className="text-xs text-muted-foreground">Median response time</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{latencies.length ? `${medianOf(latencies)} ms` : "No data"}</dd></div></dl>
        </section>
        <section className="overflow-hidden rounded-xl border bg-card" aria-labelledby="services-title"><div className="border-b px-4 py-3"><h2 id="services-title" className="text-sm font-semibold">Services</h2><p className="text-xs text-muted-foreground">Last 90 days in UTC · today at right · select a service for details</p></div>
          {entries.length ? <ul className="divide-y" role="list">{entries.map((entry) => <ServiceRow key={entry.id} entry={entry} status={snapshot.statuses[entry.id]} generatedAt={snapshot.generatedAt} publicOrigin={publicOrigin} />)}</ul> : <div className="status-empty"><h3>No services published yet</h3><p>The status catalog is being prepared.</p></div>}
          <div className="flex flex-wrap gap-4 border-t px-4 py-3 text-xs text-muted-foreground"><span><i className="uptime-key uptime-key--operational" />Up</span><span><i className="uptime-key uptime-key--attention" />Some checks failed</span><span><i className="uptime-key uptime-key--outage" />Down</span><span><i className="uptime-key uptime-key--unknown" />No data</span></div>
        </section>
        <section id="incidents" className="scroll-mt-16 overflow-hidden rounded-xl border bg-card" aria-labelledby="incidents-title"><div className="flex items-center justify-between border-b px-4 py-3"><h2 id="incidents-title" className="text-sm font-semibold">Incidents</h2><span className="text-xs text-muted-foreground">Last 30 days</span></div>
          {recentIncidents.length ? <ol className="divide-y">{recentIncidents.map(({ entry, record }) => <li key={`${entry.id}:${record.startedAt}`} className="grid grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 text-sm"><LocalDate value={record.startedAt} fallback={formatShortDate(new Date(record.startedAt))} /><span className="min-w-0"><strong className="block truncate font-medium">{entry.name}</strong><span className="block text-xs text-muted-foreground"><LocalTimeRange start={record.startedAt} end={record.resolvedAt} fallback={record.resolvedAt ? `${formatClock(new Date(record.startedAt))}–${formatClock(new Date(record.resolvedAt))} UTC` : `${formatClock(new Date(record.startedAt))}–ongoing UTC`} /></span></span><span className={`text-xs tabular-nums ${record.resolvedAt ? "text-muted-foreground" : "text-negative"}`}>{formatDuration(downtimeDuration(record, new Date(snapshot.generatedAt).getTime()))}</span></li>)}</ol> : <p className="px-4 py-5 text-sm text-muted-foreground">No recorded incidents in the last 30 days.</p>}
        </section>
      </div>
      {view === "public" ? <section className="private-status-callout" aria-labelledby="private-status-title"><div className="private-status-callout__icon" aria-hidden="true"><LockKeyhole className="size-4" /></div><div><h2 id="private-status-title">Private service status</h2><p>Sign in with Google to view availability for internal services.</p></div><Button nativeButton={false} variant="outline" className="private-status-link" render={<Link to="/" preload="intent" />}>Open Tools <ChevronRight aria-hidden="true" /></Button></section> : null}
    </main>
  </>;
}

function ServiceRow({ entry, status, generatedAt, publicOrigin }: { entry: PublicCatalogEntry; status: PublicMonitorStatus | undefined; generatedAt: string; publicOrigin: string }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const state = serviceState(status);
  const uptime = uptimeSummary(status, generatedAt);
  const links = entry.links.flatMap((link) => {
    const destination = safeHttpUrl(link.url);
    return destination ? [{ ...link, destination }] : [];
  });
  // The disclosure button holds the name and state. The history strip sits beside it, outside the button,
  // so it can take keyboard focus; a click anywhere else on the row still toggles the details.
  return <li><div className="status-service" data-open={open ? "" : undefined}><div className="status-service__row grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(9rem,1.2fr)_minmax(8rem,.8fr)_minmax(12rem,2fr)_5rem_5rem]" onClick={(event) => { if (!(event.target as Element).closest("button")) setOpen((value) => !value); }}><button type="button" className="status-service__toggle col-span-2 grid grid-cols-subgrid items-center text-left" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((value) => !value)}><span className="flex min-w-0 items-center gap-2"><StatusMark state={state} /><span className="min-w-0"><strong className="block truncate text-sm">{entry.name}</strong><span className="block truncate text-xs text-muted-foreground">{entry.description}</span></span></span><span className={`text-right text-xs lg:text-left ${state === "outage" ? "text-negative" : "text-muted-foreground"}`}>{serviceStateLabel(status)}</span></button><span className="col-span-2 lg:col-span-1"><UptimeBar name={entry.name} status={status} generatedAt={generatedAt} summary={uptime} /></span><span className="hidden text-right text-xs tabular-nums lg:block">{uptime.percentage === null ? "—" : `${uptime.percentage.toFixed(2)}%`}</span><span className="hidden text-right text-xs tabular-nums text-muted-foreground lg:block">{status?.latencyMs == null ? "—" : `${status.latencyMs} ms`}</span></div><div id={detailsId} hidden={!open} className="grid gap-3 border-t bg-muted/20 px-4 py-3 text-xs sm:grid-cols-2"><div><p><StatusDetails status={status} /></p><p className="mt-1 text-muted-foreground">{uptime.firstObservedDay ? `Observed since ${formatUptimeDate(uptime.firstObservedDay)} (UTC) across ${countLabel(uptime.totalChecks, "check")}` : "No checks recorded"}</p><DowntimeHistory status={status} generatedAt={generatedAt} /><DailyUptime status={status} generatedAt={generatedAt} /></div><div><p className="text-muted-foreground">Links</p><div className="service-links">{links.length ? links.map((link) => <ServiceLink key={link.id} href={link.destination} label={link.label} restricted={link.access === "restricted"} publicOrigin={publicOrigin} />) : <span>No links published</span>}</div></div></div></div></li>;
}

function ServiceLink({ href, label, restricted, publicOrigin }: { href: string; label: string; restricted: boolean; publicOrigin: string }) {
  const resolvedHref = resolveBrowserLink(href, publicOrigin);
  const sameOrigin = resolvedHref !== href;
  return (
    <Button
      nativeButton={false}
      variant="outline"
      className="service-link text-foreground"
      render={sameOrigin ? <Link to={resolvedHref} preload="intent" /> : <a href={resolvedHref} target="_blank" rel="noreferrer" />}
    >
      <span>{label}</span>
      {restricted ? <span className="text-xs font-normal text-muted-foreground">· Access protected</span> : null}
      {sameOrigin ? <ChevronRight aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />}
    </Button>
  );
}

type UptimeDayState = "operational" | "attention" | "outage" | "unknown";
type UptimeDayDetail = Readonly<{ day: string; state: UptimeDayState; percentage: string | null; downtime: number | null; totalChecks: number; interruptions: string }>;

const UPTIME_STATE_LABELS: Record<UptimeDayState, string> = { operational: "Operational", attention: "Partial outage", outage: "Outage", unknown: "No check data" };

/** What the history strip announces for a day: "date · status", plus uptime when checks ran. */
function uptimeDayText(detail: UptimeDayDetail) {
  const base = `${formatUptimeDate(detail.day)} · ${UPTIME_STATE_LABELS[detail.state]}`;
  return detail.percentage === null ? base : `${base} · ${detail.percentage} uptime`;
}

function uptimeDayDetails(status: PublicMonitorStatus | undefined, generatedAt: string): UptimeDayDetail[] {
  const knownDays = new Map((status?.uptimeDays ?? []).map((day) => [day.day, day]));
  return rollingDays(generatedAt).map((day) => {
    const uptime = knownDays.get(day);
    if (uptime === undefined) return { day, state: "unknown", percentage: null, downtime: null, totalChecks: 0, interruptions: "No checks ran this day" };
    const dayRecords = status?.downtimeRecords === undefined ? null : downtimeRecordsForDay(day, status.downtimeRecords, generatedAt);
    const downtime = dayRecords === null ? null : dayRecords.reduce((sum, record) => sum + downtimeForDay(day, record, generatedAt), 0);
    const state = uptime.successfulChecks === uptime.totalChecks ? "operational" : uptime.successfulChecks === 0 ? "outage" : "attention";
    const interruptions = dayRecords === null
      ? "Interruption history unavailable"
      : dayRecords.length === 0
        ? "No interruptions recorded"
        : `${countLabel(dayRecords.length, "interruption")} recorded`;
    return { day, state, percentage: formatPercentage(uptime.successfulChecks, uptime.totalChecks), downtime, totalChecks: uptime.totalChecks, interruptions };
  });
}

/**
 * Pointer users get a portaled tooltip per day, so the rounded service card cannot clip it. Keyboard users
 * reach the strip as one tab stop: Left/Right/Home/End move a focus marker across the 90 days, the same
 * tooltip follows the marker, and the slider value text announces the focused day.
 */
function UptimeBar({ name, status, generatedAt, summary }: { name: string; status: PublicMonitorStatus | undefined; generatedAt: string; summary: UptimeSummary }) {
  const [handle] = useState(() => TooltipPrimitive.createHandle<UptimeDayDetail>());
  const days = uptimeDayDetails(status, generatedAt);
  const [active, setActive] = useState(days.length - 1);
  const pointerFocus = useRef(false);
  const idPrefix = useId();
  const dayId = (index: number) => `${idPrefix}day-${index}`;
  const current = days[active] ?? days.at(-1)!;
  const label = summary.percentage === null
    ? `Observed uptime is not available. 0 recorded days and ${countLabel(summary.noDataDays, "no-data day")}.`
    : `${summary.label} across ${countLabel(summary.totalChecks, "check")}; ${countLabel(summary.recordedDays, "recorded day")} and ${countLabel(summary.noDataDays, "no-data day")}.`;
  const show = (index: number) => {
    setActive(index);
    handle.open(dayId(index));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = days.length - 1;
    const next = event.key === "ArrowLeft" || event.key === "ArrowDown" ? Math.max(0, active - 1)
      : event.key === "ArrowRight" || event.key === "ArrowUp" ? Math.min(last, active + 1)
        : event.key === "Home" ? 0
          : event.key === "End" ? last
            : null;
    if (next === null) {
      if (event.key === "Escape" && handle.isOpen) { event.preventDefault(); handle.close(); }
      return;
    }
    event.preventDefault();
    show(next);
  };
  return (
    <div className="uptime-bar-scroll" role="group" aria-label={label}>
      <div
        className="uptime-bar"
        role="slider"
        tabIndex={0}
        aria-label={`${name} 90-day uptime history`}
        aria-orientation="horizontal"
        aria-valuemin={1}
        aria-valuemax={days.length}
        aria-valuenow={active + 1}
        aria-valuetext={uptimeDayText(current)}
        onKeyDown={onKeyDown}
        onPointerDown={() => { pointerFocus.current = true; }}
        onFocus={() => {
          if (!pointerFocus.current) show(active);
          pointerFocus.current = false;
        }}
        onBlur={() => { if (handle.isOpen) handle.close(); }}
      >
      {days.map((detail, index) => {
        const title = detail.state === "unknown"
          ? `${formatUptimeDate(detail.day)} · No check data`
          : `${formatUptimeDate(detail.day)} · ${detail.percentage} uptime · ${detail.downtime === null ? "Downtime unavailable" : `${formatDuration(detail.downtime)} recorded downtime`} · ${countLabel(detail.totalChecks, "check")}`;
        return (
          <TooltipTrigger
            key={detail.day}
            id={dayId(index)}
            handle={handle}
            payload={detail}
            delay={100}
            closeOnClick={false}
            // A hovered day becomes the active day, so the keyboard marker never points somewhere else than the tooltip.
            onPointerEnter={() => setActive(index)}
            render={<span className={`uptime-day uptime-day--${detail.state}`} data-active={index === active ? "" : undefined} role="img" aria-label={title} />}
          />
        );
      })}
      </div>
      <TooltipPrimitive.Root handle={handle}>
        {({ payload }) => payload ? (
          <TooltipContent className="block w-60 max-w-[calc(100vw-2rem)] p-3">
            <span className="uptime-popover">
              <span className="uptime-popover__header"><span>{formatUptimeDate(payload.day)}</span><span>{UPTIME_STATE_LABELS[payload.state]}</span></span>
              {payload.percentage === null ? null : <>
                <strong className="uptime-popover__percentage">{payload.percentage} uptime</strong>
                <span className="uptime-popover__metrics"><span><small>Recorded downtime</small><b>{payload.downtime === null ? "Unavailable" : formatDuration(payload.downtime)}</b></span><span><small>Checks</small><b>{payload.totalChecks.toLocaleString("en-GB")}</b></span></span>
              </>}
              <span className="uptime-popover__footer">{payload.interruptions}</span>
            </span>
          </TooltipContent>
        ) : null}
      </TooltipPrimitive.Root>
    </div>
  );
}

function DailyUptime({ status, generatedAt }: { status: PublicMonitorStatus | undefined; generatedAt: string }) {
  const window = new Set(rollingDays(generatedAt));
  const days = (status?.uptimeDays ?? []).filter((day) => window.has(day.day)).sort((a, b) => b.day.localeCompare(a.day));
  if (!days.length) return null;
  return <details className="mt-2"><summary className="flex min-h-11 cursor-pointer items-center">Daily uptime</summary><ul className="mt-2 space-y-1">{days.map((day) => {
    const records = status?.downtimeRecords;
    const dayRecords = records === undefined ? null : downtimeRecordsForDay(day.day, records, generatedAt);
    const downtime = dayRecords === null ? "Downtime unavailable" : `${formatDuration(dayRecords.reduce((sum, record) => sum + downtimeForDay(day.day, record, generatedAt), 0))} recorded downtime`;
    const interruptions = dayRecords === null ? "Interruption history unavailable" : `${countLabel(dayRecords.length, "interruption")} recorded`;
    return <li key={day.day}>{formatUptimeDate(day.day)} · {formatPercentage(day.successfulChecks, day.totalChecks)} uptime · {downtime} · {countLabel(day.totalChecks, "check")} · {interruptions}</li>;
  })}</ul></details>;
}

function DowntimeHistory({ status, generatedAt }: { status: PublicMonitorStatus | undefined; generatedAt: string }) {
  const records = status?.downtimeRecords ?? [];
  if (records.length === 0) return null;
  const generatedTime = new Date(generatedAt).getTime();
  const total = records.reduce((sum, record) => sum + downtimeDuration(record, generatedTime), 0);
  return (
    <section className="downtime-history" aria-label="Downtime records">
      <div className="downtime-history__heading"><h4>Downtime records</h4><span>{countLabel(records.length, "interruption")} · {formatDuration(total)} total</span></div>
      <ol>{[...records].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map((record) => {
        const startedAt = new Date(record.startedAt);
        const resolvedAt = record.resolvedAt ? new Date(record.resolvedAt) : null;
        return (
          <li key={`${record.startedAt}-${record.resolvedAt ?? "open"}`}>
            <LocalDate value={record.startedAt} fallback={formatShortDate(startedAt)} />
            <div><strong><LocalTimeRange start={record.startedAt} end={record.resolvedAt} fallback={resolvedAt ? `${formatClock(startedAt)}–${formatClock(resolvedAt)} UTC` : `${formatClock(startedAt)}–ongoing UTC`} /></strong><span>{resolvedAt ? "Recovered" : "Incident ongoing"}</span></div>
            <span className="downtime-duration">{formatDuration(downtimeDuration(record, generatedTime))}</span>
          </li>
        );
      })}</ol>
    </section>
  );
}

function StatusDetails({ status }: { status: PublicMonitorStatus | undefined }) {
  if (!status) return <>No automated check</>;
  if (!status.checkedAt) return <>{status.status === "unavailable" ? "Cannot be checked automatically" : "Awaiting first check"}</>;
  const metrics = [status.latencyMs === null ? null : `${status.latencyMs} ms`, status.statusCode === null ? null : `HTTP ${status.statusCode}`].filter(Boolean);
  return <>Latest check <LocalTimestamp value={status.checkedAt} fallback={formatTimestamp(status.checkedAt)} />{metrics.length ? ` · ${metrics.join(" · ")}` : ""}</>;
}

function StatusMark({ state }: { state: OverallState }) {
  const symbol = state === "operational" ? "✓" : state === "outage" ? "!" : state === "attention" ? "?" : "·";
  const label = state === "operational" ? "Operational" : state === "outage" ? "Service interruption" : state === "attention" ? "Inconclusive" : "Limited visibility";
  return <span className={`status-mark status-mark--${state}`} role="img" aria-label={label}>{symbol}</span>;
}

function serviceStateLabel(status: PublicMonitorStatus | undefined) {
  if (!status) return "No data";
  return { up: "Operational", down: "Down", checking: "Checking", paused: "Paused", unavailable: "Not measured" }[status.status];
}

function serviceState(status: PublicMonitorStatus | undefined): OverallState {
  if (!status) return "unknown";
  if (status.status === "down") return "outage";
  if (status.status === "checking") return "attention";
  if (status.status === "up") return "operational";
  return "unknown";
}

function overallState(entries: PublicCatalogEntry[], statuses: PublicSnapshotDocument["statuses"]): OverallState {
  const monitored = entries.map(({ id }) => statuses[id]).filter((status): status is PublicMonitorStatus => status !== undefined);
  if (monitored.some(({ status }) => status === "down")) return "outage";
  if (monitored.some(({ status }) => status === "checking")) return "attention";
  if (monitored.some(({ status }) => status === "up") && monitored.every(({ status }) => status === "up" || status === "paused" || status === "unavailable")) return "operational";
  return "unknown";
}

function overallSummary(state: OverallState, count: number) {
  const coverage = count === 0 ? "" : `${countLabel(count, "service")} not measured`;
  if (state === "outage") return { title: "Some services are unavailable", detail: "The monitor has detected an active service interruption.", coverage };
  if (state === "attention") return { title: "Some service results are inconclusive", detail: "Review the latest recorded check for each service. The next scheduled check may update this status.", coverage };
  if (state === "operational") return { title: "All monitored services operational", detail: "No service interruptions have been detected.", coverage };
  return { title: "Monitoring visibility is limited", detail: "No service currently has a measured availability result.", coverage };
}

interface UptimeSummary { label: string; percentage: number | null; totalChecks: number; firstObservedDay: string | null; recordedDays: number; noDataDays: number }

function uptimeSummary(status: PublicMonitorStatus | undefined, generatedAt: string): UptimeSummary {
  const window = new Set(rollingDays(generatedAt));
  const days = (status?.uptimeDays ?? []).filter(({ day }) => window.has(day));
  const successful = days.reduce((sum, day) => sum + day.successfulChecks, 0);
  const total = days.reduce((sum, day) => sum + day.totalChecks, 0);
  const observed = days.filter(({ totalChecks }) => totalChecks > 0).map(({ day }) => day).sort();
  if (total === 0) return { label: status?.status === "unavailable" ? "Not measured" : status ? "Collecting uptime" : "Not monitored", percentage: null, totalChecks: 0, firstObservedDay: null, recordedDays: 0, noDataDays: 90 };
  return { label: `Observed uptime: ${formatPercentage(successful, total)}`, percentage: successful / total * 100, totalChecks: total, firstObservedDay: observed[0] ?? null, recordedDays: observed.length, noDataDays: 90 - observed.length };
}

function rollingDays(generatedAt: string) { const end = new Date(generatedAt); end.setUTCHours(0, 0, 0, 0); return Array.from({ length: 90 }, (_, index) => { const day = new Date(end); day.setUTCDate(day.getUTCDate() - (89 - index)); return day.toISOString().slice(0, 10); }); }
function formatPercentage(successful: number, total: number) { const value = successful / total * 100; return value === 100 ? "100%" : `${value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}%`; }
function formatUptimeDate(day: string) { return new Intl.DateTimeFormat("en-GB", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00.000Z`)); }
function downtimeRecordsForDay(day: string, records: PublicDowntimeRecord[], generatedAt: string) { return records.filter((record) => downtimeForDay(day, record, generatedAt) > 0); }
function downtimeForDay(day: string, record: PublicDowntimeRecord, generatedAt: string) { const start = new Date(`${day}T00:00:00.000Z`).getTime(); return downtimeDurationInRange(record, new Date(generatedAt).getTime(), start, start + 86400000); }
function downtimeDuration(record: PublicDowntimeRecord, generatedTime: number) { return downtimeDurationInRange(record, generatedTime, new Date(record.startedAt).getTime(), generatedTime); }
function downtimeDurationInRange(record: PublicDowntimeRecord, generatedTime: number, rangeStart: number, rangeEnd: number) { const start = new Date(record.startedAt).getTime(); const end = record.resolvedAt ? new Date(record.resolvedAt).getTime() : generatedTime; return Math.max(0, Math.min(end, rangeEnd, generatedTime) - Math.max(start, rangeStart)); }
function formatDuration(ms: number) { const seconds = Math.max(0, Math.round(ms / 1000)); if (seconds < 60) return `${seconds}s`; const minutes = Math.floor(seconds / 60); if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes} min`; return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`; }
function formatClock(value: Date) { return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }).format(value); }
function formatShortDate(value: Date) { return new Intl.DateTimeFormat("en-GB", { month: "short", day: "numeric", timeZone: "UTC" }).format(value); }
function byOrderThenId<T extends { id: string; order: number }>(a: T, b: T) { return a.order - b.order || a.id.localeCompare(b.id); }
function safeHttpUrl(value: string) { try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null; } catch { return null; } }

/** Median of values sorted ascending; an even count averages the two middle values. */
export function medianOf(sorted: readonly number[]) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}
