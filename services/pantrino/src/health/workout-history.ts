export type DeviceWorkout = { id: string; name: string; source: string; start: string; minutes: number };

export function recentWorkouts(rows: readonly DeviceWorkout[]) {
  const unique = new Map(rows.filter(row => Number.isFinite(Date.parse(row.start)) && row.minutes > 0 && Number.isFinite(row.minutes))
    .map(row => [row.id, row]));
  return [...unique.values()].sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
}
