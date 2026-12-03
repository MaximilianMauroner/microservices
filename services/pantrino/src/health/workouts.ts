import type { DeviceWorkout } from "./workout-history";

export async function readWorkouts(_start: Date, _end: Date): Promise<DeviceWorkout[]> {
  throw new Error("unavailable");
}
