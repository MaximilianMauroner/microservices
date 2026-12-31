/**
 * Revolut can export a movement again with its times moved by up to two hours, or under a new merchant name. Nothing in
 * the file says so. These functions decide what is certain. Everything else is stored and left for the person to decide.
 */
const HOUR_MILLIS = 3_600_000;
export const MAX_CLOCK_SHIFT = 2 * HOUR_MILLIS;
const OFFSETS = [-2, -1, 0, 1, 2].map((hours) => hours * HOUR_MILLIS);
/** The time between two clocks, at the start and at the completion of a movement. */
type Shift = Readonly<{ start: number; completion: number }>;
const SHIFTS: readonly Shift[] = OFFSETS.flatMap((start) => OFFSETS.map((completion) => ({ start, completion }))).filter(({ start, completion }) => start || completion);
/**
 * The times between two clocks at two movements that can print the same line. Nothing says which clocks these are, so they
 * can change on any day. Two movements that print the same time are some hours apart, and only one clock changes in
 * between. One clock stays ahead of the other. The lookup by completion alone covers most clocks that swap places.
 */
const SLOW_SHIFTS = SHIFTS.flatMap((one) => SHIFTS.map((other) => [one, other] as const)).filter(([one, other]) => {
  const times = [one.start, one.completion, other.start, other.completion];
  return Math.abs(one.start - other.start) <= HOUR_MILLIS && Math.abs(one.completion - other.completion) <= HOUR_MILLIS
    && (times.every((time) => time >= 0) || times.every((time) => time <= 0));
});
const INSTANT_SHIFTS = SLOW_SHIFTS.filter((pair) => pair.every(({ start, completion }) => start === completion));

/**
 * `line` is everything the statement prints. `identity` leaves out the times and the merchant name. `at` is the completion
 * time, or the start if there is none. All times are printed clock times, because two hours between two clocks are three
 * hours of real time in the night when summer time ends. In that night a statement prints one hour twice, so the times of
 * an `unclear` row do not show which of two rows came first.
 */
type Movement = Readonly<{ line: string; identity: string; startedAt: number; at: number }>;
export type StatementRow = Movement & Readonly<{ key: string; completed: boolean; unclear: boolean }>;
/** `movement` is equal for rows that the person confirmed as the same. */
export type StoredRow = Movement & Readonly<{ id: string; movement: string; key: string; statements: readonly string[] }>;
/** A question for the person: is the copy the same movement as the original? */
export type DuplicatePair = Readonly<{ copyKey: string; originalKey: string }>;
/** The first and last start and completion of the rows that a statement lists. Older imports did not record the rows that they skipped, so their list is not `complete`. */
export type Period = Readonly<{ complete: boolean; startFrom: number; startTo: number; from: number; to: number }>;

/**
 * Compares the rows of one account in a new statement with the stored rows. `known` gives the stored row of each row that
 * is certainly the same. `pairs` links the others to every stored row that they resemble, the most likely first.
 */
