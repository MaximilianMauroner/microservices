import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledTaskLeaseRepository } from "../../platform/scheduler/leases.ts";
import { startAlignedScheduler } from "../../platform/scheduler/scheduler.ts";

describe("aligned scheduler", () => {
  it("starts immediately and does not overlap runs", async () => {
    vi.useFakeTimers();
    let finish: (() => void) | undefined;
    const run = vi.fn(
      () => new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    const scheduler = startAlignedScheduler({
      intervalMs: 300_000,
      run,
      logger: { info: vi.fn(), error: vi.fn() },
      now: () => 0
    });

    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(run).toHaveBeenCalledTimes(1);
    finish?.();
    await scheduler.wait();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(run).toHaveBeenCalledTimes(2);

    scheduler.stop();
    vi.useRealTimers();
  });

  it("runs only after acquiring the interval slot and records completion", async () => {
    const repository = {
      acquire: vi.fn().mockResolvedValue(true),
      complete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined)
    };
    const run = vi.fn().mockResolvedValue(undefined);
    const logger = { info: vi.fn(), error: vi.fn() };
    const scheduler = startAlignedScheduler({
      intervalMs: 300_000,
      lease: {
        repository,
        taskId: "status-checker:production",
        ownerId: "instance-1",
        durationMs: 270_000
      },
      run,
      logger,
      now: () => 425_000
    });

    await scheduler.wait();

    expect(repository.acquire).toHaveBeenCalledWith({
      taskId: "status-checker:production",
      slot: new Date(300_000),
      ownerId: "instance-1",
      leaseDurationMs: 270_000
    });
    expect(run).toHaveBeenCalledOnce();
    expect(repository.complete).toHaveBeenCalledWith({
      taskId: "status-checker:production",
      slot: new Date(300_000),
      ownerId: "instance-1",
      result: { outcome: "complete" }
    });
    await scheduler.close();
    expect(repository.close).toHaveBeenCalledOnce();
  });

  it("aligns daily work to a phase offset", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const day = 86_400_000;
    const phase = 3 * 3_600_000 + 15 * 60_000;
    const run = vi.fn().mockResolvedValue(undefined);
    const scheduler = startAlignedScheduler({
      intervalMs: day,
      phaseOffsetMs: phase,
      run,
      logger: { info: vi.fn(), error: vi.fn() },
      now: () => Date.now()
    });

    await scheduler.wait();
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(phase - 1);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
    vi.useRealTimers();
  });

  it("skips work when another process owns the slot", async () => {
    const repository = {
      acquire: vi.fn().mockResolvedValue(false),
      complete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined)
    };
    const run = vi.fn().mockResolvedValue(undefined);
    const logger = { info: vi.fn(), error: vi.fn() };
    const scheduler = startAlignedScheduler({
      intervalMs: 300_000,
      lease: { repository, taskId: "checker", ownerId: "instance-2", durationMs: 270_000 },
      run,
      logger,
      now: () => 0
    });

    await scheduler.wait();

    expect(run).not.toHaveBeenCalled();
    expect(repository.complete).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("checker.scheduled.skipped", { startedAt: 0 });
    await scheduler.close();
  });

  it.each([false, true])("waits for a waking database before claiming the slot (single run: %s)", async (once) => {
    const repository = {
      acquire: vi.fn()
        .mockRejectedValueOnce(new AggregateError([], "connect ECONNREFUSED"))
        .mockResolvedValueOnce(true),
      complete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined)
    };
    const run = vi.fn().mockResolvedValue(undefined);
    const logger = { info: vi.fn(), error: vi.fn() };
    const scheduler = startAlignedScheduler({
      once,
      intervalMs: 300_000,
      lease: { repository, taskId: "checker", ownerId: "instance-4", durationMs: 270_000 },
      leaseRetryDelaysMs: [0],
      run,
      logger,
      now: () => 0
    });

    // `jobs:run` closes a single run right after its start.
    if (!once) await scheduler.wait();
    await scheduler.close();

    expect(repository.acquire).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledOnce();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("records failed runs before releasing shutdown", async () => {
    const repository = {
      acquire: vi.fn().mockResolvedValue(true),
      complete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined)
    };
    const run = vi.fn().mockRejectedValue(new TypeError("broken"));
    const scheduler = startAlignedScheduler({
      intervalMs: 300_000,
      lease: { repository, taskId: "checker", ownerId: "instance-3", durationMs: 270_000 },
      run,
      logger: { info: vi.fn(), error: vi.fn() },
      now: () => 0
    });

    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    await scheduler.close();

    expect(repository.complete).toHaveBeenCalledWith(expect.objectContaining({
      result: { outcome: "failed", errorType: "TypeError" }
    }));
    expect(repository.close).toHaveBeenCalledOnce();
  });
});

