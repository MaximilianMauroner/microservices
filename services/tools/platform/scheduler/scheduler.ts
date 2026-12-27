import { retryTransientOperation } from "../response-retry.js";
import { commitFence, type CommitFence, type ScheduledTaskLeaseRepository, type ScheduledTaskResult } from "./leases.js";

export interface SchedulerLogger {
  info(event: string, fields?: Readonly<Record<string, string | number>>): void;
  error(event: string, fields?: Readonly<Record<string, string | number>>): void;
}

/** A task that another process holds is looked at again. A normal stop frees it within minutes, a crash when its lease ends. */
const HELD_RECHECK_MS = 5 * 60_000;

export function startAlignedScheduler(options: {
  intervalMs: number;
  phaseOffsetMs?: number;
  lease?: Readonly<{
    repository: ScheduledTaskLeaseRepository;
    taskId: string;
    ownerId: string;
    durationMs: number;
  }>;
  /** Delays between lease attempts while the database is unavailable, for example during a cold wake. */
  leaseRetryDelaysMs?: readonly number[];
  once?: boolean;
  run: (fence?: CommitFence) => Promise<void | Date>;
  logger: SchedulerLogger;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}) {
  const now = options.now ?? Date.now;
  const schedule = options.setTimer ?? setTimeout;
  const cancel = options.clearTimer ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const stopping = new AbortController();
  let rechecks = 0;
  let current: Promise<void> | undefined;
  const phaseOffsetMs = options.phaseOffsetMs ?? 0;

  const execute = async (startedAt: number) => {
    const slot = new Date(Math.floor((startedAt - phaseOffsetMs) / options.intervalMs) * options.intervalMs + phaseOffsetMs);
    if (options.lease) {
      const lease = options.lease;
      const acquired = await retryTransientOperation(() => lease.repository.acquire({
        taskId: lease.taskId,
        slot,
        ownerId: lease.ownerId,
        leaseDurationMs: lease.durationMs
      }), options.leaseRetryDelaysMs, stopping.signal);
      if (!acquired) {
        options.logger.info("checker.scheduled.skipped", { startedAt });
        const delay = [HELD_RECHECK_MS, lease.durationMs][rechecks++];
        if (delay !== undefined) retryAfter(delay);
        return;
      }
    }

    const claim = options.lease && { taskId: options.lease.taskId, ownerId: options.lease.ownerId, slot };
    let result: ScheduledTaskResult;
    try {
      // The lease can arrive while the process shuts down. The next one does the work then.
      stopping.signal.throwIfAborted();
      const oldestBacklog = await options.run(claim && commitFence(claim));
      result = { outcome: "complete", ...(oldestBacklog && { oldestBacklog }) };
    } catch (error) {
      result = {
        outcome: "failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
        // A shutdown only interrupts the work, so the next process goes on with it.
        ...((isTransient(error) || (stopped && isAborted(error))) && { retryable: true })
      };
    }
    if (claim && options.lease) {
      const retryAt = await options.lease.repository.complete({ ...claim, result });
      if (retryAt) retryAfter(Math.max(0, retryAt.getTime() - now() + 1));
    }
    if (result.outcome === "failed") {
      options.logger.error("checker.scheduled.failed", { startedAt, errorType: result.errorType });
    } else {
      options.logger.info("checker.scheduled.complete", { startedAt, due: slot.getTime() });
    }
  };

  function retryAfter(delay: number) {
    if (options.once || stopped) return;
    if (retryTimer) cancel(retryTimer);
    retryTimer = schedule(run, delay);
    retryTimer.unref?.();
  }

  const run = () => {
    if (stopped || current) return;
    const startedAt = now();
    current = execute(startedAt).catch((error: unknown) => {
      options.logger.error("checker.scheduled.failed", {
        startedAt,
        errorType: error instanceof Error ? error.name : "UnknownError"
      });
    }).finally(() => {
      current = undefined;
    });
  };

  const scheduleNext = () => {
    if (stopped) return;
    const elapsedInSlot = ((now() - phaseOffsetMs) % options.intervalMs + options.intervalMs) % options.intervalMs;
    const delay = options.intervalMs - elapsedInSlot;
    timer = schedule(() => {
      rechecks = 0;
      run();
      scheduleNext();
    }, delay);
    timer.unref?.();
  };

  run();
  if (!options.once) scheduleNext();

  function stop() {
    stopped = true;
    // A single run is closed right after its start, and close() then waits for the work.
    if (!options.once) stopping.abort();
    if (timer) cancel(timer);
    if (retryTimer) cancel(retryTimer);
  }

  return {
    stop,
    wait() {
      return current ?? Promise.resolve();
    },
    async close() {
      stop();
      await (current ?? Promise.resolve());
      await options.lease?.repository.close();
    }
  };
}

function isAborted(error: unknown): boolean {
  return error instanceof AggregateError ? error.errors.some(isAborted) : error instanceof Error && error.name === "AbortError";
}

function isTransient(error: unknown): boolean {
  if (error instanceof AggregateError) return error.errors.some(isTransient);
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  return ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "57P01", "57P02", "57P03", "40001", "40P01",
    "CONNECTION_CLOSED", "provider_unavailable", "rate_limited"].includes(code)
    || error.name === "TimeoutError" || error.message === "fetch failed" || /answered (429|5\d\d)\b/.test(error.message)
    || ("$retryable" in error && !!error.$retryable);
}
