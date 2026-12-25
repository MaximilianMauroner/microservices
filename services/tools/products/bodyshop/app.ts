import { z } from "zod";
import { principalSeesProduct } from "../../platform/access/product-access.js";
import type { KitchenStore } from "../kitchen/repository.js";
import { foodLibraryAction } from "./food-library.js";
import { applyFoodLibraryAction } from "./food-library-service.js";
import { asAppProduct, type AppTokenResolver, taggedJson } from "../../platform/app-api.js";
import { readBoundedBody, RequestBodyTooLargeError } from "../../platform/request-body.js";
import { weeklyCheckIn } from "./coaching.js";
import { bodyshopAction, supportsCommandReceipt } from "./actions.js";
import { addDays, BodyshopError, MEALS, parseDay, type FoodEntry } from "./domain.js";
import type { BodyshopScope, BodyshopStore } from "./repository.js";
import { applyAction, appDay, appHistory, WorkoutConflict } from "./service.js";
import { dayStatus } from "./model/day.js";
import { runModel } from "./model/engine.js";
import type { BodyshopAppSnapshot } from "./snapshot.js";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_ACTION_BYTES = 64 * 1024;

const TREND_DAYS = 181;

export function mealFrequency(entries: readonly FoodEntry[], today: string) {
  const cutoff = addDays(today, -13);
  const counts = new Map(MEALS.map((meal) => [meal, new Map<string, number>()]));
  for (const entry of entries) {
    if (entry.day > today) continue;
    const scores = counts.get(entry.meal)!;
    const key = entry.foodKey ?? `name:${entry.food.trim().toLowerCase()}`;
    scores.set(key, (scores.get(key) ?? 0) + (entry.day >= cutoff ? 2 : 1));
  }
  return Object.fromEntries([...counts].map(([meal, scores]) => [meal, [...scores].map(([key, score]) => ({ key, score }))]));
}

/** Page by complete training days, so a busy day never splits the weekly totals. */
async function workoutPage(scope: BodyshopScope, to: string) {
  const rows = await scope.list("workout", { to, latestDays: 21 });
  const days = [...new Set(rows.map(row => row.day))].sort().reverse();
  const oldest = days[19];
  if (!oldest || !days[20]) return { workouts: rows };
  return { workouts: rows.filter(row => row.day >= oldest), olderWorkoutsThrough: days[20] };
}

async function snapshot(store: BodyshopStore, subject: string, day: string | undefined): Promise<BodyshopAppSnapshot> {
  const scope = store.owner(subject);
  const { panel, data: modelData } = await appHistory(scope, day);
  const { days, weights, checkIns, settings } = modelData;
  const { today } = panel;
  const training = await workoutPage(scope, today);
  const historyFrom = addDays(today, -179);
  const history = weights.filter((row) => row.day >= historyFrom && row.day <= today);
  const from = addDays(today, 1 - TREND_DAYS);
  const summaries = new Map(days.map((row) => [row.day, row]));
  const checks = new Map(checkIns.map((row) => [row.day, row]));
  const trendDays = [...new Set([...summaries.keys(), ...checks.keys()])].filter((day) => day >= from && day <= today).sort();
  const trends = trendDays.map((day) => {
    const summary = summaries.get(day);
    const checkIn = checks.get(day);
    return {
      day,
      status: summary?.status ?? dayStatus([], checkIn).status,
      kcal: summary?.entries ? summary.kcal : null,
      protein: summary?.entries ? summary.protein : null,
      carbs: summary?.entries ? summary.carbs : null,
      fat: summary?.entries ? summary.fat : null,
      fiber: summary?.entries ? summary.fiber : null,
      steps: checkIn?.steps ?? null,
      sleep: checkIn?.sleep ?? null,
    };
  });
  const { summary } = runModel({ days, weights, checkIns, settings, asOf: today });
  const { state, closedThrough, lastAccepted, tdeeLow, tdeeMid, tdeeHigh, recentIntake, recentCompleteDays, balanceMid } = summary;
  return {
    ...panel,
    dayStartHour: settings.dayStartHour,
    history, trends, ...training,
    coaching: weeklyCheckIn(modelData.coachingPlan, summary, settings),
    mealFrequency: mealFrequency(modelData.entries, today),
    energy: { state, closedThrough, lastAccepted, tdeeLow, tdeeMid, tdeeHigh, recentIntake, recentCompleteDays, balanceMid },
  };
}

