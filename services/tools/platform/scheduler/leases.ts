import type { Sql, TransactionSql } from "postgres";
import { connectPostgres } from "../database/runtime-postgres.js";

type Claim = Readonly<{ taskId: string; slot: Date; ownerId: string }>;
export type ScheduledTaskResult =
  | { outcome: "complete"; oldestBacklog?: Date }
  | { outcome: "failed"; errorType: string; retryable?: boolean };

export interface ScheduledTaskLeaseRepository {
  acquire(input: Claim & { leaseDurationMs: number }): Promise<boolean>;
  complete(input: Claim & { result: ScheduledTaskResult }): Promise<Date | undefined | void>;
  close(): Promise<void>;
}

export type CommitFence = (tx: TransactionSql) => Promise<void>;

async function lock(tx: TransactionSql, taskId: string) {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`scheduled-task:${taskId}`}, 0))`;
}

/** Check immediately before commit. The claim lock also serializes takeover in a newer slot. */
export function commitFence(claim: Claim): CommitFence {
  return async (tx) => {
    await lock(tx, claim.taskId);
    const rows = await tx`select 1 from tools.scheduled_task_runs
      where task_id = ${claim.taskId} and slot = ${claim.slot} and owner_id = ${claim.ownerId}
      and completed_at is null and lease_until > clock_timestamp() for update`;
    if (!rows.length) throw new Error("Scheduled task lease lost");
  };
}

export function createPostgresScheduledTaskLeaseRepository(databaseUrl: string) {
  return postgresScheduledTaskLeaseRepository(connectPostgres(databaseUrl, { max: 2, idle_timeout: 120 }));
}

export function postgresScheduledTaskLeaseRepository(sql: Sql): ScheduledTaskLeaseRepository {
  return {
    acquire: (input) => sql.begin(async (tx) => {
      await lock(tx, input.taskId);
      const claimed = await tx`
        insert into tools.scheduled_task_runs as run (task_id, slot, owner_id, lease_until, oldest_backlog)
        select ${input.taskId}, ${input.slot}::timestamptz, ${input.ownerId},
          clock_timestamp() + ${input.leaseDurationMs} * interval '1 millisecond',
          coalesce((select oldest_backlog from tools.scheduled_task_runs where task_id = ${input.taskId}
            order by slot desc limit 1), ${input.slot}::timestamptz)
        where not exists (select 1 from tools.scheduled_task_runs where task_id = ${input.taskId}
          and (slot > ${input.slot} or (completed_at is null and lease_until > clock_timestamp())))
        on conflict (task_id, slot) do update set
          owner_id = excluded.owner_id, lease_until = excluded.lease_until, attempts = run.attempts + 1,
          completed_at = null, result = null, retry_at = null
        where (run.completed_at is null and run.lease_until <= clock_timestamp())
          or run.retry_at <= clock_timestamp()
        returning task_id`;
      return claimed.length === 1;
    }),
    async complete(input) {
      const { result } = input;
      const retry = result.outcome === "failed" && !!result.retryable;
      const rows = await sql<{ retry_at: Date | null }[]>`
        update tools.scheduled_task_runs set completed_at = clock_timestamp(), result = ${sql.json(result.outcome === "complete" ? { outcome: result.outcome } : result)},
          retry_at = case when ${retry} and attempts < 4 then clock_timestamp() +
            (array[1, 5, 15])[attempts] * interval '1 minute' end,
          oldest_backlog = case when ${result.outcome === "complete"} then
            ${result.outcome === "complete" ? result.oldestBacklog ?? null : null}::timestamptz else oldest_backlog end
        where task_id = ${input.taskId} and slot = ${input.slot} and owner_id = ${input.ownerId}
          and completed_at is null and lease_until > clock_timestamp() returning retry_at`;
      if (!rows.length) throw new Error("Scheduled task lease lost");
      return rows[0]?.retry_at ?? undefined;
    },
    close: () => sql.end()
  };
}

export function commitTask<T>(sql: Sql, fence: CommitFence | undefined, write: (tx: TransactionSql) => Promise<T>) {
  return sql.begin(async (tx) => {
    const result = await write(tx);
    await fence?.(tx);
    return result;
  });
}
