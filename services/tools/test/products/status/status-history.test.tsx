// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { PublicSnapshotDocument } from "#domain";
import { ToolsStatus } from "../../../products/status/ui/tools-status.js";

const snapshot: PublicSnapshotDocument = {
  schemaVersion: 1,
  generatedAt: "2026-10-02T12:00:00.000Z",
  catalogRevision: "synthetic",
  groups: [{ id: "tools", name: "Tools", order: 0 }],
  entries: [{
    id: "publisher", groupId: "tools", name: "Publisher", description: "Synthetic service", order: 0,
    links: [
      { id: "internal", label: "Publish", url: "https://tools.example.test/publisher", access: "restricted" },
      { id: "external", label: "External service", url: "https://external.example.test/", access: "public" }
    ]
  }],
  statuses: {}
};

describe("Status history", () => {
  it("gives the daily history one tab stop and provides a readable list", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const status = { monitorId: "publisher", checkedAt: "2026-10-02T12:00:00.000Z", latencyMs: 1, statusCode: 200, status: "up" as const, uptimeDays: [{ day: "2026-10-02", successfulChecks: 1, totalChecks: 2 }], downtimeRecords: [] };
    try {
      await act(async () => root.render(<ToolsStatus snapshot={{ ...snapshot, statuses: { publisher: status } }} publicOrigin="https://tools.example.test" />));
      expect(container.querySelectorAll('.uptime-bar-scroll [tabindex="0"]')).toHaveLength(1);
      expect(container.querySelectorAll(".uptime-day[tabindex]")).toHaveLength(0);
      expect(container.textContent).toContain("Daily uptime");
      expect(container.textContent).toContain("50% uptime · 0s recorded downtime · 2 checks");
      expect(container.textContent).toContain("Observed since 2 Oct 2026 (UTC) across 2 checks");
      expect(container.textContent).toContain("Median response time");
      const day = container.querySelector<HTMLElement>(".uptime-day--attention")!;
      expect(day.getAttribute("aria-label")).toBe("2 Oct 2026 · 50% uptime · 0s recorded downtime · 2 checks");
      expect(day.hasAttribute("tabindex")).toBe(false);
      // The day detail opens in the shared portaled tooltip, outside the clipped service card.
      await act(async () => {
        day.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
        day.dispatchEvent(new MouseEvent("mouseenter"));
        day.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      const popup = document.body.querySelector('[data-slot="tooltip-content"]');
      expect(popup?.textContent).toContain("Partial outage");
      expect(container.contains(popup)).toBe(false);
    } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
  });

  it("moves a focus marker across days with the arrow keys and announces each day", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const status = {
      monitorId: "publisher", checkedAt: "2026-10-02T12:00:00.000Z", latencyMs: 1, statusCode: 200, status: "up" as const,
      uptimeDays: [
        { day: "2026-10-01", successfulChecks: 0, totalChecks: 4 },
        { day: "2026-10-02", successfulChecks: 1, totalChecks: 2 },
      ],
      downtimeRecords: [],
    };
    const press = async (target: HTMLElement, key: string) => {
      await act(async () => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };
    const tooltip = () => document.body.querySelector('[data-slot="tooltip-content"]')?.textContent ?? "";
    try {
      await act(async () => root.render(<ToolsStatus snapshot={{ ...snapshot, statuses: { publisher: status } }} publicOrigin="https://tools.example.test" />));
      const strip = container.querySelector<HTMLElement>('.uptime-bar[role="slider"]')!;
      expect(strip.tabIndex).toBe(0);
      expect(strip.getAttribute("aria-label")).toBe("Publisher 90-day uptime history");
      expect(strip.closest('[role="group"]')?.getAttribute("aria-label")).toBe("Observed uptime: 16.667% across 6 checks; 2 recorded days and 88 no-data days.");
      const active = () => container.querySelector<HTMLElement>(".uptime-day[data-active]")!;
      const days = [...container.querySelectorAll<HTMLElement>(".uptime-day")];
      expect(days).toHaveLength(90);

      // Focus starts on today, at the right edge, and shows the shared tooltip for it.
      await act(async () => {
        strip.focus();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(active()).toBe(days[89]);
      expect(strip.getAttribute("aria-valuenow")).toBe("90");
      expect(strip.getAttribute("aria-valuetext")).toBe("2 Oct 2026 · Partial outage · 50% uptime");
      expect(tooltip()).toContain("Partial outage");
      expect(container.contains(document.body.querySelector('[data-slot="tooltip-content"]'))).toBe(false);

      await press(strip, "ArrowLeft");
      expect(active()).toBe(days[88]);
      expect(strip.getAttribute("aria-valuetext")).toBe("1 Oct 2026 · Outage · 0% uptime");
      expect(tooltip()).toContain("1 Oct 2026");
      expect(tooltip()).toContain("Outage");

      await press(strip, "ArrowLeft");
      expect(strip.getAttribute("aria-valuetext")).toBe("30 Sept 2026 · No check data");

      await press(strip, "Home");
      expect(active()).toBe(days[0]);
      expect(strip.getAttribute("aria-valuenow")).toBe("1");
      expect(strip.getAttribute("aria-valuetext")).toBe("5 Jul 2026 · No check data");
      await press(strip, "ArrowLeft");
      expect(active()).toBe(days[0]);

      await press(strip, "End");
      expect(active()).toBe(days[89]);
      await press(strip, "ArrowRight");
      expect(active()).toBe(days[89]);
      expect(strip.getAttribute("aria-valuetext")).toBe("2 Oct 2026 · Partial outage · 50% uptime");
    } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
  });

  it("keeps the service row expandable by keyboard and mouse", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    try {
      await act(async () => root.render(<ToolsStatus snapshot={snapshot} publicOrigin="https://tools.example.test" />));
      const toggle = container.querySelector<HTMLButtonElement>(".status-service__toggle")!;
      const details = document.getElementById(toggle.getAttribute("aria-controls")!)!;
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(details.hidden).toBe(true);
      expect(toggle.contains(container.querySelector(".uptime-bar"))).toBe(false);

      // A native button: Enter and Space activate it as a click.
      await act(async () => toggle.click());
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(details.hidden).toBe(false);

      // Clicking elsewhere on the row, including the history strip, still toggles it.
      await act(async () => container.querySelector<HTMLElement>(".uptime-day")!.click());
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(details.hidden).toBe(true);
    } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
  });
});
