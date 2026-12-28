import { checkReadiness } from "./readiness.js";
import { createDocumentShare } from "../products/documents/service.js";
import { ANONYMOUS_DOCUMENT_OWNER } from "../products/documents/types.js";
import { createWatchTogether } from "../products/watch/service.js";
import { startJobs } from "./jobs.js";
import { createFetchApp, createPostgresUploadLinkRepository, createPostgresUploadStorage, ActivityTracker } from "#publisher";
import {
  createApp as createToolsApp,
  createS3JsonBucket,
  WebStorage
} from "#dashboard";
import { createHeartbeats, createPostgresHeartbeatRepository, loadMonitorDefinitions } from "#status";
import type { PublicSnapshotDocument } from "#domain";
import {
  toolsPrincipalAuthentication,
  type PlatformServices,
  type PrincipalResolver
} from "../platform/gateway.js";
import { loadPlatformConfig } from "../platform/config.js";
import { PLATFORM_UI_BUILD } from "./build-identity.js";
import { favicons } from "../platform/ui/favicons.js";
import { MoneyImportService } from "../products/money/money-import-service.js";
import { createPostgresMoneyRepository } from "../products/money/money-repository.js";
import { MoneyMarketDataService } from "../products/money/money-market-data-service.js";
import { createPostgresMoneyMarketDataRepository } from "../products/money/money-market-data-repository.js";
import { createPostgresFeedbackRepository, type FeedbackRepository } from "../products/feedback/repository.js";
import { createPostgresDevFeedbackRepository, type DevFeedbackRepository } from "../platform/dev-feedback/dev-feedback.js";
import { createPostgresKitchenCatalog, type KitchenCatalog } from "../products/kitchen/catalog.js";
import { createPostgresKitchenStore, type KitchenStore } from "../products/kitchen/repository.js";
import { type BodyshopStore, createPostgresBodyshopStore } from "../products/bodyshop/repository.js";
import { createPostgresShortLinkRepository, type ShortLinkRepository } from "../products/links/repository.js";
import { startReviewDelivery, type ReviewDelivery } from "../products/reviews/delivery.js";
import { createPostgresReviewRepository, type ReviewRepository } from "../products/reviews/repository.js";
import { createFeedCopyBucket } from "../products/feed-copy/bucket.js";
import type { FeedCopyApi } from "../products/feed-copy/http.js";
import { createPlatformIdentity, type PlatformIdentity } from "../platform/auth/auth.js";

export type PlatformRuntime = {
  publicOrigin: string;
  artifactUploadOrigins: readonly string[];
  readOnly: boolean;
  auth: PlatformIdentity["auth"];
  people: PlatformIdentity["people"];
  resolvePrincipal: PrincipalResolver;
  resolveAccessToken: PrincipalResolver;
  resolveAppToken: PlatformIdentity["resolveAppToken"];
  services: PlatformServices;
  publicSnapshot: () => Promise<PublicSnapshotDocument>;
  health: () => Promise<void>;
  heartbeats: ReturnType<typeof createHeartbeats>;
  moneyImports: MoneyImportService;
  moneyMarketData: MoneyMarketDataService;
  feedback: FeedbackRepository;
  devFeedback: DevFeedbackRepository;
  kitchen: KitchenStore;
  kitchenCatalog: KitchenCatalog;
  bodyshop: BodyshopStore;
  documentShare: ReturnType<typeof createDocumentShare>;
  watch: ReturnType<typeof createWatchTogether>;
  shortLinks: ShortLinkRepository;
  reviews: ReviewRepository;
  /** Undefined on a read-only server, which must not start anything. */
  reviewDelivery: ReviewDelivery | undefined;
  reviewsAgentToken: string | undefined;
  feedCopy: FeedCopyApi;
  stop: () => Promise<void>;
};

let runtimePromise: Promise<PlatformRuntime> | undefined;

export function getPlatformRuntime(): Promise<PlatformRuntime> {
  runtimePromise ??= createPlatformRuntime();
  return runtimePromise;
}

/** Releases every long-lived resource owned by the current server runtime. */
export async function closePlatformRuntime(): Promise<void> {
  const current = runtimePromise;
  runtimePromise = undefined;
  if (current) await (await current).stop();
}

// Vite replaces server modules during development without terminating Node.
// Dispose the previous runtime so its Postgres pools do not survive each edit.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    void closePlatformRuntime().catch((error: unknown) => {
      console.error(JSON.stringify({
        event: "platform.hmr_cleanup_failed",
        errorType: error instanceof Error ? error.name : "UnknownError"
      }));
    });
  });
}

