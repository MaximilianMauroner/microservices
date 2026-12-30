"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowDownRight, ArrowLeftRight, ArrowUpRight, CalendarCheck, ChevronRight, CircleAlert, Landmark, LoaderCircle, Tags, TrendingUp, Upload, Wallet } from "lucide-react";
import type { MoneyTrackerPageData } from "../../platform/protected-data.js";
import {
  moneyFinancialHistory,
  moneyFinancialPosition,
  moneyTrackerTrendStats,
} from "./money-tracker-domain.js";
import { AppShell } from "@/components/app-shell";
import { favicons } from "@/favicons";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { countLabel } from "@/lib/count-label";
import { Slider } from "@/components/ui/slider";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { MoneyCategory } from "./money-enums.js";
import type { MoneyActivityPage } from "./money-repository.js";
import { MoneySpendingView, MoneyActivityView, MoneyInvestmentsView, MoneyReviewView } from "./money-view-loading.js";
import { groupMonth, type GroupedMonth, type Month } from "./money-history.js";
import { MoneyCheckInBridge } from "./money-checkin-card.js";
import { BalanceForm } from "./money-balance-form.js";
import { moneyJson } from "./money-requests.js";
import { moneyCategoryLabel } from "./money-category-picker.js";
import { projectMoneyTrajectory } from "./money-plan-domain.js";
import { Segmented } from "@/components/segmented";
import { parseEuroAmount } from "./money-amount-input.js";
import {
  MoneyNav,
  moneyReviewCount,
  staleMoneyCashAccounts,
  moneyViewTitle,
  type MoneyReviewTab,
  type MoneyTrackerView,
} from "./money-tracker-navigation.js";
import {
  BulletBar,
  EmptyState,
  FanChart,
  type FanPoint,
  FlowChart,
  formatCompact,
  formatDay,
  formatEuro,
  formatMinor,
  formatMonth,
  formatRatio,
  Legend,
  LegendItem,
  LineTrendChart,
  MoneyPanel,
  PanelBody,
  PanelFooter,
  flowTooltip,
  SERIES,
  SparkLine,
  Stat,
  StatStrip,
  TableTwin,
  toneClass,
  MoneyTable,
  MoneyTableBody,
  MoneyTableCell,
  MoneyTableHead,
  MoneyTableHeader,
  MoneyTableRow,
} from "./money-ui.js";

export type { MoneyTrackerView } from "./money-tracker-navigation.js";
type Period = "6m" | "1y" | "5y" | "all";

const SUBTITLES: Record<MoneyTrackerView, string> = {
  overview: "Net worth, what changed, and where it is going",
  spending: "Income, spending, and categories by month",
  transactions: "Every imported row. Change a category in its row",
  accounts: "Balances and how current they are",
  investments: "Positions, prices, and gains",
  plan: "A projection from your own history, not a promise",
  review: "Everything that keeps rows out of your totals",
};

export function MoneyTrackerPage(
  props: MoneyTrackerPageData & {
    view: MoneyTrackerView;
    tab?: MoneyReviewTab;
    /** Description text that starts a new category rule. */
    rule?: string;
    category?: MoneyCategory;
    review?: boolean;
    fromMonth?: string;
    toMonth?: string;
  },
) {
  const reviewCount = moneyReviewCount(props.reviewCounts);
  return (
    <>
      <AppShell product="Money" accent="emerald" icon={favicons.money} />
      <main id="main" className="money-page">
        <MoneyNav current={props.view} reviewCount={reviewCount} />
        <header className="money-heading">
          <div>
            <h1>{moneyViewTitle(props.view)}</h1>
            <p>{SUBTITLES[props.view]}</p>
          </div>
          {props.view === "review" ? null : (
            <div className="money-heading__actions">
              <Link to="/money" search={{ view: "review", tab: "imports" }} className={buttonVariants({ variant: "default", size: "sm" })}>
                <Upload />
                Import
              </Link>
            </div>
          )}
        </header>
        <Suspense fallback={<MoneyPanel><EmptyState title="Loading view" icon={<LoaderCircle className="animate-spin" />} /></MoneyPanel>}>
          <MoneyView {...props} />
        </Suspense>
      </main>
    </>
  );
}

function MoneyView(props: Parameters<typeof MoneyTrackerPage>[0]) {
  switch (props.view) {
    case "overview":
      return <Overview {...props} />;
    case "spending":
      return <MoneySpendingView spending={props.spending} transferReview={props.transferReview} reviewCounts={props.reviewCounts} initialCategory={props.category} />;
    case "transactions":
      return (
        <MoneyActivityView
          activity={props.activity}
          accounts={props.accounts}
          accountLabels={props.accountLabels}
          transactionCount={props.transactionCount}
          reviewCounts={props.reviewCounts}
          initialCategory={props.category}
          initialReviewOnly={props.review}
          initialFromMonth={props.fromMonth}
          initialToMonth={props.toMonth}
        />
      );
    case "accounts":
      return <Accounts {...props} />;
    case "investments":
      return <MoneyInvestmentsView investments={props.investments} marketData={props.marketData} checkIn={props.checkIn} />;
    case "plan":
      return <Plan {...props} />;
    case "review":
      return <MoneyReviewView {...props} tab={props.tab ?? "queue"} />;
  }
}

/* ---------- Shared history ---------- */

/** Monthly cash plus the portfolio value on each month end, as one series. */
function useFinancialHistory(props: MoneyTrackerPageData) {
  const cashAccounts = useMemo(() => props.accounts.filter((account) => props.accountRoles[account] !== "investment"), [props.accountRoles, props.accounts]);
  const cashMonths = useMemo(() => props.months.map((month) => cashMonth(month, cashAccounts)), [cashAccounts, props.months]);
  const months = useMemo(() => {
    const financial = moneyFinancialHistory(
      cashMonths.map((month) => ({ date: month.date, cashValue: month.money, ...cashCoverage(month, cashAccounts) })),
      props.marketData.history,
    );
    return financial.map((point, index) => ({ ...cashMonths[index]!, ...point, trend: point.total }));
  }, [cashAccounts, cashMonths, props.marketData.history]);
  const latestCash = cashMonths.at(-1);
  const position = useMemo(
    () =>
      moneyFinancialPosition({
        asOf: props.marketData.asOf,
        cashValueMinor: Math.round((latestCash?.money ?? 0) * 100),
        cashObservationDate: latestCash?.date,
        ...cashCoverage(latestCash, cashAccounts),
        marketData: props.marketData,
      }),
    [cashAccounts, latestCash, props.marketData],
  );
  return { cashAccounts, months, position };
}

