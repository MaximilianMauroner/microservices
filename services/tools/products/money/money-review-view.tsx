"use client";

import { useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { Check, CircleCheck, RefreshCw } from "lucide-react";
import type { MoneyTrackerPageData } from "../../platform/protected-data.js";
import { MAX_DUPLICATE_DECISIONS, type MoneyCategory, type MoneyTransferDisposition } from "./money-enums.js";
import type { MoneyActivityItem, MoneyDuplicatePair, MoneyReviewCategoryItem, MoneyTransferReviewGroup } from "./money-repository.js";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { BalanceForm } from "./money-balance-form.js";
import { MoneyCategoryPicker, moneyCategoryLabel } from "./money-category-picker.js";
import { isRuleCategorized } from "./money-category-rules.js";
import { MoneyImportDrop, MoneyImportHistory } from "./money-ledger-views.js";
import { MoneyRulesView } from "./money-rules-view.js";
import { MONEY_REVIEW_TABS, moneyReviewCount, staleMoneyCashAccounts, type MoneyReviewTab } from "./money-tracker-navigation.js";
import { EmptyState, formatDay, formatMinor, formatMonth, MoneyPanel, positionStatusLabel, TransactionDescription } from "./money-ui.js";
import { countLabel } from "@/lib/count-label";
import { LocalTimestamp } from "../../platform/ui/components/local-time.js";
import { moneyJson } from "./money-requests.js";

const TAB_LABELS: Record<MoneyReviewTab, string> = { queue: "Queue", rules: "Rules", imports: "Imports" };
const TREATMENTS: readonly (readonly [MoneyTransferDisposition, string])[] = [
  ["internal_transfer", "Own-account transfer"],
  ["spend", "Spending"],
  ["income", "Income"],
  ["refund", "Refund"],
  ["excluded", "Leave out"],
];
const VISIBLE_GROUPS = 8;

/** One place for the work that keeps rows out of the totals, plus the rules and imports behind it. */
export function MoneyReviewView(props: MoneyTrackerPageData & { tab: MoneyReviewTab; rule?: string }) {
  const staleAccounts = staleMoneyCashAccounts(props);
  const stalePrices = props.marketData.positions.filter((position) => position.state !== "fresh");
  const counts: Record<MoneyReviewTab, number> = {
    queue: moneyReviewCount(props.reviewCounts),
    rules: props.categoryRules.length + props.transferRules.length + props.transferPairRules.length,
    imports: props.imports.length,
  };
  return (
    <div className="money-stack">
      <nav className="flex gap-1 border-b" aria-label="Review sections">
        {MONEY_REVIEW_TABS.map((tab) => (
          <Link
            key={tab}
            to="/money"
            search={{ view: "review", tab: tab === "queue" ? undefined : tab }}
            aria-current={props.tab === tab ? "page" : undefined}
            className={`-mb-px inline-flex min-h-11 items-center gap-2 border-b-2 px-3 text-sm font-medium ${props.tab === tab ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {TAB_LABELS[tab]}
            <Badge variant="outline">{tab === "queue" ? countLabel(counts[tab], "row") : counts[tab].toLocaleString("en-GB")}</Badge>
          </Link>
        ))}
      </nav>
      {props.tab === "rules" ? (
        <MoneyRulesView {...props} rulePrefill={props.rule} />
      ) : props.tab === "imports" ? (
        <>
          <MoneyImportDrop lastImport={props.imports[0] ? formatDay(props.imports[0].committedAt) : undefined} />
          <MoneyImportHistory imports={props.imports} />
        </>
      ) : (
        <Queue {...props} staleAccounts={staleAccounts} stalePrices={stalePrices} />
      )}
    </div>
  );
}

function Queue(props: MoneyTrackerPageData & { staleAccounts: readonly string[]; stalePrices: MoneyTrackerPageData["marketData"]["positions"] }) {
  const empty = !props.reviewCounts.duplicates && !props.reviewQueue.items.length && !props.transferReviewGroups.length && !props.stalePrices.length && !props.staleAccounts.length;
  return (
    <>
      <MoneyImportDrop lastImport={props.imports[0] ? formatDay(props.imports[0].committedAt) : undefined} />
      {empty ? (
        <MoneyPanel>
          <EmptyState title="Nothing to review" icon={<CircleCheck />}>Every row has a category, every transfer has a treatment, and prices and balances are current.</EmptyState>
        </MoneyPanel>
      ) : null}
      {props.reviewCounts.otherRows ? (
        <p className="px-1 text-xs text-muted-foreground">
          {countLabel(props.reviewCounts.otherRows, "spending or refund row", "spending and refund rows")} got the broad category Other from a rule. <Link to="/money" search={{ view: "transactions", category: "other" }} className="money-inline-link">Review Other rows</Link>
        </p>
      ) : null}
      {props.duplicatePairs.length ? <DuplicateQueue pairs={props.duplicatePairs} /> : null}
      {props.reviewQueue.items.length ? <CategorizeQueue items={props.reviewQueue.items} common={props.reviewQueue.commonCategories} total={props.reviewCounts.uncategorized} spendingRows={props.reviewCounts.spendingRows} /> : null}
      {props.transferReviewGroups.length ? <TransferQueue groups={props.transferReviewGroups} /> : null}
      {props.stalePrices.length || props.staleAccounts.length ? (
        <div className="money-grid money-grid--two">
          {props.stalePrices.length ? <PriceQueue positions={props.stalePrices} /> : null}
          {props.staleAccounts.length ? <BalanceQueue accounts={props.staleAccounts} labels={props.accountLabels} lastObserved={props.accountLastObserved} months={props.months} /> : null}
        </div>
      ) : null}
    </>
  );
}

function QueueTitle({ title, count }: { title: string; count: number }) {
  return (
    <span className="flex items-center gap-2">
      {title}
      <Badge variant="outline" className={count ? "text-warning" : "text-positive"}>{count.toLocaleString("en-GB")}</Badge>
    </span>
  );
}

/** Rows that Revolut may have exported twice. The importer keeps both, because only the person can tell. */
export function DuplicateQueue({ pairs }: { pairs: readonly MoneyDuplicatePair[] }) {
  const router = useRouter();
  const [saving, setSaving] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [showAll, setShowAll] = useState(false);
  const open = pairs.filter((pair) => !pair.decision);
  const decided = pairs.filter((pair) => pair.decision);
  const decide = async (key: string, chosen: readonly MoneyDuplicatePair[], decision: "same" | "different" | "open") => {
    setSaving(key);
    setError(undefined);
    setNotice(undefined);
    try {
      let skipped = 0;
      for (let from = 0; from < chosen.length; from += MAX_DUPLICATE_DECISIONS) {
        skipped += (await moneyJson<{ skippedCount: number }>("/api/money/duplicates", { pairIds: chosen.slice(from, from + MAX_DUPLICATE_DECISIONS).map((pair) => pair.id), decision })).skippedCount;
      }
      if (skipped) setNotice(`${countLabel(skipped, "pair")} not joined, because a statement or another answer shows that the payments are different.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The decision was not saved.");
    }
    // An earlier part of the pairs can be saved when a later one fails.
    try {
      await router.invalidate();
    } finally {
      setSaving(undefined);
    }
  };
  return (
    <MoneyPanel
      title={<QueueTitle title="Possible duplicates" count={open.length} />}
      description={open.length ? "Revolut may have exported these payments twice, with other times or another name. Both rows count until you decide, and a day can lack its balance." : "Every possible duplicate has a decision."}
      actions={open.length > 1 ? (
        <Button type="button" size="sm" variant="outline" disabled={saving !== undefined} onClick={() => void decide("all", open, "same")}>
          {saving === "all" ? "Saving…" : `All ${open.length.toLocaleString("en-GB")} are the same`}
        </Button>
      ) : undefined}
    >
      {error ? <p className="px-4 pt-2 text-sm text-negative" role="alert">{error}</p> : null}
      {notice ? <p className="px-4 pt-2 text-sm text-muted-foreground" role="status">{notice}</p> : null}
      {open.length ? (
        <ul className="mt-2 divide-y border-t">
          {(showAll ? open : open.slice(0, VISIBLE_GROUPS)).map((pair) => (
            <li key={pair.id} className="grid gap-2 px-4 py-3" aria-busy={saving === pair.id || undefined}>
              <DuplicateRows pair={pair} />
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" size="sm" variant="outline" disabled={saving !== undefined} onClick={() => void decide(pair.id, [pair], "same")}>Same payment</Button>
                <Button type="button" size="sm" variant="outline" disabled={saving !== undefined} onClick={() => void decide(pair.id, [pair], "different")}>Different payments</Button>
                <span className="text-xs text-muted-foreground">{pair.copy.accountName}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {open.length > VISIBLE_GROUPS && !showAll ? (
        <div className="border-t px-4 py-2.5">
          <Button type="button" size="sm" variant="ghost" onClick={() => setShowAll(true)}>Show {(open.length - VISIBLE_GROUPS).toLocaleString("en-GB")} more</Button>
        </div>
      ) : null}
      {decided.length ? (
        <details className="border-t px-4 py-2.5 text-xs text-muted-foreground">
          <summary className="cursor-pointer">{countLabel(decided.length, "decision")} made</summary>
          <ul className="mt-2 grid gap-3">
            {decided.map((pair) => (
              <li key={pair.id} className="grid gap-1">
                <div id={`decided-${pair.id}`}><DuplicateRows pair={pair} /></div>
                <div className="flex items-center justify-between gap-3">
                  <span>{pair.decision === "same" ? "Same payment, counted once" : "Different payments"}</span>
                  <Button type="button" size="sm" variant="ghost" disabled={saving !== undefined} aria-describedby={`decided-${pair.id}`} onClick={() => void decide(pair.id, [pair], "open")}>Undo</Button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </MoneyPanel>
  );
}

function DuplicateRows({ pair }: { pair: MoneyDuplicatePair }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <div className="grid min-w-0 gap-0.5">
        <DuplicateRow item={pair.original} label="Stored" />
        <DuplicateRow item={pair.copy} label="Again" />
      </div>
      <strong className="shrink-0 font-semibold tabular-nums">{formatMinor(pair.copy.amountMinor, { precise: true })}</strong>
    </div>
  );
}

function DuplicateRow({ item, label }: { item: MoneyActivityItem; label: string }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-sm">
      <span className="w-12 shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="min-w-0 sm:flex sm:items-baseline sm:gap-2">
        <TransactionDescription className="font-semibold" description={item.description} sourceType={item.sourceType} />
        <span className="block shrink-0 text-xs text-muted-foreground tabular-nums"><LocalTimestamp value={item.occurredAt} fallback={formatDay(item.occurredAt)} /></span>
      </div>
    </div>
  );
}

/**
 * Uncategorized spending, one entry per merchant description and account. A group with more rows defaults to
 * categorizing all of them plus future imports, so the queue is worked through merchant by merchant, not row by row.
 */
function CategorizeQueue({ items, common, total, spendingRows }: { items: readonly MoneyReviewCategoryItem[]; common: readonly MoneyCategory[]; total: number; spendingRows?: number }) {
  const router = useRouter();
  const [done, setDone] = useState<readonly Readonly<{ id: string; description: string; category: MoneyCategory; affected: number }>[]>([]);
  const [scope, setScope] = useState<Record<string, "transaction" | "merchant">>({});
  const [saving, setSaving] = useState<string>();
  const [error, setError] = useState<string>();
  const open = items.filter((item) => !done.some((entry) => entry.id === item.id));
  const remaining = categorizeRemaining(total, items, done);
  const shownRows = open.reduce((sum, item) => sum + item.similarCount + 1, 0);
  const picks = (item: MoneyReviewCategoryItem) => [...new Set([...item.suggestions, ...common])].slice(0, 3);
  const scopeOf = (item: MoneyReviewCategoryItem) => scope[item.id] ?? (isRuleCategorized(item) && item.similarCount ? "merchant" : "transaction");
  const apply = async (item: MoneyReviewCategoryItem, category: MoneyCategory) => {
    setSaving(item.id);
    setError(undefined);
    try {
      const createRule = isRuleCategorized(item) && scopeOf(item) === "merchant";
      const response = await fetch("/api/money/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId: item.id, category, createRule }),
      });
      const body = (await response.json().catch(() => ({}))) as { affectedCount?: number; message?: string };
      if (!response.ok) throw new Error(body.message ?? `The category was not saved (${response.status}).`);
      setDone((current) => [...current, { id: item.id, description: item.description, category, affected: body.affectedCount ?? 1 }]);
      await router.invalidate();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The category was not saved.");
    } finally {
      setSaving(undefined);
    }
  };
  return (
    <MoneyPanel
      title={<QueueTitle title="Categorize" count={remaining} />}
      description={spendingRows && remaining < spendingRows
        ? `${countLabel(remaining, "row")} of ${spendingRows.toLocaleString("en-GB")} spending and refund rows. Grouped by merchant, largest first.`
        : "Grouped by merchant, largest first."}
    >
      {error ? <p className="px-4 pt-2 text-sm text-negative" role="alert">{error}</p> : null}
      <ul className="mt-2 divide-y border-t">
        {/* Newest first and above the queue, so the confirmation is where the person just clicked. */}
        {[...done].reverse().map((entry) => (
          <li key={entry.id} className="flex items-center gap-2 bg-positive/5 px-4 py-2.5 text-sm text-muted-foreground" role="status">
            <Check className="size-4 text-positive" aria-hidden="true" />
            <span>
              {entry.description} → <strong className="font-medium text-foreground">{moneyCategoryLabel(entry.category)}</strong>
              {entry.affected > 1 ? ` · ${countLabel(entry.affected, "row")}` : ""}
            </span>
          </li>
        ))}
        {open.map((item) => {
          const options = picks(item);
          const rule = isRuleCategorized(item);
          const rows = item.similarCount + 1;
          const busy = saving === item.id;
          return (
            <li key={item.id} className="grid gap-2 px-4 py-3" aria-busy={busy || undefined}>
              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0">
                  <TransactionDescription className="text-sm font-semibold" description={item.description} sourceType={item.sourceType} />
                  <p className="truncate text-xs text-muted-foreground">
                    {item.accountName} · {rows > 1 ? `${countLabel(rows, "row")} · ${formatDay(item.firstOccurredAt)} – ${formatDay(item.occurredAt)}` : formatDay(item.occurredAt)}
                  </p>
                </div>
                <span className="shrink-0 text-right">
                  <strong className="block font-semibold tabular-nums">{formatMinor(rows > 1 ? item.groupTotalMinor : item.amountMinor, { precise: true })}</strong>
                  {rows > 1 ? <span className="block text-xs text-muted-foreground tabular-nums">latest {formatMinor(item.amountMinor, { precise: true })}</span> : null}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {options.map((category, index) => (
                  // Only a category this merchant had before is highlighted. Common categories are offered quietly,
                  // because one click here can categorize every row of the group.
                  <Button key={category} type="button" size="sm" variant={index === 0 && item.suggestions.includes(category) ? "secondary" : "outline"} disabled={saving !== undefined} onClick={() => void apply(item, category)}>
                    {moneyCategoryLabel(category)}
                  </Button>
                ))}
                <MoneyCategoryPicker compact value="uncategorized" disabled={saving !== undefined} ariaLabel={`Choose a category for ${item.description}`} onValue={(category) => void apply(item, category)} />
                {busy ? <span className="text-xs text-muted-foreground" role="status">Saving…</span> : null}
                {rule ? <Link to="/money" search={{ view: "review", tab: "rules", rule: item.description }} className="money-inline-link ml-auto text-xs">Write a rule</Link> : null}
              </div>
              {rule ? (
                <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <legend className="sr-only">Which rows get the category for {item.description}</legend>
                  <RadioGroup
                    className="flex flex-wrap items-center gap-x-4 gap-y-1"
                    value={scopeOf(item)}
                    onValueChange={(value) => setScope((current) => ({ ...current, [item.id]: value as "transaction" | "merchant" }))}
                  >
                    <div className="inline-flex items-center gap-1.5">
                      <RadioGroupItem id={`scope-${item.id}-merchant`} value="merchant" />
                      <label htmlFor={`scope-${item.id}-merchant`}>{rows > 1 ? `All ${rows.toLocaleString("en-GB")} rows and future imports` : "This row and future imports"}</label>
                    </div>
                    <div className="inline-flex items-center gap-1.5">
                      <RadioGroupItem id={`scope-${item.id}-transaction`} value="transaction" />
                      <label htmlFor={`scope-${item.id}-transaction`}>{rows > 1 ? `Only the latest, ${formatDay(item.occurredAt)}` : "Only this row"}</label>
                    </div>
                  </RadioGroup>
                </fieldset>
              ) : null}
            </li>
          );
        })}
      </ul>
      {remaining > shownRows ? (
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
          These groups cover {shownRows.toLocaleString("en-GB")} of {remaining.toLocaleString("en-GB")} rows. Smaller groups appear as you finish these.{" "}
          <Link to="/money" search={{ view: "transactions", review: true }} className="money-inline-link">Open all in Transactions</Link>
        </p>
      ) : null}
    </MoneyPanel>
  );
}

/**
 * Rows still to categorize. The server total already excludes saved rows once the route data refreshes, which also
 * drops them from `items`. Only saved rows the refresh has not caught up with yet are subtracted here, one each,
 * because a merchant rule can also change rows that were never in the uncategorized total.
 */
export function categorizeRemaining(total: number, items: readonly Pick<MoneyReviewCategoryItem, "id">[], done: readonly Readonly<{ id: string }>[]) {
  const pending = done.filter((entry) => items.some((item) => item.id === entry.id)).length;
  return Math.max(total - pending, 0);
}

function TransferQueue({ groups }: { groups: readonly MoneyTransferReviewGroup[] }) {
  const router = useRouter();
  const [choice, setChoice] = useState<Record<string, MoneyTransferDisposition>>({});
  const [saving, setSaving] = useState<string>();
  const [error, setError] = useState<string>();
  const rows = groups.reduce((sum, group) => sum + group.count, 0);
  const apply = async (group: MoneyTransferReviewGroup) => {
    const disposition = choice[group.representativeId];
    if (!disposition) return;
    setSaving(group.representativeId);
    setError(undefined);
    try {
      const response = await fetch("/api/money/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionIds: group.items.map((item) => item.id), disposition }),
      });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { message?: string }).message ?? `The treatment was not saved (${response.status}).`);
      await router.invalidate();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The treatment was not saved.");
    } finally {
      setSaving(undefined);
    }
  };
  return (
    <MoneyPanel
      title={<QueueTitle title="Transfers" count={groups.length} />}
      description={`${countLabel(rows, "row")} in ${countLabel(groups.length, "group")}. Own transfers do not count as income or spending.`}
      actions={<Link to="/money" search={{ view: "review", tab: "rules" }} className="money-inline-link">Make a rule</Link>}
    >
      {error ? <p className="px-4 pt-2 text-sm text-negative" role="alert">{error}</p> : null}
      <ul className="mt-2 divide-y border-t">
        {groups.slice(0, VISIBLE_GROUPS).map((group) => {
          const selected = choice[group.representativeId];
          return (
            <li key={group.representativeId} className="grid gap-2.5 px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 text-sm">
                  <strong className="font-semibold">{group.description || group.sourceType}</strong>{" "}
                  <span className="text-xs text-muted-foreground">
                    {group.accountName} · {group.direction === "inflow" ? "incoming" : "outgoing"} · {countLabel(group.count, "row")}
                  </span>
                </p>
                <strong className="shrink-0 font-semibold tabular-nums">{formatMinor(group.totalMinor, { precise: true, signed: true })}</strong>
              </div>
              <p className="text-xs text-muted-foreground">
                {group.items.slice(0, 3).map((item) => `${formatDay(item.occurredAt)} ${formatMinor(item.amountMinor, { precise: true, signed: true })}`).join(" · ")}
                {group.items.length > 3 ? ` · ${group.items.length - 3} more` : ""}
              </p>
              <p className="text-xs text-muted-foreground">Suggested: Own transfer</p>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Treatment for ${group.description}`}>
                {TREATMENTS.map(([disposition, label]) => (
                  <Button key={disposition} type="button" size="sm" className={disposition === "internal_transfer" ? "border-primary" : undefined} variant={selected === disposition ? "secondary" : "outline"} aria-pressed={selected === disposition} onClick={() => setChoice((current) => ({ ...current, [group.representativeId]: disposition }))}>
                    {selected === disposition ? <Check /> : null}
                    {label}
                  </Button>
                ))}
                <span className="flex-1" />
                <Button type="button" size="sm" disabled={!selected || saving !== undefined} onClick={() => void apply(group)}>
                  {saving === group.representativeId ? "Saving…" : group.count === 1 ? "Apply" : `Apply to ${countLabel(group.count, "row")}`}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {groups.length > VISIBLE_GROUPS ? (
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">{countLabel(groups.length - VISIBLE_GROUPS, "more group")} {groups.length - VISIBLE_GROUPS === 1 ? "appears" : "appear"} as you finish these.</p>
      ) : null}
    </MoneyPanel>
  );
}

function PriceQueue({ positions }: { positions: MoneyTrackerPageData["marketData"]["positions"] }) {
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const refresh = async () => {
    setRefreshing(true);
    setError(undefined);
    try {
      const response = await fetch("/api/money/market-data", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { message?: string }).message ?? `Prices were not refreshed (${response.status}).`);
      await router.invalidate();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Prices were not refreshed.");
    } finally {
      setRefreshing(false);
    }
  };
  const hasStale = positions.some((position) => position.state === "stale");
  const hasUnpriced = positions.some((position) => position.state === "unpriced");
  const description = hasStale && hasUnpriced
    ? "Stale positions use their last known price; unpriced positions are left out of portfolio value."
    : hasUnpriced
      ? "Positions without a price are left out of portfolio value."
      : "Portfolio value uses the last known price for these positions.";
  return (
    <MoneyPanel
      title={<QueueTitle title="Prices" count={positions.length} />}
      description={description}
      actions={
        <Button type="button" size="sm" variant="outline" disabled={refreshing} onClick={() => void refresh()}>
          <RefreshCw />
          {refreshing ? "Refreshing…" : "Refresh prices"}
        </Button>
      }
    >
      {error ? <p className="px-4 pt-2 text-sm text-negative" role="alert">{error}</p> : null}
      <ul className="mt-2 divide-y border-t text-sm">
        {positions.map((position) => (
          <li key={position.canonicalKey} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <span className="min-w-0 truncate font-medium">{position.name}</span>
            <span className="shrink-0 text-muted-foreground">{positionStatusLabel(position)}</span>
          </li>
        ))}
      </ul>
    </MoneyPanel>
  );
}

function BalanceQueue({
  accounts,
  labels,
  lastObserved,
  months,
}: {
  accounts: readonly string[];
  labels: Record<string, string>;
  lastObserved: Record<string, string>;
  months: MoneyTrackerPageData["months"];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string>();
  const latest = months.at(-1);
  return (
    <MoneyPanel title={<QueueTitle title="Balances" count={accounts.length} />} description="Cash accounts without a balance this month. Their last balance is carried.">
      <ul className="mt-2 divide-y border-t text-sm">
        {accounts.map((account) => (
          <li key={account}>
            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0">
                <span className="block truncate font-medium">{labels[account] ?? account}</span>
                <span className="text-xs text-muted-foreground">Last balance {lastObserved[account] ? formatMonth(lastObserved[account]!) : "never"}</span>
              </span>
              <Button type="button" size="sm" variant="outline" aria-expanded={editing === account} onClick={() => setEditing(editing === account ? undefined : account)}>
                Update
              </Button>
            </div>
            {editing === account ? (
              <BalanceForm
                accountId={account}
                label={labels[account] ?? account}
                value={latest?.values[account]}
                onCancel={() => setEditing(undefined)}
                onDone={async () => {
                  setEditing(undefined);
                  await router.invalidate();
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </MoneyPanel>
  );
}
