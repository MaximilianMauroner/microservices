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

const WHEN = { weekday: "short", hour: "2-digit", minute: "2-digit" } as const;

/** "Mon 09:00", with the date once it is a week or more away. In the browser's time zone, so only for text that the server does not render. */
export function formatWhen(value: string | Date, now = Date.now()) {
  const date = new Date(value);
  return date.toLocaleString("en-GB", date.getTime() - now < 6 * DAY ? WHEN : { ...WHEN, day: "numeric", month: "short" }).replace(",", "");
}

/** Late in the day "later today" is over, so it becomes two hours from now. */
export function snoozeTimes(now: Date): readonly Readonly<{ label: string; until: Date }>[] {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  return [
    now.getHours() < 17 ? { label: "Later today", until: at(0, 18) } : { label: "In 2 hours", until: new Date(now.getTime() + 2 * HOUR) },
    { label: "Tomorrow", until: at(1, 9) },
    { label: "Next week", until: at((8 - now.getDay()) % 7 || 7, 9) }
  ];
}