/* ---------- Overview ---------- */

function Overview(props: MoneyTrackerPageData) {
  const [period, setPeriod] = useState<Period>("1y");
  const { cashAccounts, months: allMonths, position } = useFinancialHistory(props);
  const months = period === "all" ? allMonths : allMonths.slice(period === "6m" ? -6 : period === "1y" ? -12 : -60);
  const trends = useMemo(() => moneyTrackerTrendStats(months, allMonths), [allMonths, months]);
  const flow = props.spending.months.filter((month) => month.observed);
  const lastMonth = flow.at(-1);
  const missingPrices = props.marketData.positions.filter((item) => item.state === "unpriced").length;
  const stale = props.marketData.positions.filter((item) => item.state === "stale");
  const stalePrices = stale.filter((item) => item.staleReason !== "fx").length;
  const staleRates = stale.filter((item) => item.staleReason === "fx" || item.staleReason === "both").length;
  const latestMonth = props.months.at(-1);
  const activeCashAccounts = cashAccounts.filter((account) => !props.deprecatedAccountIds.includes(account));
  const coverage = cashCoverage(latestMonth, activeCashAccounts);
  const carriedCount = coverage.cashAccountCount - coverage.observedCashAccountCount;
  const oldBalances = staleMoneyCashAccounts(props).length;
  const review = [
    [props.reviewCounts.uncategorized, "uncategorized row", "uncategorized rows"],
    [props.reviewCounts.transfers, "transfer to classify", "transfers to classify"],
    [props.reviewCounts.duplicates ?? 0, "possible duplicate", "possible duplicates"],
    [missingPrices, "position without a price", "positions without a price"],
    [stalePrices, "old price", "old prices"],
    [staleRates, "old exchange rate", "old exchange rates"],
    [oldBalances, "old balance", "old balances"],
  ] as const;
  const open = review.filter(([count]) => count > 0);
  const checkInIndex = props.checkIn ? months.findIndex((month) => month.date.slice(0, 7) === props.checkIn!.baseline.slice(0, 7)) : -1;
  const up = trends.positiveMonths;
  const netWorth = position.knownNetWorthMinor / 100;
  // The last plotted month is the current, incomplete one, so the month before it is the last month end.
  const previousMonthEnd = allMonths.at(-1)?.date.slice(0, 7) === new Date().toISOString().slice(0, 7) ? allMonths.at(-2) : allMonths.at(-1);
  const monthChange = previousMonthEnd ? netWorth - previousMonthEnd.total : undefined;
  const yearChange = trends.yearOverYear?.total.change;
  const cashValue = position.cash.valueMinor / 100;
  const investedValue = position.portfolio.knownValueMinor / 100;
  const cashShare = netWorth > 0 ? Math.max(0, Math.min(1, cashValue / netWorth)) : 0;
  const monthSpend = lastMonth ? lastMonth.spendMinor + lastMonth.feesMinor + lastMonth.taxesMinor : 0;
  const savingsRate = lastMonth?.incomeMinor ? lastMonth.netCashFlowMinor / lastMonth.incomeMinor : undefined;
  return (
    <div className="money-stack">
      <div className="money-grid money-grid--main items-stretch">
        <Card className="money-hero grid gap-0 py-0 sm:grid-cols-2">
          <div className="money-hero__main">
            <p className="money-eyebrow">Net worth</p>
            <p className="money-hero__value">{formatMinor(position.knownNetWorthMinor)}</p>
            <div className="money-hero__changes">
              {monthChange !== undefined && previousMonthEnd ? <ChangeChip value={monthChange} label={`since end of ${formatMonth(previousMonthEnd.date).split(" ")[0]}`} /> : null}
              {yearChange !== undefined ? <ChangeChip value={yearChange} label="in 12 months" /> : null}
            </div>
          </div>
          <div className="money-hero__split">
            <div className="money-split-bar" role="img" aria-label={`Cash ${formatRatio(cashShare)}, investments ${formatRatio(1 - cashShare)} of net worth`}>
              {/* An empty share draws nothing; a 0 % segment still showed as a sliver at the end of the bar. */}
              {cashShare > 0 ? <span style={{ width: `${cashShare * 100}%`, background: SERIES.tertiary }} /> : null}
              {cashShare < 1 ? <span style={{ width: `${(1 - cashShare) * 100}%`, background: SERIES.secondary }} /> : null}
            </div>
            <dl className="money-split-legend">
              <div>
                <dt><i style={{ background: SERIES.tertiary }} aria-hidden="true" />Cash</dt>
                <dd>{formatEuro(cashValue)}</dd>
                <dd className="money-split-legend__detail">{carriedCount ? `${countLabel(carriedCount, "older balance")} carried` : countLabel(coverage.observedCashAccountCount, "account")}</dd>
              </div>
              <div>
                <dt><i style={{ background: SERIES.secondary }} aria-hidden="true" />Investments</dt>
                <dd>{formatEuro(investedValue)}</dd>
                <dd className={`money-split-legend__detail ${toneClass(props.marketData.totals.knownUnrealizedGainMinor)}`}>{formatMinor(props.marketData.totals.knownUnrealizedGainMinor, { signed: true })} unrealized</dd>
              </div>
            </dl>
            <p className="money-hero__meta">
              Balances through {latestMonth ? formatMonth(latestMonth.date) : "—"} · {position.portfolio.priceDate ? `prices from ${formatDay(position.portfolio.priceDate)}` : "no prices yet"}
              {props.marketData.totals.complete ? null : " · some positions have no price"}
            </p>
          </div>
        </Card>
        <MoneyPanel
          title={lastMonth ? formatMonth(lastMonth.month) : "Last month"}
          description="The last complete month"
          actions={<Link to="/money" search={{ view: "spending" }} className="money-inline-link">Spending<ChevronRight aria-hidden="true" /></Link>}
        >
          {lastMonth ? (
            <dl className="money-month">
              <MonthLine label="Income" value={lastMonth.incomeMinor} average={average(flow.slice(-12).map((month) => month.incomeMinor))} />
              <MonthLine label="Spent" value={monthSpend} average={average(flow.slice(-12).map((month) => month.spendMinor + month.feesMinor + month.taxesMinor))} spending />
              <div className="money-month__total">
                <dt>Saved{savingsRate !== undefined ? <span className="text-muted-foreground"> · {formatRatio(savingsRate)} of income</span> : null}</dt>
                <dd className={toneClass(lastMonth.netCashFlowMinor)}>{formatMinor(lastMonth.netCashFlowMinor, { signed: true })}</dd>
              </div>
            </dl>
          ) : (
            <EmptyState title="No complete month yet" icon={<ArrowLeftRight />}>Import a cash statement to see income and spending.</EmptyState>
          )}
        </MoneyPanel>
      </div>

      {open.length ? (
        <div className="money-callout" role="status">
          <CircleAlert className="money-callout__icon" aria-hidden="true" />
          <span className="min-w-52 flex-1">
            <strong className="font-semibold">{open.map(([count, one, many]) => countLabel(count, one, many)).join(", ")}</strong>
            <span className="text-muted-foreground"> · {missingPrices ? "totals leave unpriced positions out until you review them." : "review to keep totals up to date."}</span>
          </span>
          <Link to="/money" search={{ view: "review" }} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Review
          </Link>
        </div>
      ) : null}

      <div className="money-grid money-grid--main items-stretch">
        <MoneyPanel
          title="Net worth over time"
          description="Cash and investments at the end of each month"
          actions={<Segmented label="Net worth range" value={period} onValue={setPeriod} options={[["6m", "6M"], ["1y", "1Y"], ["5y", "5Y"], ["all", "All"]]} />}
        >
          <PanelBody>
            {months.length ? (
              <>
                <Legend>
                  <LegendItem color={SERIES.primary} shape="line">Net worth</LegendItem>
                  <LegendItem color={SERIES.secondary} shape="line">Investments</LegendItem>
                  <LegendItem color={SERIES.tertiary} shape="line">Cash</LegendItem>
                </Legend>
                <LineTrendChart
                  label={`Net worth, investments, and cash from ${formatMonth(months[0]!.date)} to ${formatMonth(months.at(-1)!.date)}. The table view follows.`}
                  points={months.map((month) => ({ label: formatMonth(month.date, true), value: month.total }))}
                  additionalSeries={[
                    { values: months.map((month) => month.stocks), color: SERIES.secondary },
                    { values: months.map((month) => month.money), color: SERIES.tertiary },
                  ]}
                  marker={checkInIndex >= 0 ? { index: checkInIndex, label: "Check-in" } : undefined}
                  tooltip={(index) => {
                    const month = months[index]!;
                    const previous = months[index - 1];
                    return {
                      title: formatMonth(month.date),
                      rows: [
                        ["Net worth", formatEuro(month.total), SERIES.primary],
                        ["Investments", formatEuro(month.stocks), SERIES.secondary],
                        ["Cash", formatEuro(month.money), SERIES.tertiary],
                        ...(previous ? ["divider" as const, ["Change", formatEuro(month.total - previous.total, { signed: true })] as const] : []),
                      ],
                    };
                  }}
                />
              </>
            ) : (
              <EmptyState title="No balance history" icon={<Wallet />}>Import a statement with balances to see net worth over time.</EmptyState>
            )}
          </PanelBody>
          {months.length > 1 ? (
            <PanelFooter>
              <span>
                Change <b className={`font-semibold ${toneClass(trends.periodChange?.change)}`}>{formatEuro(trends.periodChange?.change ?? 0, { signed: true })}</b>
              </span>
              {trends.highWaterMark ? (
                <span>
                  High <b className="font-semibold text-foreground">{formatEuro(trends.highWaterMark.value)}</b> {formatMonth(trends.highWaterMark.date, true)}
                </span>
              ) : null}
              {trends.drawdown && trends.drawdown.change < 0 ? (
                <span>
                  Below high <b className="font-semibold text-negative">{formatRatio((trends.drawdown.percent ?? 0) / 100)}</b>
                </span>
              ) : null}
              <span>
                <b className="font-semibold text-foreground">{up.positive} of {up.total}</b> months up
              </span>
            </PanelFooter>
          ) : null}
          {months.length ? <TableTwin label="View net worth as a table">
            <MoneyTable>
              <MoneyTableHeader>
                <MoneyTableRow><MoneyTableHead>Month</MoneyTableHead><MoneyTableHead className="num">Cash</MoneyTableHead><MoneyTableHead className="num">Investments</MoneyTableHead><MoneyTableHead className="num">Net worth</MoneyTableHead></MoneyTableRow>
              </MoneyTableHeader>
              <MoneyTableBody>
                {[...months].reverse().map((month) => (
                  <MoneyTableRow key={month.date}>
                    <MoneyTableCell>{formatMonth(month.date)}</MoneyTableCell>
                    <MoneyTableCell className="num">{formatEuro(month.money)}</MoneyTableCell>
                    <MoneyTableCell className="num">{formatEuro(month.stocks)}</MoneyTableCell>
                    <MoneyTableCell className="num">{formatEuro(month.total)}</MoneyTableCell>
                  </MoneyTableRow>
                ))}
              </MoneyTableBody>
            </MoneyTable>
          </TableTwin> : null}
        </MoneyPanel>
        {props.checkIn?.overview && props.checkIn.days.length < 2 ? (
          // With a single import day the bridge compares today with today and shows only zeros.
          <MoneyPanel title="Since check-in">
            <EmptyState className="my-auto" title={`First check-in ${formatDay(props.checkIn.baseline)}`} icon={<CalendarCheck />}>
              After your next import this shows what moved your net worth since then: markets, income, and spending.
            </EmptyState>
          </MoneyPanel>
        ) : props.checkIn?.overview ? (
          <MoneyCheckInBridge checkIn={props.checkIn} overview={props.checkIn.overview} accountLabels={props.accountLabels} />
        ) : (
          <MoneyPanel title="Since check-in">
            <EmptyState
              className="my-auto"
              title="No check-in yet"
              icon={<CalendarCheck />}
              action={<Link to="/money" search={{ view: "review", tab: "imports" }} className={buttonVariants({ variant: "default", size: "sm" })}>Import a statement</Link>}
            >
              A check-in is a day with a statement import.
            </EmptyState>
          </MoneyPanel>
        )}
      </div>

      {/* Same columns as the rows above, so the card edges line up down the page. */}
      <div className="money-grid money-grid--main items-stretch">
        <MoneyPanel
          title="Cash flow"
          description="Last 6 complete months"
          actions={<Link to="/money" search={{ view: "spending" }} className="money-inline-link">Spending<ChevronRight aria-hidden="true" /></Link>}
        >
          <PanelBody>
            {flow.length ? (
              <Legend>
                <LegendItem color={SERIES.income}>Income</LegendItem>
                <LegendItem color={SERIES.spending}>Spending</LegendItem>
                <LegendItem color={SERIES.net} shape="dot">Net</LegendItem>
              </Legend>
            ) : null}
            {flow.length ? (
              <FlowChart
                height={180}
                label="Income and spending for the last six complete months, with net flow"
                months={flow.slice(-6).map((month) => ({ label: formatMonth(month.month).slice(0, 3), income: month.incomeMinor / 100, spending: (month.spendMinor + month.feesMinor + month.taxesMinor) / 100, net: month.netCashFlowMinor / 100 }))}
                tooltip={(index) => flowTooltip(flow.slice(-6)[index]!)}
              />
            ) : (
              <EmptyState title="No cash flow yet" icon={<ArrowLeftRight />}>Import a cash statement to see income and spending.</EmptyState>
            )}
          </PanelBody>
        </MoneyPanel>
        <CategoryMonth spending={props.spending} />
      </div>
    </div>
  );
}

