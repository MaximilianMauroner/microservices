import { exercises, programs, workoutSession, workoutSet, type ExerciseId, type ProgramId, type ProgramStep, type Workout, type WorkoutSet } from "@tools-platform/service/bodyshop-contract";

export type Draft = {
  id: string;
  startedAt: string;
  day: string;
  program: ProgramId | null;
  single: ExerciseId | null;
  sets: WorkoutSet[];
};

export type Journal = { draft: Draft | null; history: Workout[] };

const draftSchema = workoutSession.extend({
  sets: workoutSet.array().max(200),
  single: workoutSet.shape.exercise.nullable(),
});

export function readJournal(raw: string | null): Journal {
  if (!raw) return { draft: null, history: [] };
  const data = JSON.parse(raw);
  const history = workoutSession.array().parse(data.history);
  if (data.draft === null) return { draft: null, history };
  const draft = draftSchema.parse(data.draft);
  if (Boolean(draft.single) === Boolean(draft.program)) {
    throw new Error("Invalid workout draft.");
  }
  return { history, draft };
}

export function stepsFor(draft: Pick<Draft, "program" | "single">): readonly ProgramStep[] {
  if (draft.program) return programs[draft.program].steps;
  const exercise = draft.single!;
  return [{ exercise, sets: 3, target: exercises[exercise].unit === "seconds" ? 30 : 8, rest: 0 }];
}

export function nextStep(draft: Draft) {
  let index = draft.sets.length;
  for (const step of stepsFor(draft)) {
    if (index < step.sets) return { step, number: index + 1 };
    index -= step.sets;
  }
  return null;
}

function numeric(input: string): number {
  return /^\d+(?:[.,]\d+)?$/.test(input.trim()) ? Number(input.trim().replace(",", ".")) : NaN;
}

export function makeSet(exercise: ExerciseId, count: string, kg: string, rir: string): WorkoutSet | null {
  const values = { exercise, count: numeric(count), kg: kg.trim() ? numeric(kg) : null, rir: rir.trim() ? numeric(rir) : null };
  return workoutSet.safeParse(values).success ? values : null;
}

export function progression(history: readonly Workout[], step: ProgramStep) {
  const previous = [...history].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map(workout => workout.sets.filter(set => set.exercise === step.exercise)).find(sets => sets.length);
  if (!previous) return null;
  const last = previous[previous.length - 1]!;
  const targetMet = previous.length >= step.sets && previous.every(set => set.count >= step.target && set.kg === last.kg);
  const comfortable = previous.every(set => set.rir === null || set.rir >= 2);
  const addLoad = last.kg !== null && last.kg > 0 && targetMet && comfortable && exercises[step.exercise].unit === "reps";
  return { last, addLoad };
}
