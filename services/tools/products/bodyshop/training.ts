import { z } from "zod";
import { exercises, programs, type ExerciseId, type ProgramId } from "./training-catalog.js";

export const exerciseId = z.custom<ExerciseId>(value => typeof value === "string" && Object.hasOwn(exercises, value));
const programId = z.custom<ProgramId>(value => typeof value === "string" && Object.hasOwn(programs, value));
export const workoutSet = z.object({
  exercise: exerciseId,
  count: z.number().int().positive().max(86400),
  kg: z.number().min(0).max(2000).nullable(),
  rir: z.number().int().min(0).max(10).nullable(),
});

export const workoutSession = z.object({
  id: z.uuid(),
  day: z.iso.date(),
  startedAt: z.iso.datetime(),
  program: programId.nullable(),
  sets: z.array(workoutSet).min(1).max(200),
});

export type Workout = z.infer<typeof workoutSession>;
export type WorkoutSet = z.infer<typeof workoutSet>;