/** A signed change with an arrow, so the direction does not rely on colour alone. */
function ChangeChip({ value, label }: { value: number; label: string }) {
  const Icon = value < 0 ? ArrowDownRight : ArrowUpRight;
  return (
    <span className="money-change">
      <span className={`money-change__value ${toneClass(value)}`}>
        {Math.round(value) === 0 ? null : <Icon aria-hidden="true" />}
        {formatEuro(value, { signed: true })}
      </span>
      <span className="text-muted-foreground">{label}</span>
    </span>
  );
}

/** One line of the month summary, with the 12-month average beside it. */
function MonthLine({ label, value, average: usual, spending = false }: { label: string; value: number; average: number; spending?: boolean }) {
  const ratio = usual ? value / usual - 1 : undefined;
  // Spending above its usual level is the warning case; income above it is good news.
  const tone = ratio === undefined || Math.abs(ratio) < 0.05 ? "" : (ratio > 0) === spending ? "text-warning" : "text-positive";
  return (
    <div className="money-month__line">
      <dt>{label}</dt>
      <dd>{formatMinor(value)}</dd>
      <dd className="money-month__compare">
        {ratio === undefined ? "No average yet" : (
          <>
            <span className={tone}>{Math.abs(ratio) < 0.05 ? "Usual" : `${formatRatio(ratio, true)}`}</span> vs {formatMinor(usual)} average
          </>
        )}
      </dd>
    </div>
  );
}

