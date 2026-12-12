import { describe, expect, it, vi } from "vitest";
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

  it("waits for a waking database before claiming the slot", async () => {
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
      intervalMs: 300_000,
      lease: { repository, taskId: "checker", ownerId: "instance-4", durationMs: 270_000 },
      leaseRetryDelaysMs: [0],
      run,
      logger,
      now: () => 0
    });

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
    const scheduler = startAlignedScheduler({
      intervalMs: 300_000,
      lease: { repository, taskId: "checker", ownerId: "instance-3", durationMs: 270_000 },
      run: vi.fn().mockRejectedValue(new TypeError("broken")),
      logger: { info: vi.fn(), error: vi.fn() },
      now: () => 0
    });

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
