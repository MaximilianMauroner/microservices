"use client";

import type { CatalogEntry, PrivateSnapshotDocument, PublicMonitorStatus } from "#domain";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactElement, type ReactNode } from "react";
import { ArrowUpRight, CheckCircle2, ChevronRight, CircleAlert } from "lucide-react";
import type { AttentionSummary, DashboardData } from "../attention.js";
import { MONEY_VIEWS, moneyViewTitle } from "../../money/money-tracker-navigation.js";
import { EXTERNAL_TOOLS, TOOLS_PRODUCTS } from "../../../platform/ui/components/tools-nav.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { Button } from "../../../platform/ui/components/ui/button.js";
import { favicons } from "../../../platform/ui/favicons.js";
import { countLabel } from "../../../platform/ui/lib/count-label.js";
import { useRefresh } from "../../../platform/ui/lib/use-refresh.js";
import { dashboardMonitorStatus } from "../monitor-status.js";
import { products, type ProductDefinition, type ProductId } from "../products.js";

const REFRESH_INTERVAL_MS = 60_000;
const TIME_ZONE = "Europe/Berlin";
const dayFormatter = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: TIME_ZONE });
const clockFormatter = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE });

type DirectoryStatus = Pick<PublicMonitorStatus, "status" | "latencyMs">;
type CatalogProduct = Pick<ProductDefinition, "id" | "name" | "description" | "href" | "monitorId">;
type NeedsItem = { key: string; icon: string; text: string; tool: string; link: ReactNode; urgent: boolean };