/** The last complete month by category, against each category's 12-month average. */
function CategoryMonth({ spending }: { spending: MoneyTrackerPageData["spending"] }) {
  const months = [...new Set(spending.categoryMonths.map((row) => row.month))].sort();
  const last = months.at(-1);
  const window = new Set(months.slice(-12));
  const rows = [...new Set(spending.categoryMonths.map((row) => row.category))]
    .filter((category) => category !== "uncategorized")
    .map((category) => {
      const amount = spending.categoryMonths.find((row) => row.month === last && row.category === category)?.amountMinor ?? 0;
      const total = spending.categoryMonths.filter((row) => row.category === category && window.has(row.month)).reduce((sum, row) => sum + row.amountMinor, 0);
      return { category, amount, average: total / Math.max(window.size, 1) };
    })
    .sort((left, right) => right.amount - left.amount)
    .slice(0, 6);
  const maximum = Math.max(...rows.flatMap((row) => [row.amount, row.average]), 1);
  const uncategorized = spending.categoryMonths.find((row) => row.month === last && row.category === "uncategorized")?.amountMinor ?? 0;
  return (
    <MoneyPanel
      title={last ? `${formatMonth(last)} by category` : "Spending by category"}
      description="Largest categories of the last complete month"
      actions={rows.length ? (
        <Legend>
          <LegendItem color={SERIES.primary}>{last ? formatMonth(last).split(" ")[0] : "Month"}</LegendItem>
          <LegendItem color={SERIES.net} shape="tick">12-month average</LegendItem>
        </Legend>
      ) : null}
    >
      <PanelBody>
        {rows.length ? (
          <div className="grid gap-2.5">
            {rows.map((row) => (
              <Link key={row.category} to="/money" search={{ view: "spending", category: row.category }} title={`${moneyCategoryLabel(row.category)}: ${formatMinor(row.amount)}, average ${formatMinor(row.average)}`} className="money-category-row">
                <span className="truncate">{moneyCategoryLabel(row.category)}</span>
                <BulletBar value={row.amount} marker={row.average} maximum={maximum} />
                <span className="text-right tabular-nums">{formatMinor(row.amount)}</span>
              </Link>
            ))}
            {uncategorized ? <p className="text-xs text-muted-foreground">{formatMinor(uncategorized)} is uncategorized and not in these bars.</p> : null}
          </div>
        ) : (
          <EmptyState title="No categorized spending yet" icon={<Tags />} />
        )}
      </PanelBody>
    </MoneyPanel>
  );
}

