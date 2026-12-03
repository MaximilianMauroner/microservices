import { ExerciseType, getGrantedPermissions, readRecords, requestPermission } from "react-native-health-connect";
import { healthAdapter } from "./adapter";
import { recentWorkouts, type DeviceWorkout } from "./workout-history";

const exerciseNames = new Map<number, string>(Object.entries(ExerciseType).map(([name, id]) => [
  id, name.toLowerCase().replaceAll("_", " ").replace(/^./, c => c.toUpperCase()),
]));

export async function readWorkouts(startDate: Date, endDate: Date) {
  if (await healthAdapter.availability() !== "available") throw new Error("unavailable");
  const hasRead = (permissions: readonly { accessType: string; recordType: string }[]) =>
    permissions.some(p => p.recordType === "ExerciseSession" && p.accessType === "read");
  if (!hasRead(await getGrantedPermissions()) && !hasRead(await requestPermission([{ recordType: "ExerciseSession", accessType: "read" }]))) {
    throw new Error("permission");
  }
  const timeRangeFilter = { operator: "between", startTime: startDate.toISOString(), endTime: endDate.toISOString() } as const;
  const rows: DeviceWorkout[] = [];
  let pageToken: string | undefined;
  do {
    const result: Awaited<ReturnType<typeof readRecords<"ExerciseSession">>> = await readRecords("ExerciseSession", { timeRangeFilter, pageToken });
    for (const record of result.records) {
      if (!record.metadata?.id) continue;
      rows.push({ id: record.metadata.id, name: record.title || exerciseNames.get(record.exerciseType) || "",
        source: record.metadata.dataOrigin ?? "", start: record.startTime, minutes: (Date.parse(record.endTime) - Date.parse(record.startTime)) / 60000 });
    }
    pageToken = result.pageToken || undefined;
  } while (pageToken);
  return recentWorkouts(rows);
}
