import type {
  PrivateSnapshotDocument,
  PublicMonitorStatus,
  PublicSnapshotDocument
} from "#domain";

/** Projects the authenticated catalog into the shared directory/status view model. */
export function projectPrivateCatalog(snapshot: PrivateSnapshotDocument): PublicSnapshotDocument {
  const entries = snapshot.catalog.entries
    .filter((entry) => entry.lifecycle === "active")
    .map((entry) => ({
      id: entry.id,
      groupId: entry.groupId,
      name: entry.name,
      description: entry.description,
      order: entry.order,
      links: entry.links.map(({ id, label, url, access }) => ({ id, label, url, access: access === "private" ? "restricted" as const : access }))
    }));
  const entryIds = new Set(entries.map((entry) => entry.id));
  const statuses: Record<string, PublicMonitorStatus> = {};
  for (const entry of snapshot.catalog.entries) {
    if (!entryIds.has(entry.id) || !entry.monitor?.enabled) continue;
    const monitor = snapshot.state.monitors[entry.id];
    // Nobody checks these. Their observation is only a placeholder with 0 ms.
    const latest = entry.monitor.scope === "tailscale" || monitor?.status === "unavailable" ? undefined : monitor?.latestObservation;
    statuses[entry.id] = {
      monitorId: entry.id,
      status: monitor?.status ?? (entry.monitor.paused ? "paused" : "checking"),
      checkedAt: latest?.checkedAt ?? null,
      latencyMs: latest?.latencyMs ?? null,
      statusCode: latest?.statusCode ?? null,
      uptimeDays: monitor?.uptimeDays ?? [],
      downtimeRecords: snapshot.state.incidents.filter(({ monitorId }) => monitorId === entry.id).map(({ startedAt, resolvedAt }) => ({ startedAt, resolvedAt }))
    };
  }
  return {
    schemaVersion: snapshot.schemaVersion,
    generatedAt: snapshot.generatedAt,
    catalogRevision: snapshot.catalogRevision,
    groups: snapshot.catalog.groups.filter((group) => entries.some((entry) => entry.groupId === group.id)).map(({ id, name, description, order }) => ({ id, name, ...(description === undefined ? {} : { description }), order })),
    entries,
    statuses
  };
}