it("uses the persisted retry time and skips missed catalog slots after sleep", async () => {
  vi.useFakeTimers();
  try {
    const hour = 3_600_000;
    vi.setSystemTime(60 * hour + 50 * 60_000);
    const repository = {
      acquire: vi.fn().mockResolvedValue(true),
      complete: vi.fn().mockResolvedValueOnce(new Date(Date.now() + 60_000)),
      close: vi.fn()
    };
    const run = vi.fn().mockRejectedValueOnce(new DOMException("timeout", "TimeoutError")).mockResolvedValue(undefined);
    const scheduler = startAlignedScheduler({ intervalMs: hour, phaseOffsetMs: 40 * 60_000,
      lease: { repository, taskId: "kitchen-catalog:hourly", ownerId: "one", durationMs: 30 * 60_000 },
      run, logger: { info: vi.fn(), error: vi.fn() } });
    await scheduler.wait();
    expect(repository.complete).toHaveBeenCalledWith(expect.objectContaining({ slot: new Date(60 * hour + 40 * 60_000),
      result: { outcome: "failed", errorType: "TimeoutError", retryable: true } }));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2);
    expect(run).toHaveBeenCalledTimes(2);
    await scheduler.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

// postgres.js 4 fails a transaction with the server's own code when PostgreSQL shuts down or crashes.
it.each(["57P01", "57P02"])("marks a run that the database ended with %s for a retry", async (code) => {
  const repository = { acquire: vi.fn().mockResolvedValue(true), complete: vi.fn().mockResolvedValue(undefined), close: vi.fn() };
  const run = vi.fn().mockRejectedValue(Object.assign(new Error("terminating connection"), { code }));
  const scheduler = startAlignedScheduler({ intervalMs: 300_000, lease: { repository, taskId: "checker", ownerId: "one", durationMs: 270_000 },
    run, logger: { info: vi.fn(), error: vi.fn() }, now: () => 0 });
  await scheduler.wait();
  await scheduler.close();
  expect(repository.complete).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ retryable: true }) }));
});

describe("a task that a restart interrupts", () => {
  const day = 86_400_000, minute = 60_000;
  /** Follows the rules of the PostgreSQL leases for one slot. */
  function leases() {
    let row: { ownerId: string; leaseUntil: number; attempts: number; completed: boolean; retryAt?: number } | undefined;
    const repository = (): ScheduledTaskLeaseRepository => ({
      async acquire({ ownerId, leaseDurationMs }) {
        if (row && (row.completed ? row.retryAt === undefined || row.retryAt > Date.now() : row.leaseUntil > Date.now())) return false;
        row = { ownerId, leaseUntil: Date.now() + leaseDurationMs, attempts: (row?.attempts ?? 0) + 1, completed: false };
        return true;
      },
      async complete({ result }) {
        row!.completed = true;
        if (result.outcome === "failed" && result.retryable) row!.retryAt = Date.now() + minute;
        return row!.retryAt === undefined ? undefined : new Date(row!.retryAt);
      },
      close: async () => undefined
    });
    return { repository };
  }
  function start(repository: ScheduledTaskLeaseRepository, ownerId: string, run: () => Promise<void>) {
    return startAlignedScheduler({ intervalMs: day, lease: { repository, taskId: "prices", ownerId, durationMs: 30 * minute }, run, logger: { info: vi.fn(), error: vi.fn() } });
  }
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(10 * day); });
  afterEach(() => { vi.useRealTimers(); });

  it("goes on in the next process on the same day", async () => {
    const { repository } = leases(), stop = new AbortController();
    const first = start(repository(), "old", () => new Promise((_, reject) => { stop.signal.addEventListener("abort", () => reject(stop.signal.reason as Error)); }));
    await vi.advanceTimersByTimeAsync(1_000);
    const run = vi.fn().mockResolvedValue(undefined), second = start(repository(), "new", run);
    await second.wait();
    expect(run).not.toHaveBeenCalled();
    // As startJobs().close() does.
    stop.abort();
    await first.close();
    await vi.advanceTimersByTimeAsync(5 * minute);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2 * 60 * minute);
    expect(run).toHaveBeenCalledOnce();
    await second.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes on once the lease of a crashed process ends", async () => {
    const { repository } = leases();
    await repository().acquire({ taskId: "prices", slot: new Date(), ownerId: "crashed", leaseDurationMs: 30 * minute });
    const run = vi.fn().mockResolvedValue(undefined), second = start(repository(), "new", run);
    await vi.advanceTimersByTimeAsync(35 * minute);
    expect(run).toHaveBeenCalledOnce();
    await second.close();
  });

  it("starts nothing when the database comes back during a shutdown", async () => {
    const lease = leases().repository(), acquire = vi.spyOn(lease, "acquire").mockRejectedValue(new Error("The database is asleep.")), run = vi.fn();
    const first = start(lease, "old", run);
    await vi.advanceTimersByTimeAsync(100);
    const asked = acquire.mock.calls.length;
    const closed = first.close();
    acquire.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(minute);
    await closed;
    expect([acquire.mock.calls.length, run.mock.calls.length, vi.getTimerCount()]).toEqual([asked, 0, 0]);
  });

  it("leaves the work to the next process when the lease arrives during a shutdown", async () => {
    const { repository } = leases(), slow = repository(), run = vi.fn();
    let answer = () => {};
    const acquire = slow.acquire.bind(slow);
    slow.acquire = async (input) => { await new Promise<void>((resolve) => { answer = resolve; }); return acquire(input); };
    const first = start(slow, "old", run), closed = first.close();
    answer();
    await closed;
    expect(run).not.toHaveBeenCalled();
    const next = vi.fn().mockResolvedValue(undefined), second = start(repository(), "new", next);
    await vi.advanceTimersByTimeAsync(5 * minute);
    expect(next).toHaveBeenCalledOnce();
    await second.close();
  });

  it("looks at finished work only twice more", async () => {
    const { repository } = leases(), done = repository();
    await done.acquire({ taskId: "prices", slot: new Date(), ownerId: "old", leaseDurationMs: 30 * minute });
    await done.complete({ taskId: "prices", slot: new Date(), ownerId: "old", result: { outcome: "complete" } });
    const mine = repository(), acquire = vi.spyOn(mine, "acquire"), run = vi.fn(), second = start(mine, "new", run);
    await vi.advanceTimersByTimeAsync(20 * 60 * minute);
    expect([acquire.mock.calls.length, run.mock.calls.length]).toEqual([3, 0]);
    await second.close();
  });
});
