import { isHealthDataAvailable, queryWorkoutSamples, requestAuthorization, WorkoutActivityType, WorkoutTypeIdentifier } from "@kingstinct/react-native-healthkit";
import { recentWorkouts } from "./workout-history";

export async function readWorkouts(startDate: Date, endDate: Date) {
  if (!isHealthDataAvailable()) throw new Error("unavailable");
  await requestAuthorization({ toRead: [WorkoutTypeIdentifier] });
  const workouts = await queryWorkoutSamples({ limit: 0, filter: { date: { startDate, endDate, strictStartDate: true } } });
  return recentWorkouts(workouts.map(workout => {
    const activity = WorkoutActivityType[workout.workoutActivityType] ?? "";
    return { id: workout.uuid, name: activity.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase()),
      source: workout.sourceRevision.source.name, start: workout.startDate.toISOString(), minutes: workout.duration.quantity / 60 };
  }));
}
