import { useEffect, useState } from "react";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** The time since then in its largest unit: "now", "5 min", "2 h", "1 day". */
export function formatAgo(value: string, now: number) {
  const passed = now - Date.parse(value);
  if (passed < MINUTE) return "now";
  if (passed < HOUR) return `${Math.floor(passed / MINUTE)} min`;
  if (passed < DAY) return `${Math.floor(passed / HOUR)} h`;
  const days = Math.floor(passed / DAY);
  return days === 1 ? "1 day" : `${days} days`;
}

/** The browser's clock, read again whenever `data` loads. The server renders without it, because its clock differs. */
export function useNow(data: unknown) {
  const [now, setNow] = useState<number>();
  useEffect(() => setNow(Date.now()), [data]);
  return now;
}
