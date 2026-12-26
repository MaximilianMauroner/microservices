import { REVOLUT_SAVINGS_FORMAT, SPARKASSE_CASH_FORMAT, type MoneyImportFormat } from "./money-import-domain.js";

/** A completed transaction with a known balance, as one remaining statement contains it. */
export type SurvivingBalanceRow = Readonly<{
  importId: string;
  format: MoneyImportFormat;
  /** Whether every row still has its number from this statement. A row that an older statement brought in keeps that statement's number. */
  ownRowNumbers: boolean;
  accountId: string;
  date: string;
  observedAt: Date;
  sourceRow: number;
  openingMinor: number;
  balanceMinor: number;
  currency: string;
}>;

export type SurvivingBalance = Readonly<{
  accountId: string;
  date: string;
  /** Undefined when the statement that wins the day does not prove its closing balance. */
  balance?: Readonly<{ importId: string; observedAt: Date; valueMinor: number; currency: string }>;
}>;

type Closing = Readonly<{ valueMinor: number; observedAt: Date }>;

/**
 * The day balances that the remaining statements would have stored without the deleted one. Pass the rows in the order
 * in which the statements were imported. Rows of earlier days only help to decide a day, and also get an answer.
 */
export function survivingBalances(rows: readonly SurvivingBalanceRow[]): SurvivingBalance[] {
  const days = new Map<string, { accountId: string; date: string; importId: string; currency: string; latest: Date; closing?: Closing }>();
  for (const statement of grouped(rows, (row) => `${row.importId}:${row.accountId}`)) {
    // Sparkasse and savings files have no times. Their order in the file is the order of the movements in a day.
    const byDay = statement[0]!.format === SPARKASSE_CASH_FORMAT || statement[0]!.format === REVOLUT_SAVINGS_FORMAT;
    const moment = (row: SurvivingBalanceRow) => byDay ? Date.parse(row.date) : row.observedAt.getTime();
    const steps = grouped(statement, (row) => `${row.date}:${moment(row)}`)
      .sort((a, b) => a[0]!.date.localeCompare(b[0]!.date) || moment(a[0]!) - moment(b[0]!));
    let previous: Closing | undefined;
    for (const [index, step] of steps.entries()) {
      previous = closingBalance(step, previous?.valueMinor);
      const { accountId, date, importId, currency } = step[0]!;
      if (steps[index + 1]?.[0]!.date === date) continue;
      const latest = previous?.observedAt ?? new Date(Math.max(...step.map((row) => row.observedAt.getTime())));
      const key = `${accountId}:${date}`;
      const current = days.get(key);
      // The same rule as an import: a later balance wins, and the newer import wins between two different balances of one moment.
      if (!current || latest > current.latest || (latest.getTime() === current.latest.getTime() && previous?.valueMinor !== current.closing?.valueMinor)) {
        days.set(key, { accountId, date, importId, currency, latest, closing: previous });
      }
    }
  }
  return [...days.values()].map(({ accountId, date, importId, currency, closing }) => ({ accountId, date,
    ...(closing && { balance: { importId, currency, ...closing } }) }));
}

/** The balance after the last of several movements that the statement does not separate by time. */
function closingBalance(rows: readonly SurvivingBalanceRow[], openingMinor: number | undefined): Closing | undefined {
  const { format, ownRowNumbers } = rows[0]!;
  if (ownRowNumbers) {
    // Sparkasse files list the newest movement first.
    const direction = format === SPARKASSE_CASH_FORMAT ? -1 : 1;
    const last = rows.reduce((a, b) => (b.sourceRow - a.sourceRow) * direction > 0 ? b : a);
    return { valueMinor: last.balanceMinor, observedAt: last.observedAt };
  }
  const valueMinor = new Set(rows.map((row) => row.balanceMinor)).size === 1 ? rows[0]!.balanceMinor : endOfChain(rows, openingMinor);
  if (valueMinor === undefined) return undefined;
  const latest = Math.max(...rows.filter((row) => row.balanceMinor === valueMinor).map((row) => row.observedAt.getTime()));
  return { valueMinor, observedAt: new Date(latest) };
}

/** Follows the movements from balance to balance. Each one starts where another ended, so only one balance can be the last. */
function endOfChain(rows: readonly SurvivingBalanceRow[], openingMinor: number | undefined): number | undefined {
  const surplus = new Map<number, number>();
  for (const { openingMinor: from, balanceMinor: to } of rows) {
    surplus.set(from, (surplus.get(from) ?? 0) - 1);
    surplus.set(to, (surplus.get(to) ?? 0) + 1);
  }
  const reached = new Set([rows[0]!.openingMinor]);
  for (let size = 0; size !== reached.size;) {
    size = reached.size;
    for (const row of rows) if (reached.has(row.openingMinor) || reached.has(row.balanceMinor)) reached.add(row.openingMinor).add(row.balanceMinor);
  }
  if (reached.size !== surplus.size) return undefined;
  const open = [...surplus].filter(([, count]) => count !== 0);
  // The movements cancel out, so the day ends where it began.
  if (!open.length) return openingMinor !== undefined && surplus.has(openingMinor) ? openingMinor : undefined;
  return open.length === 2 && open.every(([, count]) => Math.abs(count) === 1) ? open.find(([, count]) => count === 1)![0] : undefined;
}

function grouped<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups.values()];
}
