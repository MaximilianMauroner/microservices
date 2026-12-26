import { readFileSync } from "node:fs";
import { decodeCatalogDocument, type MonitorStatus } from "#domain";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { checksSummary, ToolsDirectory } from "../../../products/dashboard/ui/tools-directory.js";
import { servicesDown } from "../../../products/dashboard/attention.js";
import { privateSnapshot } from "./fixtures.js";

function renderChecks(overrides: Record<string, MonitorStatus | null> = {}, paused: string[] = []) {
  const catalog = decodeCatalogDocument(JSON.parse(readFileSync(new URL("../../../products/dashboard/config/initial-catalog.json", import.meta.url), "utf8")));
  const monitors = Object.fromEntries(catalog.entries.map(({ id, monitor }) => {
    if (monitor && paused.includes(id)) monitor.paused = true;
    const status: MonitorStatus = overrides[id] ?? (monitor?.scope === "tailscale" ? "unavailable" : "up");
    return [id, { monitorId: id, status, consecutiveFailures: 0, latestObservation: null, openIncidentId: null }];
  }));
  for (const [id, status] of Object.entries(overrides)) if (status === null) delete monitors[id];
  const snapshot = { ...privateSnapshot, catalog, state: { ...privateSnapshot.state, monitors } };
  return renderToStaticMarkup(<ToolsDirectory snapshot={snapshot} attention={{ servicesDown: servicesDown(snapshot) }} />);
}

describe("Dashboard", () => {
  it("reports all measured checks passing when Fleet Hub cannot be measured", () => {
    const html = renderChecks();
    expect(html).toMatch(/bg-positive" aria-hidden="true"><\/span>5 of 5 checks passing/);
    expect(html.match(/5 of 5 checks passing/g)).toHaveLength(2);
    expect(html).toContain("5 of 5</strong> operational");
    expect(html).toContain("Not measured");
    expect(html).not.toContain("check needs attention");
  });

  it("does not count a tailnet monitor before its first observation", () => {
    const html = renderChecks({ "network-console": null });
    expect(html).toContain("5 of 5 checks passing");
    expect(html).toContain("Not measured");
  });

  it.each(["up", "down"] as const)("honors a new pause over a stale %s result", (status) => {
    const html = renderChecks({ tower: status }, ["tower"]);
    expect(html).toContain("4 of 4 checks passing");
    expect(html).toContain("Paused");
    expect(html).not.toContain("service down");
    expect(html).not.toContain("Tower is down");
  });

  it("keeps failures visible while excluding paused and unmeasured checks", () => {
    const html = renderChecks({ tower: "paused", "home-assistant": "down" });
    expect(html).toContain("1 service down");
    expect(html).toContain("3 of 4 checks passing");
    expect(html).toContain("3 of 4</strong> operational");
  });

  it("does not report success when no checks are measured", () => {
    const html = renderChecks({ "artifact-publisher": "paused", "markdown-share": "paused", "tools-directory": "paused", tower: "paused", "home-assistant": "paused" });
    expect(html).toContain("No checks measured");
    expect(html).not.toContain("checks passing");
  });

  it("does not claim an all-clear when a tool could not be checked", () => {
    const html = renderToStaticMarkup(<ToolsDirectory snapshot={privateSnapshot} unavailable={["Money", "Forms"]} />);

    expect(html).not.toContain("Nothing needs you right now");
    expect(html).toContain("some tools could not be checked");
    expect(html).toContain("Could not check Money and Forms, so this list may be incomplete.");
  });

  it("counts published files instead of artifacts", () => {
    const html = renderToStaticMarkup(<ToolsDirectory snapshot={privateSnapshot} facts={{ artifacts: 142 }} />);

    expect(html).toMatch(/142<\/strong> published files/);
  });

  it("agrees the check summary with its count", () => {
    expect(checksSummary(3, 4)).toBe("1 check needs attention");
    expect(checksSummary(1, 4)).toBe("3 checks need attention");
    expect(checksSummary(1, 1)).toBe("1 of 1 check passing");
    expect(checksSummary(4, 4)).toBe("4 of 4 checks passing");
  });
});
