import { createHash, randomUUID } from "node:crypto";
import { type Sql, type TransactionSql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { createSealer, type Sealer } from "../../platform/security/sealed.js";
import { type Allocation, BodyshopError, type CheckIn, type FoodEntry, type SavedFood, type Setting, type TemplateComponent, type WeightReading } from "./domain.js";

import type { Workout } from "./training.js";

/** The record types, by the kind stored in the `kind` column. */
export type BodyshopKinds = {
  food: SavedFood;
  entry: FoodEntry;
  template: TemplateComponent;
  weight: WeightReading;
  workout: Workout;
  checkin: CheckIn;
  allocation: Allocation;
  setting: Setting;
};
export type BodyshopKind = keyof BodyshopKinds;

export type BodyshopChange = { [K in BodyshopKind]: { kind: K; record: BodyshopKinds[K] } | { kind: K; remove: string } }[BodyshopKind];

export type Revision<T> = Readonly<{ revision: number; removed: boolean; createdAt: string; record: T }>;

/** What an import writes. Each record carries its position in the workbook, such as "Food Log!12". */
export type ImportRecords = { [K in BodyshopKind]?: readonly { record: BodyshopKinds[K]; source: string }[] };

export type FoodChange = Readonly<{ cursor: string; id: string; revision: number; record: FoodEntry | null }>;

export type StoredImport<Receipt> = Readonly<{ id: string; digest: string; createdAt: string; receipt: Receipt }>;

/** One person's Bodyshop data. Nothing here can read another owner's rows. */
export interface BodyshopScope {
  readonly owner: string;
  /** The current records of a kind, oldest day first. `from` and `to` limit records that have a day. */
  list<K extends BodyshopKind>(kind: K, range?: { from?: string; to?: string; latestDays?: number }): Promise<BodyshopKinds[K][]>;
  /** The current records of a kind that were made in Bodyshop, not by an import. */
  native<K extends BodyshopKind>(kind: K): Promise<BodyshopKinds[K][]>;
  get<K extends BodyshopKind>(kind: K, id: string): Promise<BodyshopKinds[K] | undefined>;
  /** Writes every change as a new revision, in one transaction. A record with a new id is created. */
  save(changes: readonly BodyshopChange[]): Promise<void>;
  /** Every revision of one record, oldest first. */
  history<K extends BodyshopKind>(kind: K, id: string): Promise<Revision<BodyshopKinds[K]>[]>;
  nutritionBaseline(): Promise<string>;
  nutritionChanges(after: string, baseline: string): Promise<FoodChange[]>;
  imports<Receipt>(): Promise<StoredImport<Receipt>[]>;
  /**
   * Replaces everything that came from earlier imports with `records`, in one transaction. Records you
   * created in Bodyshop stay. The same digest again returns the first receipt and changes nothing.
   */
  commitImport<Receipt>(digest: string, receipt: Receipt, records: ImportRecords): Promise<{ receipt: Receipt; replay: boolean }>;
  /**
   * Imported records that were corrected or removed in Bodyshop, which a new import replaces. `edits` counts
   * their revisions after the first, so it grows with every later change.
   */
  changedImports(): Promise<{ records: number; edits: number }>;
  /**
   * Runs `work` in one transaction that holds this owner's write lock, so a check and the write that
   * depends on it cannot interleave with another request of the same person, on any instance.
   */
  exclusive<T>(work: (scope: BodyshopScope) => Promise<T>): Promise<T>;
}

type CommandResult = { id?: string; repeated?: number };

export interface BodyshopStore {
  applyOnce(subject: string, id: string, action: unknown, work: (scope: BodyshopScope) => Promise<CommandResult>): Promise<CommandResult>;
  owner(subject: string, transaction?: TransactionSql): BodyshopScope;
  readiness(): Promise<void>;
  close(): Promise<void>;
}

type Row = { id: string; record_id: string; revision: number; removed: boolean; payload: string; created_at: Date };
type Db = Sql | TransactionSql;

/**
 * An import sends its rows in batches of at most this many rows and characters of sealed payload; one larger
 * record goes alone. Sealing and encoding a batch blocks the event loop, so larger batches stall other requests.
 */
const IMPORT_BATCH_ROWS = 100;
const IMPORT_BATCH_CHARACTERS = 256 * 1024;

export function createPostgresBodyshopStore(databaseUrl: string, options: { encryptionKey: Buffer; readOnly?: boolean }): BodyshopStore {
  return bodyshopStore(connectPostgres(databaseUrl, { max: 3, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }), createSealer(options.encryptionKey, "bodyshop"));
}

/** A transaction, or a savepoint when `db` is already inside one. */
function transaction<T>(db: Db, work: (inner: TransactionSql) => Promise<T>): Promise<T> {
  return ("savepoint" in db ? db.savepoint(work) : (db as Sql).begin(work)) as Promise<T>;
}

const dayOf = (record: object): string | null => "day" in record && typeof record.day === "string" ? record.day : null;

export function bodyshopStore(sql: Sql, sealer: Sealer): BodyshopStore {
  function scope(owner: string, db: Db = sql): BodyshopScope {
    if (!owner) throw new BodyshopError("A signed-in person is required.");
    // The owner and kind are part of the sealed context, so a payload cannot move to another owner or kind.
    const context = (kind: BodyshopKind, rowId: string) => `${owner}:${kind}:${rowId}`;
    const open = <K extends BodyshopKind>(kind: K, row: Row) => sealer.open<BodyshopKinds[K]>(row.payload, context(kind, row.id));

    async function insert(db: Db, kind: BodyshopKind, record: { id: string }, revision: number, extra: { removed?: boolean; importId?: string | null } = {}) {
      const id = randomUUID();
      await db`insert into tools.bodyshop_records (id, owner_subject, kind, record_id, revision, current, removed, day, payload, import_id, source, created_at)
        values (${id}, ${owner}, ${kind}, ${record.id}, ${revision}, true, ${extra.removed ?? false}, ${dayOf(record)}, ${sealer.seal(record, context(kind, id))}, ${extra.importId ?? null}, null, now())`;
    }

    /** Writes what `insert` would write for each record as revision 1, in the order given, with one statement per batch. */
    async function insertImport(db: Db, importId: string, records: ImportRecords) {
      let batch: { id: string; kind: BodyshopKind; recordId: string; day: string | null; payload: string; source: string }[] = [];
      let characters = 0;
      async function flush() {
        // `order by position` makes change_sequence follow the record order. Days go through the driver's date conversion, as in `insert`.
        await db`insert into tools.bodyshop_records (id, owner_subject, kind, record_id, revision, current, removed, day, payload, import_id, source, created_at)
          select id, ${owner}, kind, record_id, 1, true, false, day, payload, ${importId}, source, now()
          from unnest(${batch.map((row) => row.id)}::uuid[], ${batch.map((row) => row.kind)}::text[], ${batch.map((row) => row.recordId)}::uuid[],
            ${batch.map((row) => row.day)}::date[], ${batch.map((row) => row.payload)}::text[], ${batch.map((row) => row.source)}::text[])
            with ordinality as rows(id, kind, record_id, day, payload, source, position)
          order by position`;
        batch = [];
        characters = 0;
      }
      for (const kind of Object.keys(records) as BodyshopKind[]) {
        for (const { record, source } of records[kind] ?? []) {
          const id = randomUUID();
          const payload = sealer.seal(record, context(kind, id));
          if (batch.length === IMPORT_BATCH_ROWS || (batch.length > 0 && characters + payload.length > IMPORT_BATCH_CHARACTERS)) await flush();
          batch.push({ id, kind, recordId: record.id, day: dayOf(record), payload, source });
          characters += payload.length;
        }
      }
      if (batch.length > 0) await flush();
    }

    return {
      owner,
      async list(kind, range = {}) {
        const rows = await db<Row[]>`select id, record_id, revision, removed, payload, created_at from tools.bodyshop_records
          where owner_subject = ${owner} and kind = ${kind} and current and not removed
            ${range.from ? db`and day >= ${range.from}` : db``} ${range.to ? db`and day <= ${range.to}` : db``}
            ${range.latestDays ? db`and day in (
              select distinct day from tools.bodyshop_records where owner_subject = ${owner} and kind = ${kind}
                and current and not removed and day is not null
                ${range.to ? db`and day <= ${range.to}` : db``}
                ${range.from ? db`and day >= ${range.from}` : db``}
              order by day desc limit ${range.latestDays}
            )` : db``}
          order by day nulls first, created_at, id`;
        return rows.map((row) => open(kind, row));
      },
      async native(kind) {
        const rows = await db<Row[]>`select id, record_id, revision, removed, payload, created_at from tools.bodyshop_records
          where owner_subject = ${owner} and kind = ${kind} and current and not removed and import_id is null order by day nulls first, created_at, id`;
        return rows.map((row) => open(kind, row));
      },
      async get(kind, id) {
        const [row] = await db<Row[]>`select id, record_id, revision, removed, payload, created_at from tools.bodyshop_records
          where owner_subject = ${owner} and kind = ${kind} and record_id = ${id} and current and not removed`;
        return row ? open(kind, row) : undefined;
      },
      async save(changes) {
        await transaction(db, async (db) => {
          await db`select pg_advisory_xact_lock(hashtext(${`bodyshop-write:${owner}`}))`;
          for (const change of changes) {
            const id = "remove" in change ? change.remove : change.record.id;
            const [current] = await db<(Row & { kind: string; import_id: string | null })[]>`select id, record_id, revision, removed, payload, created_at, kind, import_id from tools.bodyshop_records
              where owner_subject = ${owner} and record_id = ${id} and current for update`;
            if (current && current.kind !== change.kind) throw new BodyshopError(`This id belongs to another kind of record.`, "conflict");
            if ("remove" in change) {
              if (!current || current.removed) throw new BodyshopError("This record does not exist.", "not_found");
              await db`update tools.bodyshop_records set current = false where id = ${current.id}`;
              await insert(db, change.kind, open(change.kind, current), current.revision + 1, { removed: true, importId: current.import_id });
              continue;
            }
            if (current) await db`update tools.bodyshop_records set current = false where id = ${current.id}`;
            await insert(db, change.kind, change.record, (current?.revision ?? 0) + 1, { importId: current?.import_id ?? null });
          }
        });
      },
      async history(kind, id) {
        const rows = await db<Row[]>`select id, record_id, revision, removed, payload, created_at from tools.bodyshop_records
          where owner_subject = ${owner} and kind = ${kind} and record_id = ${id} order by revision`;
        return rows.map((row) => ({ revision: row.revision, removed: row.removed, createdAt: row.created_at.toISOString(), record: open(kind, row) }));
      },
      async nutritionBaseline() {
        const [row] = await db<{ cursor: string }[]>`select coalesce(max(change_sequence), 0)::text as cursor
          from tools.bodyshop_records where owner_subject = ${owner} and kind = 'entry' and import_id is null`;
        return row!.cursor;
      },
      async nutritionChanges(after, baseline) {
        const rows = await db<(Row & { cursor: string })[]>`select r.id, r.record_id, r.revision, r.removed, r.payload, r.created_at, r.change_sequence::text as cursor
          from tools.bodyshop_records r
          where r.owner_subject = ${owner} and r.kind = 'entry' and r.import_id is null and r.change_sequence > ${after}::bigint
            and exists (select 1 from tools.bodyshop_records first
              where first.owner_subject = r.owner_subject and first.record_id = r.record_id
                and first.revision = 1 and first.change_sequence > ${baseline}::bigint)
          order by r.change_sequence limit 50`;
        return rows.map((row) => ({
          cursor: row.cursor, id: row.record_id, revision: row.revision,
          record: row.removed ? null : open("entry", row),
        }));
      },
      async imports<Receipt>() {
        const rows = await db<{ id: string; digest: string; payload: string; created_at: Date }[]>`select id, digest, payload, created_at from tools.bodyshop_imports
          where owner_subject = ${owner} order by created_at desc`;
        return rows.map((row) => ({ id: row.id, digest: row.digest, createdAt: row.created_at.toISOString(), receipt: sealer.open<Receipt>(row.payload, `${owner}:import:${row.id}`) }));
      },
      async changedImports() {
        const [row] = await db<{ records: number; edits: number }[]>`select count(*)::int records, coalesce(sum(revision - 1), 0)::int edits
          from tools.bodyshop_records where owner_subject = ${owner} and current and import_id is not null and revision > 1`;
        return row ?? { records: 0, edits: 0 };
      },
      async exclusive(work) {
        return transaction(db, async (inner) => {
          await inner`select pg_advisory_xact_lock(hashtext(${`bodyshop-write:${owner}`}))`;
          return work(scope(owner, inner));
        });
      },
      async commitImport<Receipt>(digest: string, receipt: Receipt, records: ImportRecords) {
        return transaction(db, async (db) => {
          // One import at a time per owner, so two uploads of the same file cannot both write.
          await db`select pg_advisory_xact_lock(hashtext(${`bodyshop-import:${owner}`}))`;
          const [existing] = await db<{ id: string; payload: string }[]>`select id, payload from tools.bodyshop_imports where owner_subject = ${owner} and digest = ${digest}`;
          if (existing) return { receipt: sealer.open<Receipt>(existing.payload, `${owner}:import:${existing.id}`), replay: true };
          const importId = randomUUID();
          await db`update tools.bodyshop_records set current = false where owner_subject = ${owner} and import_id is not null and current`;
          await insertImport(db, importId, records);
          await db`insert into tools.bodyshop_imports (id, owner_subject, digest, payload, created_at)
            values (${importId}, ${owner}, ${digest}, ${sealer.seal(receipt, `${owner}:import:${importId}`)}, now())`;
          return { receipt, replay: false };
        });
      }
    };
  }

  return {
    owner: scope,
    async applyOnce(owner, id, action, work) {
      const context = `${owner}:command:${id}`;
      const hash = createHash("sha256").update(JSON.stringify(action)).digest("hex");
      return sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`bodyshop-write:${owner}`}))`;
        const [row] = await tx<{ payload: string }[]>`select payload from tools.bodyshop_commands where owner_subject = ${owner} and id = ${id}`;
        if (row) {
          const receipt = sealer.open<{ hash: string; result: CommandResult }>(row.payload, context);
          if (receipt.hash !== hash) throw new BodyshopError("This save ID was already used for a different change.", "conflict");
          return receipt.result;
        }
        const result = await work(scope(owner, tx));
        await tx`insert into tools.bodyshop_commands (owner_subject, id, payload, created_at)
          values (${owner}, ${id}, ${sealer.seal({ hash, result }, context)}, now())`;
        return result;
      });
    },
    async readiness() { await sql`select 1 from tools.bodyshop_records limit 1`; },
    async close() { await sql.end({ timeout: 5 }); }
  };
}