/* ---------- Accounts ---------- */

function Accounts(props: MoneyTrackerPageData) {
  const router = useRouter();
  const { months, position } = useFinancialHistory(props);
  const grouped = useMemo(() => props.months.map((month) => groupMonth(month, props.accountRoles)), [props.accountRoles, props.months]);
  const latest = grouped.at(-1);
  const yearAgo = grouped.at(-13);
  const trends = useMemo(() => moneyTrackerTrendStats(months.slice(-12), months), [months]);
  const [editing, setEditing] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [pendingAccount, setPendingAccount] = useState<string>();
  const [accountError, setAccountError] = useState<string>();
  const currentMonth = `${new Date().toISOString().slice(0, 7)}-01`;
  const allRows = props.accounts.map((account) => {
    const value = latest?.values[account];
    const before = yearAgo?.values[account];
    return {
      account,
      label: props.accountLabels[account] ?? account,
      role: props.accountRoles[account] ?? "cash",
      value,
      change: value !== undefined && before !== undefined ? value - before : undefined,
      history: grouped.slice(-12).flatMap((month) => (month.values[account] === undefined ? [] : [month.values[account]!])),
      lastObserved: props.accountLastObserved[account],
    };
  }).sort((left, right) => (right.value ?? -Infinity) - (left.value ?? -Infinity));
  const rows = allRows.filter((row) => !props.deprecatedAccountIds.includes(row.account));
  const hasYearChange = rows.some((row) => row.change !== undefined);
  const deprecatedRows = allRows.filter((row) => props.deprecatedAccountIds.includes(row.account));
  const current = rows.filter((row) => row.lastObserved === currentMonth).length;
  const withBalance = rows.filter((row) => row.lastObserved).length;
  const setDeprecated = async (accountId: string, deprecated: boolean) => {
    if (pendingAccount) return;
    if (deprecated && (props.accountRoles[accountId] === "investment" || latest?.values[accountId] !== 0)) return;
    setPendingAccount(accountId);
    setAccountError(undefined);
    try {
      await moneyJson("/api/money/accounts", { accountId, deprecated });
      setEditing(undefined);
      await router.invalidate();
    } catch (caught) {
      setAccountError(caught instanceof Error ? caught.message : "The account was not saved.");
    } finally {
      setPendingAccount(undefined);
    }
  };
  const saved = async () => {
    setEditing(undefined);
    await router.invalidate();
  };
  return (
    <div className="money-stack">
      <StatStrip label="Account summary">
        <Stat label="Cash" value={formatMinor(position.cash.valueMinor)} detail={countLabel(rows.filter((row) => row.role === "cash").length, "account")} />
        <Stat label="Investments" value={formatMinor(position.portfolio.knownValueMinor)} detail={position.portfolio.priceDate ? `Prices from ${formatDay(position.portfolio.priceDate)}` : "No prices yet"} />
        {trends.yearOverYear ? <Stat label="1-year change" value={formatEuro(trends.yearOverYear.total.change, { signed: true })} tone={trends.yearOverYear.total.change} detail="All accounts, end of month" /> : null}
        <Stat label={`Updated in ${formatMonth(currentMonth, true)}`} value={`${current} of ${withBalance}`} detail={withBalance - current ? <span className="text-warning">{withBalance - current} balance{withBalance - current === 1 ? " is" : "s are"} older</span> : "All current"} />
      </StatStrip>
      {accountError ? <p role="alert" className="text-sm text-negative">{accountError}</p> : null}
      <MoneyPanel
        title="Balances"
        description="Select an account for its activity and history. A cash account at exactly zero can be deprecated."
        actions={<Button type="button" size="sm" variant="outline" onClick={() => setEditing(editing === "new" ? undefined : "new")}>Add cash account</Button>}
      >
        {editing === "new" ? <BalanceForm accountName onDone={saved} onCancel={() => setEditing(undefined)} /> : null}
        <div className="mt-2 overflow-x-auto">
          <MoneyTable aria-label="Account balances">
            <MoneyTableHeader>
              <MoneyTableRow>
                <MoneyTableHead>Account</MoneyTableHead>
                <MoneyTableHead className="num">Balance</MoneyTableHead>
                {hasYearChange ? <MoneyTableHead className="num hide-sm">1 year</MoneyTableHead> : null}
                <MoneyTableHead className="num hide-sm">12 months</MoneyTableHead>
                <MoneyTableHead className="hide-sm">Updated</MoneyTableHead>
                <MoneyTableHead className="num"><span className="sr-only">Actions</span></MoneyTableHead>
              </MoneyTableRow>
            </MoneyTableHeader>
            <MoneyTableBody>
              {rows.map((row) => {
                const old = row.lastObserved !== undefined && row.lastObserved < currentMonth;
                const reason = row.value === undefined ? "A known zero balance is required." : "The latest balance must be zero.";
                return [
                  <MoneyTableRow key={row.account} data-selectable onClick={() => setSelected(row.account)}>
                    <MoneyTableCell data-label="Account">
                      <button type="button" className="text-left font-medium hover:underline" onClick={(event) => { event.stopPropagation(); setSelected(row.account); }}>{row.label}</button>
                      <span className="sub">{row.role === "investment" ? "Investments" : "Cash"}<span className="md:hidden">{row.lastObserved ? ` · ${formatMonth(row.lastObserved, true)}` : ""}</span></span>
                    </MoneyTableCell>
                    <MoneyTableCell data-label="Balance" className="num font-semibold">{row.value !== undefined ? formatEuro(row.value, { precise: true }) : row.role === "investment" ? <Link to="/money" search={{ view: "investments" }} className="font-normal text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={(event) => event.stopPropagation()}>Market value in Investments</Link> : <span className="text-muted-foreground">No balance</span>}</MoneyTableCell>
                    {hasYearChange ? <MoneyTableCell data-label="1 year" className={`num hide-sm ${toneClass(row.change)}`}>{row.change === undefined ? <span className="text-muted-foreground">—</span> : formatEuro(row.change, { signed: true })}</MoneyTableCell> : null}
                    <MoneyTableCell data-label="12 months" className="num hide-sm"><SparkLine values={row.history} /></MoneyTableCell>
                    <MoneyTableCell data-label="Updated" className="hide-sm">{row.lastObserved ? old ? <Badge variant="outline" className="text-warning">{formatMonth(row.lastObserved, true)}</Badge> : <span className="text-muted-foreground">{formatMonth(row.lastObserved, true)}</span> : <span className="text-muted-foreground">{row.role === "investment" ? "From prices" : "Never"}</span>}</MoneyTableCell>
                    <MoneyTableCell data-label="Actions" className="num" onClick={(event) => event.stopPropagation()}>
                      {row.role === "cash" ? (
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button type="button" size="sm" variant="outline" aria-expanded={editing === row.account} onClick={() => setEditing(editing === row.account ? undefined : row.account)}>
                            Update
                          </Button>
                          <Button type="button" size="sm" variant="ghost" aria-label={`Deprecate ${row.label}`} aria-describedby={row.value !== 0 ? `deprecate-${row.account}` : undefined} title={row.value !== 0 ? reason : undefined} disabled={pendingAccount !== undefined || row.value !== 0} onClick={() => void setDeprecated(row.account, true)}>
                            {pendingAccount === row.account ? "Saving…" : "Deprecate"}
                          </Button>
                          {row.value !== 0 ? <span id={`deprecate-${row.account}`} className="sr-only">{reason}</span> : null}
                        </div>
                      ) : null}
                    </MoneyTableCell>
                  </MoneyTableRow>,
                  editing === row.account ? (
                    <MoneyTableRow key={`${row.account}:edit`}>
                      <MoneyTableCell data-label="Update balance" colSpan={hasYearChange ? 6 : 5} className="p-0">
                        <BalanceForm accountId={row.account} label={row.label} value={row.value} onDone={saved} onCancel={() => setEditing(undefined)} />
                      </MoneyTableCell>
                    </MoneyTableRow>
                  ) : null,
                ];
              })}
            </MoneyTableBody>
          </MoneyTable>
          {rows.length ? null : deprecatedRows.length ? <EmptyState title="No active accounts" icon={<Landmark />}>Restore a deprecated account or add a cash account.</EmptyState> : <EmptyState title="No accounts yet" icon={<Landmark />}>Import a statement to add its accounts.</EmptyState>}
        </div>
        <TableTwin label={`Monthly snapshots (${grouped.length})`}>
          <SnapshotTable months={grouped} accounts={props.accounts} />
        </TableTwin>
      </MoneyPanel>
      {deprecatedRows.length ? (
        <MoneyPanel title="Deprecated accounts" description="Hidden from active balances. Select an account to see its history.">
          <ul className="divide-y px-4">
            {deprecatedRows.map((row) => (
              <li key={row.account} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <button type="button" className="min-w-0 break-words text-left text-sm font-medium hover:underline" onClick={() => setSelected(row.account)}>{row.label}</button>
                <Button type="button" size="sm" variant="outline" aria-label={`Restore ${row.label}`} disabled={pendingAccount !== undefined} onClick={() => void setDeprecated(row.account, false)}>
                  {pendingAccount === row.account ? "Saving…" : "Restore"}
                </Button>
              </li>
            ))}
          </ul>
        </MoneyPanel>
      ) : null}
      <AccountSheet
        account={selected}
        label={selected ? props.accountLabels[selected] ?? selected : ""}
        months={grouped}
        onClose={() => setSelected(undefined)}
      />
    </div>
  );
}

function SnapshotTable({ months, accounts }: { months: GroupedMonth[]; accounts: string[] }) {
  return (
    <MoneyTable>
      <MoneyTableHeader>
        <MoneyTableRow><MoneyTableHead>Month</MoneyTableHead><MoneyTableHead className="num">Cash</MoneyTableHead><MoneyTableHead className="num">Investments</MoneyTableHead><MoneyTableHead className="num">Total</MoneyTableHead><MoneyTableHead className="num">Change</MoneyTableHead><MoneyTableHead className="num">Source</MoneyTableHead></MoneyTableRow>
      </MoneyTableHeader>
      <MoneyTableBody>
        {[...months].reverse().map((month, index, list) => {
          const older = list[index + 1];
          const reused = accounts.filter((account) => month.values[account] !== undefined && !month.observedAccounts.includes(account)).length;
          const change = older && sameCoverage(month, older) ? month.total - older.total : undefined;
          return (
            <MoneyTableRow key={month.date}>
              <MoneyTableCell>{formatMonth(month.date)}</MoneyTableCell>
              <MoneyTableCell className="num">{formatEuro(month.money)}</MoneyTableCell>
              <MoneyTableCell className="num">{formatEuro(month.stocks)}</MoneyTableCell>
              <MoneyTableCell className="num">{formatEuro(month.total)}</MoneyTableCell>
              <MoneyTableCell className={`num ${toneClass(change)}`}>{change === undefined ? "—" : formatEuro(change, { signed: true })}</MoneyTableCell>
              <MoneyTableCell className="num text-muted-foreground">{reused ? `${reused} carried` : "Updated"}</MoneyTableCell>
            </MoneyTableRow>
          );
        })}
      </MoneyTableBody>
    </MoneyTable>
  );
}

function AccountSheet({ account, label, months, onClose }: { account?: string; label: string; months: GroupedMonth[]; onClose: () => void }) {
  const [activity, setActivity] = useState<MoneyActivityPage["items"]>([]);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    setState("loading");
    const parameters = new URLSearchParams({ query: "", accountId: account, sort: "date", direction: "desc", offset: "0", limit: "30" });
    void fetch(`/api/money/activity?${parameters}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        setActivity(((await response.json()) as MoneyActivityPage).items);
        setState("idle");
      })
      .catch(() => {
        if (!controller.signal.aborted) setState("error");
      });
    return () => controller.abort();
  }, [account, retry]);
  const history = account ? months.filter((month) => month.values[account] !== undefined).map((month) => ({ date: month.date, value: month.values[account]!, observed: month.observedAccounts.includes(account) })) : [];
  return (
    <Sheet open={account !== undefined} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader className="border-b pr-12">
          <SheetTitle>{label}</SheetTitle>
          <SheetDescription>{history.length ? `${formatEuro(history.at(-1)!.value, { precise: true })} in ${formatMonth(history.at(-1)!.date)}` : "No balance recorded"}</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-6">
          {history.length > 1 ? (
            <LineTrendChart
              height={200}
              label={`${label} balance by month`}
              points={history.slice(-24).map((point) => ({ label: formatMonth(point.date, true), value: point.value }))}
              tooltip={(index) => {
                const point = history.slice(-24)[index]!;
                return { title: formatMonth(point.date), rows: [["Balance", formatEuro(point.value, { precise: true }), SERIES.primary]], hint: point.observed ? undefined : "Carried from an earlier month" };
              }}
            />
          ) : null}
          <section aria-label="Recent activity">
            <h3 className="mb-2 text-sm font-semibold">Recent activity</h3>
            {state === "loading" ? <p className="py-6 text-center text-sm text-muted-foreground">Loading activity…</p> : state === "error" ? <div className="text-sm text-negative" role="alert">Activity could not be loaded. <Button type="button" size="sm" variant="outline" onClick={() => setRetry((current) => current + 1)}>Retry</Button></div> : activity.length ? (
              <div className="divide-y rounded-lg border">
                {activity.map((item) => (
                  <div key={item.id} className="flex items-start justify-between gap-4 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{item.description}</p>
                      <p className="text-xs text-muted-foreground">{formatDay(item.occurredAt)} · {moneyCategoryLabel(item.category)}</p>
                    </div>
                    <span className={`shrink-0 tabular-nums ${item.amountMinor > 0 ? "text-positive" : ""}`}>{formatMinor(item.amountMinor, { precise: true, signed: true })}</span>
                  </div>
                ))}
              </div>
            ) : <p className="text-sm text-muted-foreground">No transactions imported for this account.</p>}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/* ---------- Plan ---------- */

const HORIZONS = [["12", "1Y"], ["36", "3Y"], ["60", "5Y"], ["120", "10Y"]] as const;

function Plan(props: MoneyTrackerPageData) {
  const { months } = useFinancialHistory(props);
  const [horizon, setHorizon] = useState<(typeof HORIZONS)[number][0]>("60");
  const [contribution, setContribution] = useState<number>();
  const [contributionDraft, setContributionDraft] = useState<string>();
  const horizonMonths = Number(horizon);
  const historical = useMemo(() => projectMoneyTrajectory(months, horizonMonths, props.marketData.history), [horizonMonths, months, props.marketData.history]);
  const prediction = useMemo(
    () => (contribution === undefined ? historical : projectMoneyTrajectory(months, horizonMonths, props.marketData.history, contribution)),
    [contribution, historical, horizonMonths, months, props.marketData.history],
  );
  if (!prediction || !historical) {
    return (
      <MoneyPanel>
        <EmptyState title="Not enough history" icon={<TrendingUp />}>The plan needs at least six months of complete portfolio history. It appears when enough balances and prices are imported.</EmptyState>
      </MoneyPanel>
    );
  }
  const history = historical.monthlyContribution;
  const monthly = prediction.monthlyContribution;
  const final = prediction.forecast.at(-1)!;
  const current = months.at(-1)!.total;
  const added = monthly * horizonMonths;
  const growth = Math.round((final.estimate - current - added) * 100) / 100;
  const years = horizonMonths / 12;
  const observed = prediction.points.filter((point) => point.actual !== undefined).slice(-24);
  const points: FanPoint[] = [
    ...observed.map((point) => ({ label: formatMonth(point.date), observed: point.actual })),
    ...prediction.forecast.map((point) => ({ label: formatMonth(point.date), central: point.estimate, low: point.range[0], high: point.range[1], inflation: point.inflation })),
  ];
  // Start the forecast lines at today's value so they join the observed line.
  const joined = points.map((point, index) => (index === observed.length - 1 ? { ...point, central: current, low: current, high: current, inflation: current } : point));
  const planning = props.planning;
  const contributionMax = Math.max(5_000, Math.ceil(history / 500) * 1_000, Math.ceil(monthly / 500) * 500);
  return (
    <div className="money-stack">
      <Card className="gap-0 py-0">
        <div className="flex flex-wrap items-end gap-x-7 gap-y-3 px-4 py-3.5">
          <label className="grid min-w-64 flex-[1_1_18rem] gap-1.5 text-xs text-muted-foreground">
            Monthly contribution
            <span>{formatEuro(history, { precise: !Number.isInteger(history) })} is your average monthly contribution to the portfolio.</span>
            <span className="flex items-center gap-3">
              <span className="grid flex-1 gap-1">
                <Slider
                  className="w-full"
                  min={0}
                  max={contributionMax}
                  step={50}
                  value={[monthly]}
                  aria-label="Monthly contribution slider"
                  onValueChange={(value) => { setContributionDraft(undefined); setContribution(Array.isArray(value) ? value[0]! : value); }}
                />
                <span className="flex justify-between"><span>{formatEuro(0)}</span><span>{formatEuro(contributionMax)}</span></span>
              </span>
              <span className="flex h-8 items-center gap-1 rounded-md border border-input bg-control px-2 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
                <input
                  className="w-16 bg-transparent text-right text-sm text-foreground tabular-nums outline-none"
                  inputMode="decimal"
                  aria-label="Monthly contribution in euro"
                  value={contributionDraft ?? Number(monthly.toFixed(2))}
                  onChange={(event) => {
                    // Keep what was typed; "250,00" means 250 €, not 25.000 €. Contributions are whole, non-negative euros.
                    const draft = event.currentTarget.value;
                    setContributionDraft(draft);
                    const amount = parseEuroAmount(draft);
                    if (amount !== undefined) setContribution(Math.max(0, Math.round(Number(amount))));
                  }}
                  onBlur={() => {
                    if (contributionDraft?.trim() === "") setContribution(0);
                    setContributionDraft(undefined);
                  }}
                />
                <span className="text-sm">€</span>
              </span>
            </span>
          </label>
          <div className="grid gap-1.5 text-xs text-muted-foreground">
            Horizon
            <Segmented label="Horizon" value={horizon} onValue={setHorizon} options={HORIZONS} />
          </div>
          {contribution !== undefined && contribution !== history ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => { setContributionDraft(undefined); setContribution(undefined); }}>Use history: {formatEuro(history, { precise: !Number.isInteger(history) })}</Button>
          ) : null}
        </div>
        <StatStrip label="Projection summary" className="rounded-none border-t shadow-none">
          <Stat label={`In ${countLabel(years, "year")}`} value={formatEuro(final.estimate)} detail={`80% range ${formatCompact(final.range[0])} – ${formatCompact(final.range[1])} €`} />
          <Stat label="You add" value={formatEuro(added)} detail={`${horizonMonths} × ${formatEuro(monthly, { precise: !Number.isInteger(monthly) })}`} />
          <Stat label="Growth, central" value={formatEuro(growth, { signed: true })} tone={growth} detail={`${formatRatio(prediction.annualGrowthRate)} per year`} />
          <Stat label="Inflation only" value={formatEuro(final.inflation)} detail={`${formatRatio(prediction.annualInflationRate)} per year, same contributions`} />
          {planning.ready ? <Stat label="Median net flow" value={formatMinor(planning.medianMonthlyNetMinor, { signed: true })} tone={planning.medianMonthlyNetMinor} detail={`Per month, last ${countLabel(planning.observedMonthCount, "month")}`} /> : null}
        </StatStrip>
      </Card>
      <MoneyPanel
        title="Net worth, observed and projected"
        description="The shaded band holds 8 in 10 outcomes of the model"
        actions={
          <Legend>
            <LegendItem color={SERIES.primary} shape="line">Observed</LegendItem>
            <LegendItem color={SERIES.primary} shape="dash">Central estimate</LegendItem>
            <LegendItem color="color-mix(in oklab, var(--money-series-1) 30%, transparent)">80% range</LegendItem>
            <LegendItem color={SERIES.secondary} shape="dash">Inflation only</LegendItem>
          </Legend>
        }
      >
        <PanelBody>
          <FanChart
            label="Observed net worth, then the projected central estimate with its 80% range and an inflation-only line. The table view follows."
            points={joined}
            tooltip={(index) => {
              const point = joined[index]!;
              return point.central === undefined || index === observed.length - 1
                ? { title: point.label, rows: [["Observed", formatEuro(point.observed ?? current), SERIES.primary]] }
                : {
                    title: point.label,
                    rows: [
                      ["High (90%)", formatEuro(point.high!)],
                      ["Central", formatEuro(point.central), SERIES.primary],
                      ["Low (10%)", formatEuro(point.low!)],
                      "divider",
                      ["Inflation only", formatEuro(point.inflation!), SERIES.secondary],
                    ],
                  };
            }}
          />
        </PanelBody>
        <TableTwin label="View the projection as a table">
          <MoneyTable>
            <MoneyTableHeader>
              <MoneyTableRow><MoneyTableHead>Month</MoneyTableHead><MoneyTableHead className="num">Low (10%)</MoneyTableHead><MoneyTableHead className="num">Central</MoneyTableHead><MoneyTableHead className="num">High (90%)</MoneyTableHead><MoneyTableHead className="num">Inflation only</MoneyTableHead></MoneyTableRow>
            </MoneyTableHeader>
            <MoneyTableBody>
              {prediction.forecast.filter((_, index) => (index + 1) % 12 === 0 || index === prediction.forecast.length - 1).map((point) => (
                <MoneyTableRow key={point.date}>
                  <MoneyTableCell>{formatMonth(point.date)}</MoneyTableCell>
                  <MoneyTableCell className="num">{formatEuro(point.range[0])}</MoneyTableCell>
                  <MoneyTableCell className="num">{formatEuro(point.estimate)}</MoneyTableCell>
                  <MoneyTableCell className="num">{formatEuro(point.range[1])}</MoneyTableCell>
                  <MoneyTableCell className="num">{formatEuro(point.inflation)}</MoneyTableCell>
                </MoneyTableRow>
              ))}
            </MoneyTableBody>
          </MoneyTable>
          <p className="px-4 py-2.5 text-xs text-muted-foreground">
            The model compounds the portfolio&apos;s return after contributions, from {countLabel(prediction.historyMonths, "month")} of history, and keeps cash flat.
            The range uses the spread of monthly returns. Deposits, withdrawals, and new market conditions can move the result outside it.
          </p>
        </TableTwin>
      </MoneyPanel>
    </div>
  );
}

/* ---------- Helpers ---------- */

function average(values: readonly number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function sameCoverage(left: Month, right: Month) {
  const leftKeys = Object.keys(left.values).sort();
  const rightKeys = Object.keys(right.values).sort();
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index]);
}

function cashMonth(month: Month, cashAccounts: readonly string[]): GroupedMonth {
  const values = Object.fromEntries(cashAccounts.flatMap((account) => (month.values[account] === undefined ? [] : [[account, month.values[account]]]))) as Record<string, number>;
  const money = Object.values(values).reduce((sum, value) => sum + value, 0);
  return { ...month, values, observedAccounts: month.observedAccounts.filter((account) => cashAccounts.includes(account)), total: money, money, stocks: 0, trend: money };
}

function cashCoverage(month: Month | undefined, cashAccounts: readonly string[]) {
  const tracked = cashAccounts.filter((account) => month?.observedAccounts.includes(account) || (month?.values[account] ?? 0) !== 0);
  return {
    observedCashAccountCount: tracked.filter((account) => month?.observedAccounts.includes(account)).length,
    cashAccountCount: tracked.length,
  };
}
