import { randomUUID } from "node:crypto";
import { createPostgresUploadStorage } from "#publisher";
import type { loadPlatformConfig } from "../platform/config.js";
import { createPostgresScheduledTaskLeaseRepository, type CommitFence } from "../platform/scheduler/leases.js";
import { startAlignedScheduler } from "../platform/scheduler/scheduler.js";
import { createMarkdownShareRepository } from "../products/documents/repository.js";
import { createPostgresKitchenCatalog } from "../products/kitchen/catalog.js";
import { createPostgresMoneyMarketDataRepository } from "../products/money/money-market-data-repository.js";
import { MoneyMarketDataService } from "../products/money/money-market-data-service.js";

const minute = 60_000;
const hour = 60 * minute;
type Job = {
  taskId: string;
  intervalMs: number;
  phaseOffsetMs?: number;
  durationMs: number;
  run(fence: CommitFence, signal: AbortSignal): Promise<Date | undefined | void>;
};

export function startJobs(config: ReturnType<typeof loadPlatformConfig>, once = false) {
  const { databaseUrl, artifact } = config;
  const stop = new AbortController();
  let failed = false;
  const jobs: Job[] = [
    {
      taskId: "document-share:expiry", intervalMs: hour, durationMs: 5 * minute,
      async run(fence, signal) {
        const documents = createMarkdownShareRepository(databaseUrl);
        try {
          let deleted = 0;
          for (let batch = 0; batch < 10; batch++) {
            signal.throwIfAborted();
            const count = await documents.expire(200, fence);
            deleted += count;
            if (count < 200) break;
          }
          if (deleted) console.info(JSON.stringify({ event: "document_share.expired", deleted }));
          return await documents.oldestExpired();
        } finally { await documents.close(); }
      }
    },
    {
      taskId: "publisher:expiry", intervalMs: artifact.temporaryFileCleanupIntervalMs, durationMs: 5 * minute,
      async run(fence, signal) {
        const storage = createPostgresUploadStorage(artifact.s3, databaseUrl);
        try {
          const cutoff = new Date();
          const deleted = await storage.deleteExpiredTemporaryFiles(cutoff, { signal, fence });
          if (deleted) console.info(JSON.stringify({ event: "artifact.cleanup", deleted }));
          return await storage.oldestExpiredFile?.(cutoff);
        } finally { await storage.close?.(); }
      }
    },
    {
      taskId: "money-market-data:daily", intervalMs: 24 * hour, phaseOffsetMs: 195 * minute, durationMs: 30 * minute,
      async run(fence, signal) {
        const market = new MoneyMarketDataService(createPostgresMoneyMarketDataRepository(databaseUrl, { fence }));
        try {
          const result = await market.sync({ reconcile: true, signal });
          console.info(JSON.stringify({ event: "money.market_data.synced", ...result }));
        } finally { await market.close(); }
      }
    },
    {
      taskId: "kitchen-catalog:hourly", intervalMs: hour, phaseOffsetMs: 40 * minute, durationMs: 30 * minute,
      async run(fence, signal) {
        const catalog = createPostgresKitchenCatalog(databaseUrl);
        try {
          const sources = await catalog.refresh({ fence, signal });
          signal.throwIfAborted();
          console.info(JSON.stringify({ event: "kitchen.catalog.refreshed", sources }));
          return await catalog.oldestPending();
        } finally { await catalog.close(); }
      }
    }
  ];
  const schedulers = config.readOnly ? [] : jobs.map(({ taskId, intervalMs, phaseOffsetMs, durationMs, run }) =>
    startAlignedScheduler({
      once, intervalMs, phaseOffsetMs,
      lease: { repository: createPostgresScheduledTaskLeaseRepository(databaseUrl), taskId, ownerId: randomUUID(), durationMs },
      run: async (fence) => {
        if (!fence) throw new Error("Missing scheduled task lease");
        return run(fence, AbortSignal.any([stop.signal, AbortSignal.timeout(durationMs)]));
      },
      logger: {
        info: (event, fields) => console.info(JSON.stringify({ event, taskId, ...fields })),
        error(event, fields) {
          failed = true;
          console.error(JSON.stringify({ event, taskId, ...fields }));
        }
      }
    }));
  return {
    async close() {
      if (!once) stop.abort();
      await Promise.all(schedulers.map((scheduler) => scheduler.close()));
      return !failed;
    }
  };
}