export function ToolsDirectory({ snapshot, attention = {}, facts = {}, unavailable = [] }: { snapshot: PrivateSnapshotDocument; attention?: AttentionSummary; facts?: DashboardData["facts"]; unavailable?: readonly string[] }) {
  const router = useRouter();
  useRefresh(() => void router.invalidate(), REFRESH_INTERVAL_MS);

  const statuses = statusMap(snapshot);
  const infrastructure = catalogProducts(snapshot);
  const monitorIds = new Set([...products, ...infrastructure].flatMap((product) => product.monitorId ? [product.monitorId] : []));
  const checks = [...monitorIds].map((id) => statuses[id]?.status)
    .filter((status) => status !== undefined && status !== "paused" && status !== "unavailable");
  const operational = checks.filter((status) => status === "up").length;
  const healthTone = !checks.length ? "bg-muted-foreground" : operational === checks.length ? "bg-positive" : operational === 0 ? "bg-negative" : "bg-warning";
  const now = new Date(snapshot.generatedAt).getTime();
  const needs = needsItems(attention, now);

  return <>
    <AppShell product="Dashboard" icon={favicons.directory} />
    <main id="main" className="tools-page">
      <PageHeader
        title="Dashboard"
        facts={`${dayFormatter.format(new Date(snapshot.generatedAt))} · ${needs.length ? `${countLabel(needs.length, "thing")} need${needs.length === 1 ? "s" : ""} you` : unavailable.length ? "some tools could not be checked" : "nothing needs you"}`}
        actions={<span className="inline-flex h-8 items-center gap-2 rounded-full border bg-card px-3 text-sm text-muted-foreground"><span className={`size-2 rounded-full ${healthTone}`} aria-hidden="true" />{attention.servicesDown?.length ? `${countLabel(attention.servicesDown.length, "service")} down` : checksSummary(operational, checks.length)}</span>}
      />
      <div className="grid grid-cols-1 gap-3">
        <section className="rounded-xl bg-card ring-1 ring-[color:var(--surface-border)]" aria-labelledby="needs-title">
          <div className="flex items-center justify-between gap-3 px-4 pt-3"><h2 id="needs-title" className="text-sm font-semibold">Needs you</h2><span className="text-xs text-muted-foreground">Ordered by urgency</span></div>
          {needs.length ? <div className="mt-2">{([true, false] as const).map((urgent) => needs.some((item) => item.urgent === urgent) ? <div key={String(urgent)} className="border-t border-border/60 py-1"><h3 className="px-4 py-1.5 text-xs font-medium text-muted-foreground">{urgent ? "Time-sensitive" : "Ready to review"}</h3><ul className="divide-y divide-border/40" role="list">
            {needs.filter((item) => item.urgent === urgent).map((item) => <li key={item.key} className="flex min-w-0 items-center gap-3 px-4 py-2.5">
              <img className="size-5 shrink-0 rounded" src={item.icon} alt="" width={20} height={20} />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{item.text}</span><span className="block truncate text-xs text-muted-foreground">{item.tool}</span></span>
              {item.link}
            </li>)}
          </ul></div> : null)}</div> : unavailable.length ? null : <p className="flex items-center gap-2 px-4 pb-4 pt-2 text-sm text-muted-foreground"><CheckCircle2 className="size-4 text-positive" aria-hidden="true" />Nothing needs you right now.</p>}
          {unavailable.length ? <p role="status" className="flex flex-wrap items-center gap-2 border-t border-border/60 px-4 py-3 text-sm text-muted-foreground"><CircleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" /><span className="min-w-0 flex-1">Could not check {listNames(unavailable)}, so this list may be incomplete.</span><Button type="button" variant="outline" size="sm" onClick={() => void router.invalidate()}>Try again</Button></p> : null}
        </section>

        <section aria-labelledby="workspace-title"><h2 id="workspace-title" className="mb-2 text-sm font-semibold">Your tools</h2><div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2 xl:grid-cols-3">
          {TOOLS_PRODUCTS.filter((product) => product.id !== "dashboard").map((product) => {
            const metadata = products.find((item) => item.id === (product.id === "markdown" ? "markdown-share" : product.id));
            return <div key={product.id} className="min-w-0 border-b border-border/60">
            <Link className="block px-1 py-3 transition-colors hover:bg-accent" to={product.to} preload="intent">
              <span className="flex min-w-0 items-center gap-2.5">
                <img className="size-8 shrink-0 rounded-lg" src={product.icon} alt="" width={32} height={32} />
                <span className="min-w-0 flex-1"><strong className="block truncate text-sm font-semibold">{product.label}</strong><span className="block truncate text-xs text-muted-foreground [&>span+span]:before:content-['_·_']">{metadata ? toolFacts(metadata.id, { attention, facts, statuses, operational, total: checks.length, now, monitorId: metadata.monitorId }) : product.description ?? "Open tool"}</span></span>
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
              </span>
            </Link>
            {product.pages?.some((page) => page.to !== product.to) || product.id === "money" ? <nav aria-label={`${product.label} pages`} className="flex flex-wrap gap-x-3 px-1 pb-2 text-xs text-muted-foreground">
              {product.pages?.filter((page) => page.to !== product.to).map((page) => page.external
                ? <a key={page.to} className="py-1 hover:text-foreground hover:underline pointer-coarse:min-w-12 pointer-coarse:py-4" href={page.to} target="_blank" rel="noreferrer">{page.label} <span className="sr-only">(opens in a new tab)</span></a>
                : <Link key={page.to} className="py-1 hover:text-foreground hover:underline pointer-coarse:min-w-12 pointer-coarse:py-4" to={page.to} preload="intent">{page.label}</Link>)}
              {product.id === "money" ? MONEY_VIEWS.filter((view) => view !== "overview").map((view) => <Link key={view} className="py-1 hover:text-foreground hover:underline pointer-coarse:min-w-12 pointer-coarse:py-4" to="/money" search={{ view }} preload="intent">{moneyViewTitle(view)}</Link>) : null}
            </nav> : null}
            </div>;
          })}
          {EXTERNAL_TOOLS.map((product) => {
            const metadata = products.find((item) => item.id === product.id);
            return <a key={product.id} className="block min-w-0 border-b border-border/60 px-1 py-3 transition-colors hover:bg-accent" href={product.to} target="_blank" rel="noreferrer">
              <span className="flex min-w-0 items-center gap-2.5">
                <img className="size-8 shrink-0 rounded-lg" src={product.icon} alt="" width={32} height={32} />
                <span className="min-w-0 flex-1"><strong className="block truncate text-sm font-semibold">{product.label}</strong><span className="block truncate text-xs text-muted-foreground [&>span+span]:before:content-['_·_']">{metadata ? toolFacts(metadata.id, { attention, facts, statuses, operational, total: checks.length, now, monitorId: metadata.monitorId }) : "External tool"}</span></span>
                <ArrowUpRight className="size-4 text-muted-foreground" aria-hidden="true" />
              </span>
            </a>;
          })}
        </div></section>

        {infrastructure.length > 0 ? (
          <details className="rounded-xl bg-card ring-1 ring-[color:var(--surface-border)]" aria-labelledby="infrastructure-title">
            <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 marker:hidden pointer-coarse:min-h-12"><ChevronRight className="size-4 transition-transform [[open]>&]:rotate-90" aria-hidden="true" /><h2 id="infrastructure-title" className="text-sm font-semibold">Infrastructure</h2><span className="text-xs text-muted-foreground">{checksPassing(operational, checks.length)}</span></summary>
            <ul className="grid grid-cols-1 gap-x-6 px-4 pb-2 pt-1 md:grid-cols-2" role="list">
              {infrastructure.map((product) => {
                const status = product.monitorId ? statuses[product.monitorId] : undefined;
                return <li key={product.id} className="border-t border-border/60">
                  <a className="group flex min-w-0 items-center gap-3 py-2.5 pointer-coarse:py-3" href={product.href} target="_blank" rel="noreferrer">
                    <span className={`size-2 shrink-0 rounded-full ${status?.status === "up" ? "bg-positive" : status?.status === "down" ? "bg-negative" : "bg-muted-foreground"}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1"><strong className="block truncate text-sm font-medium">{product.name}</strong><span className="block truncate text-xs text-muted-foreground">{product.description}</span></span>
                    <span className={`shrink-0 text-xs ${status?.status === "down" ? "text-negative" : "text-muted-foreground"}`}>{infrastructureStatus(status)}{status?.latencyMs ? ` · ${status.latencyMs} ms` : ""}</span>
                    <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
                  </a>
                </li>;
              })}
            </ul>
          </details>
        ) : null}
      </div>
    </main>
  </>;
}

function needsItems(attention: AttentionSummary, now: number): NeedsItem[] {
  const items: NeedsItem[] = [];
  const open = (label: string, link: ReactElement) => <Button nativeButton={false} variant="outline" size="sm" render={link}>{label}</Button>;
  for (const service of attention.servicesDown ?? []) {
    items.push({ key: `status:${service.name}`, icon: favicons.status, tool: "Status", text: `${service.name} is down${service.since ? ` since ${clockFormatter.format(new Date(service.since))}` : ""}`, link: open("View incident", <Link to="/status" hash="incidents" preload="intent" />), urgent: true });
  }
  for (const document of (attention.documentsExpiring ?? []).slice(0, 3)) {
    items.push({ key: `document:${document.filename}`, icon: favicons.markdownShare, tool: "Document Share", text: `${document.filename} expires in ${timeLeft(document.expiresAt - now)}`, link: open("Review document", <Link to="/documents" preload="intent" />), urgent: true });
  }
  if (attention.reviewsOpen) items.push({ key: "reviews", icon: favicons.reviews, tool: "Reviews", text: `${countLabel(attention.reviewsOpen, "round")} from your agents wait${attention.reviewsOpen === 1 ? "s" : ""} for an answer`, link: open("Answer", <Link to="/reviews" preload="intent" />), urgent: false });
  if (attention.moneyReview) items.push({ key: "money", icon: favicons.money, tool: "Money", text: `${countLabel(attention.moneyReview, "row")} need${attention.moneyReview === 1 ? "s" : ""} review before the totals are exact`, link: open("Review", <Link to="/money" search={{ view: "review" }} preload="intent" />), urgent: false });
  if (attention.feedbackUnread) items.push({ key: "feedback", icon: favicons.feedback, tool: "Forms", text: countLabel(attention.feedbackUnread, "unread response"), link: open("Read", <Link to="/feedback" preload="intent" />), urgent: false });
  return items;
}

function toolFacts(id: ProductId, input: { attention: AttentionSummary; facts: DashboardData["facts"]; statuses: Record<string, DirectoryStatus>; operational: number; total: number; now: number; monitorId?: string }): ReactNode {
  const { attention, facts } = input;
  const strong = (value: ReactNode, tone = "") => <strong className={`font-semibold tabular-nums ${tone || "text-foreground"}`}>{value}</strong>;
  switch (id) {
    case "publisher":
      return facts.artifacts === undefined ? <span>Publish pages and files</span> : <span>{strong(facts.artifacts.toLocaleString("en-GB"))} published {facts.artifacts === 1 ? "file" : "files"}</span>;
    case "money":
      return attention.moneyReview === undefined ? <span>Accounts, spending and plans</span> : attention.moneyReview ? <span>{strong(attention.moneyReview, "text-warning")} to review</span> : <span>Nothing to review</span>;
    case "feedback":
      return <>{facts.activeForms === undefined ? null : <span>{strong(facts.activeForms)} open {facts.activeForms === 1 ? "form" : "forms"}</span>}{attention.feedbackUnread === undefined ? null : <span>{strong(attention.feedbackUnread)} unread</span>}</>;
    case "status":
      return input.total ? <span>{strong(`${input.operational} of ${input.total}`)} operational</span> : <span>No checks measured</span>;
    case "markdown-share":
      return facts.documents === undefined ? <span>Share rendered Markdown</span> : <><span>{strong(String(facts.documents))} {facts.documents === 1 ? "document" : "documents"}</span>{facts.nextDocumentExpiry ? <span>next expiry {strong(timeLeft(facts.nextDocumentExpiry - input.now))}</span> : null}</>;
    case "network-console": {
      const status = input.monitorId ? input.statuses[input.monitorId] : undefined;
      return <><span>Tailnet only</span><span className={status?.status === "up" ? "text-positive" : status?.status === "down" ? "text-negative" : ""}>{infrastructureStatus(status)}</span></>;
    }
  }
}

export function timeLeft(ms: number) {
  const hours = Math.max(1, Math.ceil(ms / 3_600_000));
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`;
}

function catalogProducts(snapshot: PrivateSnapshotDocument): CatalogProduct[] {
  const standardMonitorIds = new Set<string>(products.flatMap(({ monitorId }) => monitorId ? [monitorId] : []));
  return snapshot.catalog.entries
    .filter((entry) => entry.lifecycle === "active" && entry.monitor?.enabled && !standardMonitorIds.has(entry.id))
    .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const link = preferredCatalogLink(entry);
      return link ? [{ id: `catalog:${entry.id}`, name: entry.name, description: entry.description, href: link.url, monitorId: entry.id }] : [];
    });
}

function preferredCatalogLink(entry: CatalogEntry) {
  return entry.links.find(({ access }) => access === "private") ?? entry.links.find(({ access }) => access === "restricted") ?? entry.links[0];
}

function statusMap(snapshot: PrivateSnapshotDocument): Record<string, DirectoryStatus> {
  return Object.fromEntries(snapshot.catalog.entries.flatMap((entry) => {
    if (!entry.monitor?.enabled) return [];
    const monitor = snapshot.state.monitors[entry.id];
    const status = dashboardMonitorStatus(entry.monitor, monitor);
    return [[entry.id, {
      status,
      latencyMs: status === "paused" || status === "unavailable" ? null : monitor?.latestObservation?.latencyMs ?? null
    } satisfies DirectoryStatus]];
  }));
}

function infrastructureStatus(status: DirectoryStatus | undefined) {
  if (status?.status === "up") return "Operational";
  if (status?.status === "down") return "Unavailable";
  if (status?.status === "unavailable") return "Not measured";
  if (status?.status === "paused") return "Paused";
  if (status?.status === "checking") return "Checking";
  return "Not monitored";
}

/** "1 check needs attention", "3 checks need attention", or "4 of 4 checks passing". */
export function checksSummary(operational: number, total: number) {
  const failing = total - operational;
  return failing ? `${countLabel(failing, "check")} ${failing === 1 ? "needs" : "need"} attention` : checksPassing(operational, total);
}

function checksPassing(operational: number, total: number) {
  if (!total) return "No checks measured";
  return `${operational.toLocaleString("en-GB")} of ${countLabel(total, "check")} passing`;
}

/** "Money", "Money and Forms", "Money, Forms, and Document Share". */
function listNames(names: readonly string[]) {
  return names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}