export function compareStatement(rows: readonly StatementRow[], period: Period, stored: readonly StoredRow[], periods: ReadonlyMap<string, Period>) {
  /** The printed times of a movement in another clock. With another completion, the start does not count: it can differ by any time when a clock changes in between. */
  const timesOf = (row: Movement, sign: 1 | -1, { start, completion }: Shift) => completion
    ? `${row.identity}:${row.at + sign * completion}` : `${row.identity}:${row.startedAt + sign * start}:${row.at}`;
  const momentOf = (row: Movement) => `${row.identity}:${row.startedAt}:${row.at}`;
  const listOf = (items: readonly Movement[]) => ({ moments: groupBy(items, momentOf), times: new Set(items.flatMap((row) => [momentOf(row), `${row.identity}:${row.at}`])) });
  const listed = listOf(rows);
  const storedLists = new Map([...groupBy(stored.flatMap((row) => row.statements.map((statement) => ({ statement, row }))), (item) => item.statement)]
    .map(([statement, items]) => [statement, listOf(items.map((item) => item.row))] as const));
  // Revolut selects the rows by their start, and a slow payment can complete after the end of the statement. So a period only covers a movement with both times inside.
  // At the edge of a period, another movement can be cut off. One that has the same time as the listed row there is not.
  const within = (from: number, time: number, to: number, shift: number) => shift ? from < time + shift && time + shift < to : from <= time && time <= to;
  const inside = (covered: Period, { startedAt, at }: Movement, sign: 1 | -1, { start, completion }: Shift) =>
    within(covered.startFrom, startedAt, covered.startTo, sign * start) && within(covered.from, at, covered.to, sign * completion);
  const linesOf = (group: readonly Movement[] = []) => group.map((row) => row.line).sort().join();
  /**
   * Two movements can print the same line when the clocks of their statements differ. A statement lists every movement of
   * its period. So for each possible difference, the stored statement would have to list the new movement at another time,
   * and the new statement the stored one.
   */
  const isCertain = (row: StatementRow, candidate: StoredRow) => candidate.statements.some((statement) => {
    const [other, list] = [periods.get(statement), storedLists.get(statement)!];
    // When the rows of one moment have another number or other names, nothing shows which of them this one is.
    if (linesOf(list.moments.get(momentOf(row))) !== linesOf(listed.moments.get(momentOf(row)))) return false;
    return !row.completed || !row.unclear && other?.complete && (row.startedAt === row.at ? INSTANT_SHIFTS : SLOW_SHIFTS).every(([ofNew, ofStored]) =>
      (inside(other, row, 1, ofNew) && !list.times.has(timesOf(row, 1, ofNew)))
      || (inside(period, row, -1, ofStored) && !listed.times.has(timesOf(row, -1, ofStored))));
  });

  const byLine = groupBy(stored, (row) => row.line);
  const known = new Map<string, StoredRow>();
  const taken = new Set<string>();
  for (const row of rows) {
    const equal = byLine.get(row.line) ?? [];
    const same = equal.find((candidate) => !taken.has(candidate.movement) && isCertain(row, candidate));
    if (same) { known.set(row.key, same); taken.add(same.movement); }
  }

  const byIdentity = groupBy(stored.filter((row) => !taken.has(row.movement)), (row) => row.identity);
  const candidates = rows.flatMap((row) => row.completed && !known.has(row.key) ? (byIdentity.get(row.identity) ?? []).flatMap((other) => {
    const shift = row.at - other.at;
    return isClockShift(shift) && isClockShift(row.startedAt - other.startedAt) ? [{ copyKey: row.key, originalKey: other.key, shift }] : [];
  }) : []);
  // Most rows of a statement moved by the same time.
  const common = groupBy(candidates, ({ shift }) => String(shift));
  const pairs: DuplicatePair[] = candidates.toSorted((left, right) => common.get(String(right.shift))!.length - common.get(String(left.shift))!.length || Math.abs(left.shift) - Math.abs(right.shift));
  return { known, pairs };
}

function isClockShift(shift: number) { return Math.abs(shift) <= MAX_CLOCK_SHIFT && shift % HOUR_MILLIS === 0; }

/**
 * Joins the pairs one after another, on top of those that are the same. A statement lists each movement once, so a pair is
 * refused when its two groups share a statement. Returns the pairs that connect something new, and the group of each key.
 */
export function joinPairs<Pair extends DuplicatePair>(same: readonly DuplicatePair[], pairs: readonly Pair[], statementsOf: ReadonlyMap<string, readonly string[]>) {
  const parents = new Map<string, string>();
  const groupOf = (key: string): string => { const parent = parents.get(key); return parent === undefined ? key : groupOf(parent); };
  const statements = new Map(statementsOf);
  const join = ({ copyKey, originalKey }: DuplicatePair) => {
    const [copy, original] = [groupOf(copyKey), groupOf(originalKey)];
    const [one, other] = [statements.get(copy) ?? [], statements.get(original) ?? []];
    if (copy === original || one.some((statement) => other.includes(statement))) return false;
    parents.set(copy, original);
    statements.set(original, [...one, ...other]);
    return true;
  };
  for (const pair of same) join(pair);
  return { joined: pairs.filter(join), groupOf };
}

