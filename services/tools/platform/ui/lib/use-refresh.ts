import { useEffect, useEffectEvent } from "react";

/** Refreshes on an interval and when the tab is shown again. A hidden tab asks for nothing. */
export function useRefresh(refresh: () => void, intervalMs: number) {
  const refreshVisible = useEffectEvent(() => { if (document.visibilityState === "visible") refresh(); });
  useEffect(() => {
    const interval = window.setInterval(() => refreshVisible(), intervalMs);
    const shown = () => refreshVisible();
    document.addEventListener("visibilitychange", shown);
    return () => { window.clearInterval(interval); document.removeEventListener("visibilitychange", shown); };
  }, [intervalMs]);
}