function failure(error: unknown): Response {
  if (error instanceof WorkoutConflict) {
    return Response.json({ error: error.code, message: error.message, currentWorkout: error.current }, { status: 409, headers: NO_STORE });
  }
  if (error instanceof BodyshopError) {
    const status = error.code === "not_found" ? 404 : error.code === "conflict" ? 409 : error.code === "too_large" ? 413 : 400;
    return Response.json({ error: error.code, message: error.message }, { status, headers: NO_STORE });
  }
  throw error;
}

/** `GET /api/bodyshop/app/today?day=`: the day, today when no day is given. */
export function handleBodyshopToday(request: Request, resolveAppToken: AppTokenResolver, store: BodyshopStore): Promise<Response> {
  return asAppProduct(request, resolveAppToken, "bodyshop", async (who) => {
    try {
      const params = new URL(request.url).searchParams;
      const day = params.has("day") ? parseDay(params.get("day")!) : undefined;
      if (params.get("view") === "batchEntries") {
        const kitchenId = params.get("kitchenId");
        const batchId = params.get("batchId");
        if (!kitchenId || !batchId) throw new BodyshopError("Select a kitchen and batch.");
        const entries = (await store.owner(who.subject).native("entry"))
          .filter(row => row.batch?.kitchenId === kitchenId && row.batch.id === batchId);
        return Response.json({ total: entries.length, grams: entries.filter(row => row.unit === "g").length }, { headers: NO_STORE });
      }
      if (params.get("view") === "workouts" && day) {
        return Response.json(await workoutPage(store.owner(who.subject), day), { headers: NO_STORE });
      }
      if (params.get("view") === "day") return Response.json(await appDay(store.owner(who.subject), day), { headers: NO_STORE });
      return taggedJson(request, await snapshot(store, who.subject, day));
    } catch (error) {
      return failure(error);
    }
  });
}

/**
 * `POST /api/bodyshop/app/actions` with `{ action, day? }`: runs one change and answers with the day after it.
 * A food log, saved food or correction with clientActionId returns only its durable receipt, including on replay.
 */
export function handleBodyshopActions(request: Request, resolveAppToken: AppTokenResolver, store: BodyshopStore, kitchen?: KitchenStore): Promise<Response> {
  return asAppProduct(request, resolveAppToken, "bodyshop", async (who) => {
    let body: unknown;
    try {
      const bytes = await readBoundedBody(request, MAX_ACTION_BYTES);
      body = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return Response.json({ error: "request_too_large" }, { status: 413, headers: NO_STORE });
    }
    const record = body && typeof body === "object" ? body as { action?: unknown; day?: unknown; clientActionId?: unknown } : {};
    const action = bodyshopAction.safeParse(record.action);
    try {
      const day = typeof record.day === "string" ? parseDay(record.day) : undefined;
      if (record.clientActionId !== undefined) {
        const id = z.string().uuid().safeParse(record.clientActionId);
        if (!id.success || !action.success || !supportsCommandReceipt(action.data.type)) {
          return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
        }
        const result = await store.applyOnce(who.subject, id.data.toLowerCase(), action.data, (scope) => applyAction(scope, action.data));
        return Response.json({ result }, { headers: NO_STORE });
      }
      let result;
      if (action.success) {
        result = await applyAction(store.owner(who.subject), action.data);
      } else {
        const library = foodLibraryAction.safeParse(record.action);
        if (!library.success) return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
        if (!kitchen || !principalSeesProduct(who, "kitchen")) return Response.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
        result = await applyFoodLibraryAction(store, kitchen, who, library.data);
      }
      return Response.json({ result, snapshot: await snapshot(store, who.subject, day) }, { headers: NO_STORE });
    } catch (error) {
      return failure(error);
    }
  });
}