/**
 * A completed row. Few rows print no balance. A hidden copy still shows the order of its statement. `positions` gives the
 * row number in each statement that lists the row, or null if an older import did not record it.
 */
export type BalanceRow = Readonly<{
  id: string; movement: string; hidden: boolean; date: string; at: number; unclear: boolean; balanceMinor: number | undefined;
  positions: Readonly<Record<string, number | null>>;
}>;
/**
 * The row that closes a day of one account, or undefined when the statements do not show which one it is. Pass every row
 * of the day and of the days next to it. Two statements that agree on one row can
 * still print different clocks on another day, so their times only count when they are further apart than two clocks.
 */
export function closingRow<Row extends BalanceRow>(rows: readonly Row[], date: string): Row | undefined {
  const members = new Map<string, Row[]>();
  for (const row of rows) for (const statement of Object.keys(row.positions)) {
    const list = members.get(statement);
    if (list) list.push(row); else members.set(statement, [row]);
  }
  const lists = new Map([...members].map(([statement, list]) => [statement, rankRows(list, statement)] as const));
  const ofDay = rows.filter((row) => row.date === date && !row.hidden);
  if (!ofDay.length) return undefined;
  const movements = new Set(ofDay.map((row) => row.movement));
  /** Whether a statement lists the first movement before the second. */
  const listedBefore = (first: Row, second: Row) => [...lists.values()].some((list) => {
    const [one, other] = [list.get(first.movement), list.get(second.movement)];
    return one && other && one.rank < other.rank;
  });

  const candidates = [...new Set(ofDay.flatMap((row) => Object.keys(row.positions)))].map((statement) => {
    const own = [...lists.get(statement)!.values()].filter(({ row }) => row.date === date && movements.has(row.movement));
    const last = Math.max(...own.map(({ rank }) => rank));
    const rowsAtEnd = own.filter(({ rank }) => rank === last).map(({ row }) => row);
    return { statement, row: new Set(rowsAtEnd.map((row) => row.balanceMinor)).size === 1 ? rowsAtEnd[0] : undefined };
  });
  const ends = candidates.flatMap(({ row, ...item }) => row ? [{ ...item, row }] : []);
  const isLater = (one: (typeof ends)[number], other: (typeof ends)[number]) => {
    if (listedBefore(one.row, other.row)) return false;
    return listedBefore(other.row, one.row) || one.row.at > other.row.at + MAX_CLOCK_SHIFT;
  };
  const agree = (items: typeof ends) => new Set(items.map((item) => item.row.balanceMinor)).size === 1
    ? items.reduce((left, right) => right.row.at > left.row.at ? right : left) : undefined;
  if (ends.length < candidates.length) return undefined;
  const closing = ends.find((one) => ends.every((other) => one.row.movement === other.row.movement || isLater(one, other))) ?? agree(ends);
  if (!closing || closing.row.unclear) return undefined;
  // In another clock, a later movement can have an earlier date. Then this day has no row for its true end.
  const mayFollow = rows.some((row) => {
    if (row.hidden || row.date >= date || listedBefore(row, closing.row)) return false;
    return listedBefore(closing.row, row) || (row.balanceMinor !== closing.row.balanceMinor && row.at >= closing.row.at - MAX_CLOCK_SHIFT);
  });
  return mayFollow ? undefined : closing.row;
}

/** Ranks the movements of a statement in its order. Rows of one moment get the same rank when their positions are not recorded. */
function rankRows<Row extends BalanceRow>(list: readonly Row[], statement: string) {
  const ranked = new Map<string, Readonly<{ row: Row; rank: number }>>();
  const add = (rows: readonly Row[]) => { const rank = ranked.size; for (const row of rows) ranked.set(row.movement, { row, rank }); };
  for (const [, tied] of [...groupBy(list, (row) => String(row.at))].sort((left, right) => Number(left[0]) - Number(right[0]))) {
    if (tied.some((row) => row.positions[statement] === null)) add(tied);
    else for (const row of tied.toSorted((left, right) => left.positions[statement]! - right.positions[statement]!)) add([row]);
  }
  return ranked;
}

export function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item); else groups.set(key, [item]);
  }
  return groups;
}
