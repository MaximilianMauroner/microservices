import { createServerFn } from "@tanstack/react-start";
import type { PrivateSnapshotDocument } from "#domain";
import { dashboardMonitorStatus } from "./monitor-status.js";
import type { DocumentSummary } from "../documents/repository.js";
import { requirePlatformSession } from "../../platform/auth/middleware.js";
import { internalPlatformRequest, readPlatformJson, readPlatformResponse } from "../../platform/server-data.js";
import type { FeedbackForm } from "../feedback/domain.js";
import type { UploadInventorySummary } from "../../platform/protected-data.js";


/** Work waiting in each tool. A part is left out when its source cannot be read, so one slow tool does not hide the others. */
export type AttentionSummary = Readonly<{
  moneyReview?: number;
  feedbackUnread?: number;
  reportsOpen?: number;
  reviewsOpen?: number;
  expiringCount?: number;
  documentsExpiring?: ReadonlyArray<Readonly<{ filename: string; expiresAt: number }>>;
  servicesDown?: ReadonlyArray<Readonly<{ name: string; since: string | null }>>;
}>;

export type DashboardData = Readonly<{
  publicOrigin: string;
  snapshot: PrivateSnapshotDocument;
  attention: AttentionSummary;
  facts: Readonly<{ artifacts?: number; activeForms?: number; documents?: number; nextDocumentExpiry?: number }>;
  /** Tools whose data could not be read, so an empty "Needs you" list is not mistaken for an all-clear. */
  unavailable?: readonly string[];
}>;

type PlatformContext = ReturnType<typeof internalPlatformRequest>["context"];

export const getAttentionSummary = createServerFn({ method: "GET" })
  .middleware([requirePlatformSession])
  .handler(async ({ context: { principal } }): Promise<AttentionSummary> => {
    const { context } = internalPlatformRequest("/api/ops/snapshot");
    const [money, forms, documents, snapshot, reports, reviews] = await Promise.allSettled([
      context.runtime.moneyImports.owner(principal.subject).readReviewCounts(),
      context.runtime.feedback.person(principal).listForms(),
      context.runtime.documentShare.owner(principal.subject).summary(),
      readSnapshot(context),
      context.runtime.devFeedback.countOpen(),
      context.runtime.reviews.countOpen()
    ]);
    return {
      ...attentionFrom({ money: settled(money), forms: settled(forms), documents: settled(documents), snapshot: settled(snapshot) }),
      ...(reports.status === "fulfilled" ? { reportsOpen: reports.value } : {}),
      ...(reviews.status === "fulfilled" ? { reviewsOpen: reviews.value } : {})
    };
  });

export const getDashboardData = createServerFn({ method: "GET" })
  .middleware([requirePlatformSession])
  .handler(async ({ context: { principal } }): Promise<DashboardData> => {
    const { context } = internalPlatformRequest("/api/ops/snapshot");
    const [snapshot, money, forms, documents, uploads, reviewsOpen] = await Promise.all([
      readSnapshot(context),
      context.runtime.moneyImports.owner(principal.subject).readReviewCounts().catch(() => undefined),
      context.runtime.feedback.person(principal).listForms().catch(() => undefined),
      context.runtime.documentShare.owner(principal.subject).summary().catch(() => undefined),
      readUploadSummary(context).catch(() => undefined),
      context.runtime.reviews.countOpen().catch(() => undefined)
    ]);
    return {
      publicOrigin: context.runtime.publicOrigin,
      snapshot,
      attention: { ...attentionFrom({ money, forms, documents, snapshot }), ...(reviewsOpen === undefined ? {} : { reviewsOpen }) },
      unavailable: ([["Money", money], ["Forms", forms], ["Document Share", documents], ["Reviews", reviewsOpen]] as const).flatMap(([name, value]) => value === undefined ? [name] : []),
      facts: {
        ...(uploads ? { artifacts: uploads.total } : {}),
        ...(forms ? { activeForms: forms.filter((form) => form.status === "active").length } : {}),
        ...(documents ? { documents: documents.total, ...(documents.earliest === null ? {} : { nextDocumentExpiry: documents.earliest }) } : {})
      }
    };
  });

export function attentionFrom(
  sources: { money?: { uncategorized: number; transfers: number; duplicates?: number }; forms?: readonly FeedbackForm[]; documents?: DocumentSummary; snapshot?: PrivateSnapshotDocument }
): AttentionSummary {
  return {
    ...(sources.money ? { moneyReview: sources.money.uncategorized + sources.money.transfers + (sources.money.duplicates ?? 0) } : {}),
    ...(sources.forms ? { feedbackUnread: sources.forms.reduce((sum, form) => sum + form.unreadCount, 0) } : {}),
    ...(sources.documents ? { documentsExpiring: sources.documents.examples, expiringCount: sources.documents.due } : {}),
    ...(sources.snapshot ? { servicesDown: servicesDown(sources.snapshot) } : {})
  };
}

export function servicesDown(snapshot: PrivateSnapshotDocument) {
  return snapshot.catalog.entries
    .filter((entry) => entry.lifecycle === "active" && entry.monitor?.enabled
      && dashboardMonitorStatus(entry.monitor, snapshot.state.monitors[entry.id]) === "down")
    .map((entry) => {
      const incidentId = snapshot.state.monitors[entry.id]?.openIncidentId;
      return { name: entry.name, since: snapshot.state.incidents.find(({ id }) => id === incidentId)?.startedAt ?? null };
    });
}

function settled<T>(result: PromiseSettledResult<T>) {
  return result.status === "fulfilled" ? result.value : undefined;
}

function readSnapshot(context: PlatformContext) {
  return readPlatformJson<PrivateSnapshotDocument>(context.runtime.services.manage.handle, "/api/ops/snapshot");
}

async function readUploadSummary(context: PlatformContext) {
  const response = await readPlatformResponse(context.runtime.services.publisher.handle, "/api/external-uploads?limit=1&sort=newest&includeSummary=true");
  if (!response.ok) throw new Error(`Artifact summary request failed: ${response.status}`);
  const body = await response.json() as { summary?: UploadInventorySummary };
  if (!body.summary) throw new Error("Artifact summary is missing.");
  return body.summary;
}
