import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { commitFence, commitTask, postgresScheduledTaskLeaseRepository } from "../../platform/scheduler/leases.js";
import { requireLoopbackPostgres } from "../harness/postgres.ts";

const url = process.env.TEST_DATABASE_URL && process.env.MONEY_TEST_DATABASE_CONFIRM === "money-repository-test"
  ? requireLoopbackPostgres(process.env.TEST_DATABASE_URL) : undefined;

describe.skipIf(!url)("scheduled task recovery", () => {
  const sql = url ? postgres(url, { max: 2 }) : undefined;
  const repository = sql && postgresScheduledTaskLeaseRepository(sql);
  const prefix = randomUUID();
  const slot = new Date("2026-01-02T03:15:00Z");
  const claim = { taskId: prefix, slot, ownerId: "lost", leaseDurationMs: 60_000 };
  afterAll(async () => {
    if (!sql) return;
    await sql`delete from tools.scheduled_task_runs where task_id in (${prefix}, ${prefix + ":retry"})`;
    await sql.end();
  });

  it("rolls back stale writes, admits one replacement and rejects older slots", async () => {
    expect(await repository!.acquire(claim)).toBe(true);
    const next = { ...claim, slot: new Date(slot.getTime() + 86_400_000) };
    expect(await repository!.acquire(next)).toBe(false);
    await sql!`update tools.scheduled_task_runs set lease_until = now() where task_id = ${prefix}`;
    const runners = ["first", "second"].map(ownerId => ({ ...next, ownerId }));
    const acquired = await Promise.all(runners.map(runner => repository!.acquire(runner)));
    expect(acquired.filter(Boolean)).toHaveLength(1);
    const winner = runners[acquired.indexOf(true)]!;
    const effect = () => sql!.begin(async tx => {
      await tx`update tools.scheduled_task_runs set attempts = attempts + 1 where task_id = ${prefix} and slot = ${next.slot}`;
      await commitFence(claim)(tx);
    });
    await expect(effect()).rejects.toThrow("lease lost");
    await expect(repository!.complete({ ...claim, result: { outcome: "complete" } })).rejects.toThrow("lease lost");
    await commitTask(sql!, commitFence(winner), async tx => tx`select 1`);
    await repository!.complete({ ...winner, result: { outcome: "complete" } });
    expect(await repository!.acquire(claim)).toBe(false);
    expect(await repository!.acquire(winner)).toBe(false);
    const [row] = await sql!`select attempts, oldest_backlog, result from tools.scheduled_task_runs where task_id = ${prefix} and slot = ${next.slot}`;
    expect(row).toMatchObject({ attempts: 1, oldest_backlog: null, result: { outcome: "complete" } });
  });

  it("persists retry deadlines and stops after four attempts", async () => {
    const retry = { ...claim, taskId: prefix + ":retry" };
    for (const delay of [1, 5, 15, null]) {
      expect(await repository!.acquire(retry)).toBe(true);
      await repository!.complete({ ...retry, result: { outcome: "failed", errorType: "TimeoutError", retryable: true } });
      const [row] = await sql!`select oldest_backlog, round(extract(epoch from (retry_at - completed_at))/60)::int delay
        from tools.scheduled_task_runs where task_id = ${retry.taskId}`;
      expect(row).toMatchObject({ oldest_backlog: slot, delay });
      expect(await repository!.acquire(retry)).toBe(false);
      if (delay) await sql!`update tools.scheduled_task_runs set retry_at = now() where task_id = ${retry.taskId}`;
    }
  });
});
