/** What the app shares with the Bodyshop server: the domain rules, the change schema, the app snapshot, and the daily weight. It has no server dependency. */
export * from "./domain.js";
export * from "./training-catalog.js";
export { workoutSession, workoutSet, type Workout, type WorkoutSet } from "./training.js";
export { bodyshopAction, supportsCommandReceipt, type BodyshopAction } from "./actions.js";
export type { BodyshopAppSnapshot, BodyshopEnergyEstimate, BodyshopTrendDay, WeeklyCheckIn } from "./snapshot.js";
export { dailyMeanWeights, type DailyWeight } from "./model/weight.js";
export { effectiveFiberRange } from "./model/day.js";
export type { HealthCheckIn, HealthFeed, NutritionChange, WeightChange } from "./health-contract.js";
export { coachingTargets } from "./model/targets.js";
export { templateRecipe, type FoodLibraryAction } from "./food-library.js";