async function createPlatformRuntime(): Promise<PlatformRuntime> {
  const config = loadPlatformConfig();
  const identity = createPlatformIdentity(config.auth, config.databaseUrl);
  const toolsBucket = createS3JsonBucket(config.tools.bucket);
  const feedCopyBucket = createFeedCopyBucket(config.tools.bucket);
  const toolsStorage = new WebStorage(toolsBucket);
  const heartbeatRepository = createPostgresHeartbeatRepository(config.databaseUrl);
  const heartbeats = createHeartbeats({
    definitions: loadMonitorDefinitions().filter((definition) => definition.kind === "heartbeat"),
    repository: heartbeatRepository,
    token: config.towerHeartbeatToken
  });
  const documentShare = createDocumentShare(config.databaseUrl, config.publicOrigin,
    async (request) => (await identity.resolvePrincipal(request))?.subject ?? ANONYMOUS_DOCUMENT_OWNER);
  const watch = createWatchTogether(config.databaseUrl, config.publicOrigin, config.watchRelay,
    async (request) => Boolean(await identity.resolvePrincipal(request)));
  const artifactStorage = createPostgresUploadStorage(config.artifact.s3, config.databaseUrl);
  const uploadLinks = createPostgresUploadLinkRepository(config.databaseUrl);
  const activityTracker = new ActivityTracker();
  const moneyImports = new MoneyImportService(createPostgresMoneyRepository(config.databaseUrl, { readOnly: config.readOnly }));
  const moneyMarketData = new MoneyMarketDataService(createPostgresMoneyMarketDataRepository(config.databaseUrl, { readOnly: config.readOnly }));
  const feedback = createPostgresFeedbackRepository(config.databaseUrl, { readOnly: config.readOnly, encryptionKey: config.feedbackEncryptionKey, adminEmail: config.auth.allowedGoogleEmail });
  const kitchen = createPostgresKitchenStore(config.databaseUrl, { readOnly: config.readOnly });
  const kitchenCatalog = createPostgresKitchenCatalog(config.databaseUrl, { readOnly: config.readOnly });
  const bodyshop = createPostgresBodyshopStore(config.databaseUrl, { readOnly: config.readOnly, encryptionKey: config.bodyshopEncryptionKey });
  const devFeedback = createPostgresDevFeedbackRepository(config.databaseUrl, { readOnly: config.readOnly });
  const shortLinks = createPostgresShortLinkRepository(config.databaseUrl, { readOnly: config.readOnly });
  const reviews = createPostgresReviewRepository(config.databaseUrl, { readOnly: config.readOnly });
  try {
    const tools = createToolsApp({
      storage: toolsStorage,
      authenticate: toolsPrincipalAuthentication()
    });
    const artifact = createFetchApp({
      activityTracker,
      storage: artifactStorage,
      uploadToken: config.artifact.uploadToken,
      adminSubject: config.auth.allowedGoogleSubject,
      externalUpload: true,
      browserPersistentUpload: true,
      uploadLinks,
      publicBaseUrl: config.publicOrigin,
      publisherFaviconUrl: favicons.publisher,
      maxUploadBytes: config.artifact.maxUploadBytes,
      maxHtmlUploadBytes: config.artifact.maxHtmlUploadBytes,
      maxConcurrentUploads: config.artifact.maxConcurrentUploads,
      temporaryFileRetentionMs: config.artifact.temporaryFileRetentionMs
    });

    const jobs = process.env.TOOLS_EXTERNAL_JOBS === "true" ? undefined : startJobs(config);
    const reviewDelivery = config.readOnly ? undefined : startReviewDelivery(reviews);
    let stopped = false;
    const services: PlatformServices = {
      manage: {
        handle: tools,
        readiness: () => toolsStorage.readiness(),
        close: () => {}
      },
      publisher: {
        handle: artifact,
        readiness: async () => {
          await Promise.all([
            artifactStorage.oldestExpiredFile?.(new Date()),
            uploadLinks.readiness?.()
          ]);
        },
        close: async () => {
          await Promise.all([artifactStorage.close?.(), uploadLinks.close?.()]);
        }
      }
    };
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      feedCopyBucket.close();
      await Promise.all([
        jobs?.close(),
        reviewDelivery?.close(),
        activityTracker.waitForIdle()
      ]);
      await Promise.all([
        ...Object.values(services).map((service) => service.close()),
        heartbeatRepository.close(),
        moneyImports.close(),
        moneyMarketData.close(),
        feedback.close(),
        devFeedback.close(),
        kitchen.close(),
        kitchenCatalog.close(),
        bodyshop.close(),
        documentShare.close(),
        watch.close(),
        shortLinks.close(),
        reviews.close(),
        identity.close()
      ]);
    };

    console.info(JSON.stringify({
      event: "platform.runtime_ready",
      origin: config.publicOrigin,
      readOnly: config.readOnly,
      uiBuild: PLATFORM_UI_BUILD
    }));

    return {
      publicOrigin: config.publicOrigin,
      artifactUploadOrigins: artifactStorage.uploadOrigins ?? [],
      readOnly: config.readOnly,
      auth: identity.auth,
      people: identity.people,
      resolvePrincipal: identity.resolvePrincipal,
      resolveAccessToken: identity.resolveAccessToken,
      resolveAppToken: identity.resolveAppToken,
      services,
      publicSnapshot: () => toolsStorage.readPublicSnapshot(),
      heartbeats,
      moneyImports,
      moneyMarketData,
      feedback,
      devFeedback,
      kitchen,
      kitchenCatalog,
      bodyshop,
      documentShare,
      watch,
      shortLinks,
      reviews,
      reviewDelivery,
      reviewsAgentToken: config.reviewsAgentToken,
      feedCopy: { bucket: feedCopyBucket, tokens: config.feedCopyTokens, readOnly: config.readOnly },
      health: async () => {
        await checkReadiness(services.publisher.readiness, [
          identity.readiness(),
          services.manage.readiness(),
          moneyImports.readiness(),
          moneyMarketData.readiness(),
          feedback.readiness(),
          kitchen.readiness(),
          kitchenCatalog.readiness(),
          bodyshop.readiness(),
          documentShare.readiness(),
          watch.readiness(),
          shortLinks.readiness(),
          reviews.readiness()
        ]);
      },
      stop
    };
  } catch (error) {
    feedCopyBucket.close();
    artifactStorage.close?.();
    uploadLinks.close?.();
    await heartbeatRepository.close();
    await moneyImports.close();
    await moneyMarketData.close();
    await feedback.close();
    await kitchen.close();
    await kitchenCatalog.close();
    await bodyshop.close();
    await documentShare.close();
    await watch.close();
    await shortLinks.close();
    await reviews.close();
    await identity.close();
    throw error;
  }
}
