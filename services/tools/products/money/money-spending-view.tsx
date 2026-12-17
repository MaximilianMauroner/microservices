"use client";

import { useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { ChevronRight, Receipt, Tags } from "lucide-react";
import type { MoneyTrackerPageData } from "../../platform/protected-data.js";
import type { MoneyCategory } from "./money-enums.js";
import { Button, buttonVariants } from "@/components/ui/button";
import { CategoryValue, moneyCategoryLabel } from "./money-category-picker.js";
import { Segmented } from "@/components/segmented";
import { countLabel } from "@/lib/count-label";
import {
  EmptyState,
  FlowChart,
  flowTooltip,
  formatDay,
  formatMinor,
  formatMonth,
  formatRatio,
  Legend,
  LegendItem,
  MoneyPanel,
  MonthBars,
  PanelBody,
  SERIES,
  ShareBar,
  SparkBars,
  Stat,
  StatStrip,
  TableTwin,
  toneClass,
  TransactionDescription,
  MoneyTable,
  MoneyTableBody,
  MoneyTableCell,
  MoneyTableHead,
  MoneyTableHeader,
  MoneyTableRow,
} from "./money-ui.js";

type Range = "12" | "24" | "all";

/** Cash flow and categories in one view. Selecting a month filters the categories. */
export function MoneySpendingView({
  spending,
  transferReview,
  reviewCounts,
  initialCategory,
}: Pick<MoneyTrackerPageData, "spending" | "transferReview" | "reviewCounts"> & { initialCategory?: MoneyCategory }) {
  const router = useRouter();
  const [range, setRange] = useState<Range>("12");
  const [selectedMonth, setSelectedMonth] = useState<string>();
  const observed = spending.months.filter((month) => month.observed);
  const months = range === "all" ? observed : observed.slice(-Number(range));
  const monthKeys = months.map((month) => month.month);
  const month = months.find((item) => item.month === selectedMonth);
  const inRange = new Set(monthKeys);
  const categories = (() => {
    const byCategory = new Map<MoneyCategory, Map<string, number>>();
    for (const row of spending.categoryMonths) {
      if (!inRange.has(row.month)) continue;
      const series = byCategory.get(row.category) ?? new Map<string, number>();
      series.set(row.month, (series.get(row.month) ?? 0) + row.amountMinor);
      byCategory.set(row.category, series);
    }
    return [...byCategory].map(([category, series]) => {
      const values = monthKeys.map((key) => series.get(key) ?? 0);
      const total = values.reduce((sum, value) => sum + value, 0);
      return { category, values, total, average: total / Math.max(monthKeys.length, 1), value: selectedMonth ? series.get(selectedMonth) ?? 0 : total };
    }).filter((row) => row.value !== 0 || !selectedMonth).sort((left, right) => right.value - left.value);
  })();

  const shown = categories.filter((row) => row.category !== "uncategorized");
  const selected = shown.find((row) => row.category === initialCategory) ?? shown[0];
  const categoryTotal = categories.reduce((sum, row) => sum + row.value, 0);
  const largest = Math.max(...shown.map((row) => row.value), 1);
  const totals = months.reduce(
    (sum, item) => ({ spend: sum.spend + item.spendMinor, income: sum.income + item.incomeMinor, net: sum.net + item.netCashFlowMinor }),
    { spend: 0, income: 0, net: 0 },
  );
  const uncategorized = categories.find((row) => row.category === "uncategorized")?.value ?? 0;
  const selectedIndex = selectedMonth ? monthKeys.indexOf(selectedMonth) : undefined;
  const selectCategory = (category: MoneyCategory) =>
    void router.navigate({ to: "/money", search: { view: "spending", category }, replace: true, resetScroll: false });

  if (!observed.length) {
    return (
      <MoneyPanel>
        <EmptyState title="No spending history" icon={<Receipt />}>Import a cash or card statement to see income, spending, and categories.</EmptyState>
      </MoneyPanel>
    );
  }
  const span = months.length ? `${formatMonth(months[0]!.month)} – ${formatMonth(months.at(-1)!.month)}` : "";
  return (
    <div className="money-stack">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {month ? <>Showing <strong className="font-semibold text-foreground">{formatMonth(month.month)}</strong></> : <>{span} · {months.length} complete months</>}
        </p>
        <div className="flex items-center gap-2">
          {month ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => setSelectedMonth(undefined)} aria-label={`Show all months instead of ${formatMonth(month.month)}`}>
              {formatMonth(month.month)} ×
            </Button>
          ) : null}
          <Segmented label="Months shown" value={range} onValue={(value) => { setRange(value); setSelectedMonth(undefined); }} options={[["12", "12M"], ["24", "24M"], ["all", "All"]]} />
        </div>
      </div>

      <StatStrip label="Spending summary">
        {month ? (
          <>
            <Stat label="Spent" value={formatMinor(month.spendMinor)} detail={`Average ${formatMinor(totals.spend / Math.max(months.length, 1))}`} />
            <Stat label="Income" value={formatMinor(month.incomeMinor)} />
            <Stat label="Net flow" value={formatMinor(month.netCashFlowMinor, { signed: true })} tone={month.netCashFlowMinor} detail={month.incomeMinor ? `${formatRatio(month.netCashFlowMinor / month.incomeMinor)} saved` : "No income"} />
          </>
        ) : (
          <>
            <Stat label="Spent" value={formatMinor(totals.spend)} detail={`${formatMinor(totals.spend / Math.max(months.length, 1))} per month`} />
            <Stat label="Income" value={formatMinor(totals.income)} detail={`${formatMinor(totals.income / Math.max(months.length, 1))} per month`} />
            <Stat label="Net flow" value={formatMinor(totals.net, { signed: true })} tone={totals.net} detail={totals.income ? `${formatRatio(totals.net / totals.income)} saved` : "No income"} />
          </>
        )}
        <Stat
          label="Uncategorized"
          value={formatMinor(uncategorized)}
          detail={reviewCounts.uncategorized ? <Button nativeButton={false} variant="outline" size="sm" render={<Link to="/money" search={{ view: "review" }} />}>Review {reviewCounts.uncategorized.toLocaleString("en-GB")}</Button> : "None"}
        />
      </StatStrip>

      <MoneyPanel
        title="Monthly cash flow"
        description={
          <>
            Refunds lower spending. Transfers between your accounts are left out.
            {transferReview.unresolvedNegativeCount + transferReview.unresolvedPositiveCount ? (
              <> <Link to="/money" search={{ view: "review" }} className="text-warning hover:underline">{(transferReview.unresolvedNegativeCount + transferReview.unresolvedPositiveCount).toLocaleString("en-GB")} transfers still need a treatment.</Link></>
            ) : null}
          </>
        }
        actions={
          <Legend>
            <LegendItem color={SERIES.income}>Income</LegendItem>
            <LegendItem color={SERIES.spending}>Spending</LegendItem>
            <LegendItem color={SERIES.net} shape="dot">Net</LegendItem>
          </Legend>
        }
      >
        <PanelBody>
          <FlowChart
            label={`Monthly income and spending with net flow, ${span}. Select a month to filter the categories.`}
            months={months.map((item) => ({ label: formatMonth(item.month).slice(0, 3), income: item.incomeMinor / 100, spending: (item.spendMinor + item.feesMinor + item.taxesMinor) / 100, net: item.netCashFlowMinor / 100 }))}
            selected={selectedIndex}
            onSelect={(index) => setSelectedMonth((current) => (current === monthKeys[index] ? undefined : monthKeys[index]))}
            tooltip={(index) => ({ ...flowTooltip(months[index]!), hint: selectedMonth === monthKeys[index] ? "Select again to show all months" : "Select to filter the categories" })}
          />
        </PanelBody>
        <TableTwin label="View monthly cash flow as a table">
          <MoneyTable>
            <MoneyTableHeader>
              <MoneyTableRow><MoneyTableHead>Month</MoneyTableHead><MoneyTableHead className="num">Income</MoneyTableHead><MoneyTableHead className="num">Refunds deducted</MoneyTableHead><MoneyTableHead className="num">Net spending</MoneyTableHead><MoneyTableHead className="num">Fees and taxes</MoneyTableHead><MoneyTableHead className="num">Net flow</MoneyTableHead></MoneyTableRow>
            </MoneyTableHeader>
            <MoneyTableBody>
              {[...months].reverse().map((item) => (
                <MoneyTableRow key={item.month}>
                  <MoneyTableCell><button type="button" className="money-inline-link min-h-11" aria-pressed={selectedMonth === item.month} onClick={() => setSelectedMonth((current) => current === item.month ? undefined : item.month)}>{formatMonth(item.month)}</button></MoneyTableCell>
                  <MoneyTableCell className="num">{formatMinor(item.incomeMinor)}</MoneyTableCell>
                  <MoneyTableCell className="num">{formatMinor(item.refundsMinor)}</MoneyTableCell>
                  <MoneyTableCell className="num">{formatMinor(-item.spendMinor)}</MoneyTableCell>
                  <MoneyTableCell className="num">{formatMinor(-(item.feesMinor + item.taxesMinor))}</MoneyTableCell>
                  <MoneyTableCell className={`num ${toneClass(item.netCashFlowMinor)}`}>{formatMinor(item.netCashFlowMinor, { signed: true })}</MoneyTableCell>
                </MoneyTableRow>
              ))}
            </MoneyTableBody>
          </MoneyTable>
        </TableTwin>
      </MoneyPanel>

      <div className="money-grid money-grid--split">
        <MoneyPanel title="Categories" description="Select a month in the chart or table to filter. Select a category to see its details.">
          <div className="mt-2 overflow-x-auto">
            {shown.length ? (
              <MoneyTable aria-label="Spending categories" className="money-table--rows">
                <MoneyTableHeader>
                  <MoneyTableRow>
                    <MoneyTableHead>Category</MoneyTableHead>
                    <MoneyTableHead className="num">{month ? formatMonth(month.month, true) : "Total"}</MoneyTableHead>
                    <MoneyTableHead className="hide-sm">Share</MoneyTableHead>
                    <MoneyTableHead className="num hide-sm">{month ? "vs average" : "Per month"}</MoneyTableHead>
                    <MoneyTableHead className="num">Trend</MoneyTableHead>
                  </MoneyTableRow>
                </MoneyTableHeader>
                <MoneyTableBody>
                  {shown.map((row) => {
                    const delta = row.value - row.average;
                    return (
                      <MoneyTableRow
                        key={row.category}
                        data-selectable
                        aria-selected={row.category === selected?.category}
                        tabIndex={0}
                        onClick={() => selectCategory(row.category)}
                        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectCategory(row.category); } }}
                      >
                        <MoneyTableCell data-label="Category"><CategoryValue category={row.category} /></MoneyTableCell>
                        <MoneyTableCell data-label="Spending" className="num">{formatMinor(row.value)}</MoneyTableCell>
                        <MoneyTableCell data-label="Share" className="hide-sm w-[28%]">
                          <span className="flex items-center gap-2">
                            <ShareBar ratio={row.value / largest} className="flex-1" />
                            <span className="w-11 text-right text-xs text-muted-foreground tabular-nums">{formatRatio(categoryTotal ? row.value / categoryTotal : 0)}</span>
                          </span>
                        </MoneyTableCell>
                        <MoneyTableCell data-label={month ? "vs average" : "Per month"} data-suffix={month ? "vs average" : "a month"} className={`num hide-sm ${month ? toneClass(-delta) : ""}`}>{month ? formatMinor(delta, { signed: true }) : formatMinor(row.average)}</MoneyTableCell>
                        <MoneyTableCell data-label="Trend" className="num"><SparkBars values={row.values.slice(-12)} highlight={selectedIndex === undefined ? undefined : selectedIndex - Math.max(0, row.values.length - 12)} /></MoneyTableCell>
                      </MoneyTableRow>
                    );
                  })}
                </MoneyTableBody>
              </MoneyTable>
            ) : (
              <EmptyState title="No categorized spending in this range" icon={<Tags />} />
            )}
          </div>
        </MoneyPanel>
        {selected ? <CategoryDetail spending={spending} category={selected.category} values={selected.values} labels={monthKeys} average={selected.average} selectedMonth={selectedMonth} /> : <span />}
      </div>
    </div>
  );
}

