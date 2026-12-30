import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, verifyDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { parseMoneyImport } from "../../../products/money/money-import-domain.js";
import { postgresMoneyRepository } from "../../../products/money/money-repository.js";

const url = process.env.TEST_DATABASE_URL;
const enabled = url && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test";
if (enabled && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("Expected loopback PostgreSQL");
const sql = enabled ? postgres(url, { max: 1 }) : undefined as never;
/** The first ledger and the number of ledgers, for a longer run. */
const [FIRST, COUNT] = (process.env.MONEY_MODEL_LEDGERS ?? "1,500").split(",").map(Number) as [number, number];
/** Ledgers on which earlier versions of the importer lost a payment or stored a wrong balance. */
const KNOWN = [8, 453, 612, 1106, 1150, 2665, 2867, 2868, 3238, 3814, 14614, 38274];

beforeAll(async () => {
  if (!enabled) return;
  await verifyDisposableDatabase({
    readRelationKind: async () => (await sql`select relkind from pg_class where oid = to_regclass('public.tools_runtime_test_sentinel')`)[0]?.relkind,
    readValue: async () => (await sql`select sentinel_value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.sentinel_value
  });
});
afterAll(async () => { await sql?.end(); });

/** A small repeatable random generator (mulberry32). */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { chance: (share: number) => next() < share, below: (limit: number) => Math.floor(next() * limit) };
}

type Movement = Readonly<{ startedAt: number; at: number; amount: number; balance: number }>;
/** `from` and `to` count the movements by their start, because Revolut selects the rows of a statement by it. */
type Statement = Readonly<{ from: number; to: number; clock: number; renamed: boolean }>;
const HOUR = 3_600_000;
const HEADER = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
const money = (minor: number) => (minor / 100).toFixed(2);
const [OCTOBER, SUMMER_TIME_END] = [Date.UTC(2031, 9, 1), Date.UTC(2031, 9, 26, 1)];
/** In the night when summer time ends, one hour is printed twice. */
const printedAt = (time: number, clock: number) => new Date(time + (clock + (OCTOBER < time && time < SUMMER_TIME_END ? 1 : 0)) * HOUR).toISOString().slice(0, 19).replace("T", " ");

/** True movements over some days. Some are paid, refunded, and paid again exactly one or two hours later. */
function trueLedger({ chance, below }: ReturnType<typeof random>, timing?: ReturnType<typeof random>) {
  const movements: Movement[] = [];
  const time = [18 + below(6), below(60), below(60)] as const;
  // Some ledgers cross the night when summer time ends.
  let at = timing?.chance(0.3) ? Date.UTC(2031, 9, 25, ...time) : Date.UTC(2031, 4, 6, ...time);
  let balance = 100_000;
  const quiet = chance(0.4);
  const add = (time: number, amount: number) => {
    balance += amount;
    // Two movements can complete in one second. A slow one starts up to a day before it completes.
    const sameSecond = timing?.chance(0.1) && movements.length && movements.at(-1)!.at !== movements.at(-2)?.at;
    at = sameSecond ? movements.at(-1)!.at : time;
    movements.push({ startedAt: timing?.chance(0.15) ? at - (1 + timing.below(24 * 60)) * 60_000 : at, at, amount, balance });
  };
  while (movements.length < 14) {
    const start = at + (quiet && chance(0.15) ? 48 * 60 : 1 + below(chance(0.2) ? 600 : 80)) * 60_000 + below(60) * 1_000;
    const amount = -(1 + below(chance(0.3) ? 2 : 40)) * 100;
    add(start, chance(0.15) ? -amount * 5 : amount);
    if (chance(0.35)) {
      const last = movements.at(-1)!;
      const gap = (1 + below(2)) * HOUR;
      add(start + 1_000 + below(gap / 1_000 - 2) * 1_000, -last.amount);
      if (chance(0.7)) add(start + gap, last.amount);
    }
  }
  return movements;
}

/** The movements that a statement lists, in the order of their completion. */
function listedBy(ledger: readonly Movement[], { from, to }: Pick<Statement, "from" | "to">) {
  const chosen = new Set(ledger.map((_, index) => index).sort((left, right) => ledger[left]!.startedAt - ledger[right]!.startedAt || left - right).slice(from, to));
  return ledger.flatMap((_, index) => chosen.has(index) ? [index] : []);
}

function print(ledger: readonly Movement[], statement: Statement) {
  const { clock, renamed } = statement;
  const rows = listedBy(ledger, statement).map((index) => {
    const movement = ledger[index]!;
    return `Card Payment,Current,${printedAt(movement.startedAt, clock)},${printedAt(movement.at, clock)},${renamed ? "New" : "Old"} Shop,${money(movement.amount)},0.00,EUR,COMPLETED,${money(movement.balance)}`;
  });
  const bytes = Buffer.from([HEADER, ...rows].join("\n"));
  return { ...parseMoneyImport(bytes), bytes: bytes.length, filename: "statement.csv", actor: "test" };
}

describe.skipIf(!enabled)("Revolut cash against a true ledger", () => {
  it("keeps every payment until the person joins two rows, and stores only true closing balances", async () => {
    const problems: string[] = [];
    let [certain, asked, days, daysWithBalance] = [0, 0, 0, 0];
    const ledgers = [...KNOWN.map((seed) => ({ seed, timed: false })), ...Array.from({ length: COUNT }, (_, index) => ({ seed: FIRST + index, timed: index % 4 > 0 }))];
    for (const { seed, timed } of ledgers) {
      const pick = random(seed);
      const ledger = trueLedger(pick, timed ? random(~seed) : undefined);
      const statements: Statement[] = [];
      for (let from = 0, to = 0; to < ledger.length;) {
        to = Math.min(ledger.length, Math.max(to + 1, from + 1 + pick.below(8)));
        statements.push({ from, to, clock: pick.below(3), renamed: pick.chance(0.2) });
        // Most statements overlap the one before. Some leave a gap.
        from = Math.min(ledger.length - 1, Math.max(0, to + 1 - pick.below(6)));
      }
      const order = statements.map((statement) => ({ statement, at: pick.below(1_000) })).sort((left, right) => left.at - right.at).map((item) => item.statement)
        // Two equal files are one file. Nothing in them shows that they list different movements.
        .filter((statement, index, all) => all.findIndex((other) => print(ledger, other).digest === print(ledger, statement).digest) === index);
      const subject = crypto.randomUUID();
      const owner = postgresMoneyRepository(sql).owner(subject);
      const present = new Map<Statement, string>();
      const history: string[] = [];
      const report = (problem: string) => problems.push(`ledger ${seed}${timed ? " timed" : ""}: ${problem} after ${history.join(" ")}`);
      const name = (statement: Statement) => `${statement.from}-${statement.to}@${statement.clock}${statement.renamed ? "r" : ""}`;

      /** Finds the true movement of each stored row through the statements that list the row. */
      const readTruth = async () => {
        const rows = await sql<{ id: string; date: string; hidden: boolean; positions: Record<string, number>; line: string }[]>`select t.id, t.local_date::text date, t.duplicate_of is not null hidden,
            (select jsonb_object_agg(m.import_id, m.source_row) from tools.money_import_transactions m where m.transaction_id = t.id) positions,
            concat_ws('|', to_char(t.occurred_at at time zone 'Europe/Berlin', 'YYYY-MM-DD HH24:MI:SS'), to_char(t.completed_at at time zone 'Europe/Berlin', 'YYYY-MM-DD HH24:MI:SS'), t.description, t.amount_minor, t.balance_after_minor) line
          from tools.money_transactions t where t.owner_subject = ${subject}`;
        const truth = new Map<string, number>();
        for (const [statement, id] of present) {
          const listed = rows.filter((row) => id in row.positions);
          if (listed.length !== statement.to - statement.from) report(`${name(statement)} kept ${listed.length} rows`);
          for (const [position, index] of listedBy(ledger, statement).entries()) {
            const movement = ledger[index]!;
            const row = listed.find((item) => item.positions[id] === position + 2 && item.line === [printedAt(movement.startedAt, statement.clock), printedAt(movement.at, statement.clock), `${statement.renamed ? "New" : "Old"} Shop`, movement.amount, movement.balance].join("|"));
            if (!row) { report(`movement ${index} of ${name(statement)} is not stored`); continue; }
            if (truth.has(row.id) && truth.get(row.id) !== index) report(`movements ${truth.get(row.id)} and ${index} share a row`);
            if (truth.has(row.id)) certain += 1;
            truth.set(row.id, index);
          }
        }
        return { rows, truth };
      };
      const check = async (decided: boolean) => {
        const { rows, truth } = await readTruth();
        const covered = [...new Set([...present.keys()].flatMap((statement) => listedBy(ledger, statement)))].sort((left, right) => left - right);
        const visible = rows.filter((row) => !row.hidden).map((row) => truth.get(row.id)!);
        const lost = covered.filter((index) => !visible.includes(index));
        if (lost.length) report(`movements ${lost} count nowhere`);
        if (decided && visible.length !== covered.length) report(`${visible.length} rows count for ${covered.length} movements`);
        const balances = new Map((await sql<{ date: string; value: number }[]>`select snapshot_date::text date, value_minor::int value from tools.money_balance_snapshots where owner_subject = ${subject}`).map((row) => [row.date, row.value]));
        for (const [date, value] of balances) {
          // Each clock has its own midnight.
          const closings = [...new Set([...present.keys()].map((statement) => statement.clock))].map((clock) => covered.filter((index) => printedAt(ledger[index]!.at, clock).slice(0, 10) <= date).at(-1));
          // Rows can keep dates from different clocks. The last of them up to this day closes it too.
          const kept = rows.filter((row) => !row.hidden && row.date <= date).map((row) => truth.get(row.id)!);
          closings.push(kept.length ? Math.max(...kept) : undefined);
          if (!closings.some((index) => index !== undefined && ledger[index]!.balance === value)) report(`${date} closes with ${value}, not ${closings.map((index) => index === undefined ? "nothing" : ledger[index]!.balance)}`);
        }
        if (decided) { days += new Set(rows.filter((row) => !row.hidden).map((row) => row.date)).size; daysWithBalance += balances.size; }
      };
      /** Answers open questions truthfully. */
      const answer = async (share: number) => {
        for (let round = 0; round < 5; round += 1) {
          const open = (await owner.readLedgerSnapshot("review")).duplicatePairs.filter((pair) => !pair.decision && pick.chance(share));
          if (!open.length) return;
          const { truth } = await readTruth();
          asked += open.length;
          for (const decision of ["same", "different"] as const) {
            const pairIds = open.filter((pair) => (truth.get(pair.copy.id) === truth.get(pair.original.id)) === (decision === "same")).map((pair) => pair.id);
            if (pairIds.length && (await owner.decideDuplicates({ pairIds, decision })).skippedCount) report("a true answer was refused");
          }
        }
      };

      for (const statement of order) {
        history.push(`+${name(statement)}`);
        const input = print(ledger, statement);
        present.set(statement, (await owner.commitImport(input)).id);
        await check(false);
        if (pick.chance(0.3)) { history.push("?"); await answer(0.5); await check(false); }
        if (pick.chance(0.1)) {
          const before = await sql`select count(*)::int rows, (select count(*)::int from tools.money_duplicate_pairs where owner_subject = ${subject}) pairs from tools.money_transactions where owner_subject = ${subject}`;
          if (!(await owner.commitImport(input)).replay) report("a stored file was imported again");
          expect(await sql`select count(*)::int rows, (select count(*)::int from tools.money_duplicate_pairs where owner_subject = ${subject}) pairs from tools.money_transactions where owner_subject = ${subject}`).toEqual(before);
        }
      }
      history.push("!");
      await answer(1);
      await check(true);
      for (const statement of order.filter(() => pick.chance(0.4))) {
        history.push(`-${name(statement)}`);
        await owner.deleteImport(present.get(statement)!);
        present.delete(statement);
        await check(false);
        if (pick.chance(0.5)) {
          history.push(`+${name(statement)}`);
          present.set(statement, (await owner.commitImport(print(ledger, statement))).id);
          await check(false);
        }
      }
      history.push("!");
      await answer(1);
      await check(true);
    }
    if (process.env.MONEY_MODEL_LEDGERS) console.log(`${problems.length} problems, ${certain} certain matches, ${asked} questions, ${daysWithBalance} of ${days} days with a balance`);
    expect(problems.slice(0, 12)).toEqual([]);
    expect(certain).toBeGreaterThan(COUNT);
    expect(daysWithBalance / days).toBeGreaterThan(0.7);
  }, 120_000);
});
