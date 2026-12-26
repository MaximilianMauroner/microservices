import type { MonitorConfig, MonitorState, MonitorStatus } from "#domain";

// Catalog changes can precede the next checker run.
export function dashboardMonitorStatus(config: MonitorConfig, state?: MonitorState): MonitorStatus {
  if (config.paused) return "paused";
  if (config.scope === "tailscale") return "unavailable";
  return state?.status ?? "checking";
}