function CategoryDetail({
  spending,
  category,
  values,
  labels,
  average,
  selectedMonth,
}: {
  spending: MoneyTrackerPageData["spending"];
  category: MoneyCategory;
  values: readonly number[];
  labels: readonly string[];
  average: number;
  selectedMonth?: string;
}) {
  const period = new Set(selectedMonth ? [selectedMonth] : labels);
  const merchants = [...spending.merchantMonths.filter((row) => row.category === category && period.has(row.month)).reduce((totals, row) => {
    const total = totals.get(row.description) ?? { amount: 0, count: 0 };
    totals.set(row.description, { amount: total.amount + row.amountMinor, count: total.count + row.count });
    return totals;
  }, new Map<string, { amount: number; count: number }>())].sort((left, right) => right[1].amount - left[1].amount).slice(0, 6);
  const topMerchant = Math.max(...merchants.map(([, value]) => Math.abs(value.amount)), 1);
  const recent = spending.categoryActivity.filter((row) => row.category === category && period.has(row.occurredAt.slice(0, 7))).slice(0, 5);
  const total = selectedMonth ? values[labels.indexOf(selectedMonth)] ?? 0 : values.reduce((sum, value) => sum + value, 0);
  return (
    <MoneyPanel
      title={moneyCategoryLabel(category)}
      description={selectedMonth ? `${formatMinor(total)} in ${formatMonth(selectedMonth)}` : `${formatMinor(total)} in ${countLabel(labels.length, "month")} · ${formatMinor(average)} per month`}
      actions={
        <Link to="/money" search={{ view: "transactions", category, fromMonth: selectedMonth ?? labels[0], toMonth: selectedMonth ?? labels.at(-1) }} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          Transactions
          <ChevronRight />
        </Link>
      }
    >
      <PanelBody className="grid grid-cols-1 gap-4">
        <MonthBars
          label={`${moneyCategoryLabel(category)} spending per month with the average as a dashed line`}
          values={values.map((value) => value / 100)}
          labels={labels.map((label) => formatMonth(label).slice(0, 3))}
          highlight={selectedMonth ? labels.indexOf(selectedMonth) : labels.length - 1}
          average={average / 100}
          tooltip={(index) => ({ title: formatMonth(labels[index]!), rows: [[moneyCategoryLabel(category), formatMinor(values[index] ?? 0), SERIES.primary], ["Average", formatMinor(average)]] })}
        />
        <section aria-label="Largest merchants">
          <h3 className="mb-2 text-xs text-muted-foreground">Largest merchants{selectedMonth ? `, ${formatMonth(selectedMonth)}` : ""}</h3>
          {merchants.length ? (
            <div className="grid gap-2">
              {merchants.map(([name, value]) => (
                <div key={name} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_5.5rem] items-center gap-3 text-sm">
                  <span className="truncate" title={name}>{name}</span>
                  <ShareBar ratio={value.amount / topMerchant} />
                  <span className="text-right tabular-nums">{formatMinor(value.amount)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No merchants in this period.</p>
          )}
        </section>
        {recent.length ? (
          <section aria-label="Latest transactions">
            <h3 className="mb-1 text-xs text-muted-foreground">Latest transactions</h3>
            <div className="divide-y">
              {recent.map((row) => (
                <div key={row.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                  <TransactionDescription className="flex-1" description={row.description} sourceType={row.sourceType} />
                  <span className="shrink-0 text-muted-foreground">{formatDay(row.occurredAt)}</span>
                  <span className="w-20 shrink-0 text-right tabular-nums">{formatMinor(row.amountMinor, { precise: true, signed: true })}</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </PanelBody>
    </MoneyPanel>
  );
}
