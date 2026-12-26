import { describe, expect, it } from "vitest";
import type { PrivateSnapshotDocument } from "#domain";
import { projectPrivateCatalog } from "../../../products/dashboard/ui/private-catalog-projection.js";

const entry = (id: string, scope: string) => ({ id, groupId: "tools", name: id, description: "", order: 0, visibility: "private", lifecycle: "active", links: [], monitor: { enabled: true, paused: false, scope } });
const monitor = (id: string, status: string, latencyMs: number, errorCode: string | null) => ({ monitorId: id, status, uptimeDays: [], latestObservation: { id: `${id}-1`, checkedAt: "2026-12-26T06:00:00.000Z", latencyMs, statusCode: null, errorCode } });

describe("the private status page", () => {
  it("shows no check and no response time for what cannot be checked", () => {
    const { statuses } = projectPrivateCatalog({
      schemaVersion: 1, generatedAt: "2026-12-26T06:01:00.000Z", catalogRevision: "synthetic",
      catalog: { groups: [{ id: "tools", name: "Tools", order: 0 }], entries: [entry("console", "tailscale"), entry("publisher", "public")] },
      state: { incidents: [], monitors: { console: monitor("console", "unavailable", 0, "unavailable_from_railway"), publisher: monitor("publisher", "up", 42, null) } }
    } as unknown as PrivateSnapshotDocument);
    expect(statuses.console).toMatchObject({ status: "unavailable", checkedAt: null, latencyMs: null, statusCode: null });
    expect(statuses.publisher).toMatchObject({ status: "up", checkedAt: "2026-12-26T06:00:00.000Z", latencyMs: 42 });
  });
});
