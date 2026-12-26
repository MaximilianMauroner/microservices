import { z } from "zod";
import { MAX_ACTION_COUNT, INGREDIENT_UNITS, KitchenError, STOCK_CHANGED, addDays, MEALS, weekStart } from "./domain.js";
import type { AppliedOutcome, KitchenScope, KitchenStore } from "./repository.js";
import { MEALS as DIARY_MEALS } from "../bodyshop/domain.js";
import type { BodyshopScope } from "../bodyshop/repository.js";
import type { TransactionSql } from "postgres";
import { saveBatchEntry, refreshBatchEntries } from "../bodyshop/batches.js";
import type { PlatformPrincipal } from "#security";

const id = z.string().max(64);
/** An ID the app chose for a new item, so its later offline changes can name the item. */
const createId = z.string().uuid().optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const amount = z.number().finite();
const nutrient = z.number().finite().nullable();
const lines = z.array(z.object({ ingredientId: id, amount, note: z.string().max(400) })).max(200);

const stockReceipt = { operationId: z.uuid().optional(), undoOf: z.uuid().optional() };
const productIdentity = z.object({ code: z.string().min(1).max(64), brand: z.string().max(200), quantity: z.string().max(100) });
export const scannedProduct = z.object({
  confirmedId: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200), unit: z.enum(["g", "ml"]),
  nutrition: z.object({ kcal: nutrient, protein: nutrient, carbs: nutrient, fat: nutrient, fiber: nutrient.optional() }),
  product: productIdentity.optional(),
});
const batchValue = z.number().nonnegative().finite().nullable();
const correctionFields = {
  id, revision: z.number().int().positive(), cookedGrams: z.number().positive().nullable(),
  perServing: z.object({ kcal: batchValue, protein: batchValue, carbs: batchValue, fat: batchValue, fiber: batchValue })
};

export const ingredientFields = {
  product: productIdentity.optional(),
  name: z.string().max(200),
  unit: z.enum(INGREDIENT_UNITS),
  section: z.string().max(100),
  otherGroups: z.array(z.string().max(100)).max(20).optional(),
  kcal: nutrient,
  protein: nutrient,
  carbs: nutrient,
  fat: nutrient,
  fiber: nutrient.optional(),
  notes: z.string().max(4_000)
};

export const recipeFields = {
  name: z.string().max(200),
  servings: z.number().int(),
  minutes: z.number().int().nullable(),
  instructions: z.string().max(40_000)
};

/** Every change a person can make inside one kitchen, from the web app or from MCP. */
export const kitchenAction = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ingredient.save"),
    id: id.optional(),
    createId,
    ...ingredientFields,
    oldPerNew: z.number().finite().positive().optional(),
    addToRecipes: z.array(z.object({ recipeId: id, amount })).max(200).optional()
  }),
  z.object({ type: z.literal("ingredient.scan"), createId: z.string().uuid(), scan: scannedProduct, stock: z.number().min(0.001).max(1_000_000).optional() }),
  z.object({ type: z.literal("ingredient.delete"), id }),
  z.object({
    type: z.literal("recipe.save"),
    id: id.optional(),
    createId,
    ...recipeFields,
    lines
  }),
  z.object({ type: z.literal("recipe.delete"), id }),
  z.object({ type: z.literal("recipe.copy"), id, toKitchenId: id }),
  z.object({ type: z.literal("plan.add"), createId, day, meal: z.enum(MEALS), recipeId: id, servings: z.number().int(), restore: z.object({ basisServings: z.number().int().min(1).max(100).optional(), cookedAt: z.string().datetime().nullable(), lines: lines.optional() }).optional() }),
  z.object({ type: z.literal("plan.update"), id, day, meal: z.enum(MEALS), servings: z.number().int() }),
  z.object({ type: z.literal("plan.remove"), id }),
  z.object({ type: z.literal("plan.customize"), id, lines: lines.refine(rows => rows.every(row => row.note.length <= 200), "Use up to 200 characters per note.") }),
  z.object({ type: z.literal("plan.reset"), id }),
  z.object({ type: z.literal("plan.uncook"), id, batchId: id }),
  z.object({ type: z.literal("plan.cook"), id, cookedGrams: z.number().positive().optional(), leftover: z.object({ servings: amount.optional(), useBy: day, createId }).optional() }),
  z.object({ type: z.literal("stock.set"), ...stockReceipt, ingredientId: id, amount, expected: z.object({ amount, unit: z.enum(INGREDIENT_UNITS) }).optional() }),
  z.object({ type: z.literal("stock.subtract"), ...stockReceipt, ingredientId: id, amount: z.number().positive(), unit: z.enum(INGREDIENT_UNITS) }),
  z.object({ type: z.literal("stock.add"), ...stockReceipt, ingredientId: id, amount, unit: z.enum(INGREDIENT_UNITS).optional() }),
  z.object({ type: z.literal("leftover.add"), createId, name: z.string().max(200), servings: amount, useBy: day, kcal: batchValue.optional() }),
  z.object({ type: z.literal("batch.correct"), ...correctionFields }),
  z.object({ type: z.literal("leftover.eat"), id, undoId: createId, servings: amount }),
  z.object({ type: z.literal("leftover.remove"), id, undoId: createId }),
  z.object({ type: z.literal("leftover.restore"), id, undoId: z.uuid(), revision: z.number().int().positive() }),
  z.object({ type: z.literal("extra.add"), createId, name: z.string().max(200), everyWeek: z.boolean().optional(), boughtWeek: day.nullable().optional(), boughtWeeks: z.array(day).optional() }),
  z.object({ type: z.literal("extra.mark"), id, week: day, bought: z.boolean() }),
  z.object({ type: z.literal("extra.remove"), id }),
  z.object({ type: z.literal("groups.set"), groups: z.array(z.string().max(100)).max(100) })
]);

export const nativeKitchenAction = z.discriminatedUnion("type", [
  ...kitchenAction.options,
  z.object({ type: z.literal("batch.log"), id, revision: z.number().int().positive(), amount: z.number().positive(), unit: z.enum(["g", "portion"]),
    range: z.number().min(0).max(5).nullable().optional(), notes: z.string().max(2000).optional(),
    day, meal: z.enum(DIARY_MEALS), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable() }),
  z.object({ type: z.literal("batch.correctDiary"), ...correctionFields }),
]);
export type NativeKitchenAction = z.infer<typeof nativeKitchenAction>;

export type KitchenAction = z.infer<typeof kitchenAction>;

export const kitchenAdminAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("kitchen.create"), name: z.string().max(200) }),
  z.object({ type: z.literal("kitchen.rename"), kitchenId: id, name: z.string().max(200) }),
  z.object({ type: z.literal("kitchen.remove"), kitchenId: id }),
  z.object({ type: z.literal("kitchen.move"), kitchenId: id, personId: id, leave: z.boolean() }),
  z.object({ type: z.literal("kitchen.restore"), kitchenId: id }),
  z.object({ type: z.literal("member.add"), kitchenId: id, personId: id }),
  z.object({ type: z.literal("member.remove"), kitchenId: id, personId: id })
]);

export type KitchenAdminAction = z.infer<typeof kitchenAdminAction>;

export const kitchenPersonalAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("kitchen.mcp"), kitchenId: id, enabled: z.boolean() }),
  z.object({ type: z.literal("kitchen.leave"), kitchenId: id }),
]);
export type KitchenPersonalAction = z.infer<typeof kitchenPersonalAction>;

export function applyKitchenPersonalAction(store: KitchenStore, who: Who, action: KitchenPersonalAction): Promise<void> {
  return action.type === "kitchen.mcp"
    ? store.setMcpEnabled(who, action.kitchenId, action.enabled)
    : store.leave(who, action.kitchenId);
}

type Who = Pick<PlatformPrincipal, "role" | "subject">;

export async function applyKitchenAction(store: KitchenStore, who: Who, kitchenId: string, action: KitchenAction): Promise<unknown> {
  if (action.type === "recipe.copy") return store.copyRecipe(who, kitchenId, action.id, action.toKitchenId);
  if ((action.type === "stock.add" || action.type === "stock.subtract" || action.type === "stock.set") && action.operationId) {
    await store.forgetOldAppliedActions(who);
    const fingerprint = JSON.stringify(["web", kitchenId, action.type, action.ingredientId, action.amount,
      ...(action.type === "stock.set" ? [action.expected?.unit, action.expected?.amount, action.undoOf] : [action.unit])]);
    const result = await store.applyOnce(who, action.operationId, kitchenId, async (kitchen, tx) => {
      if (action.type === "stock.set" && action.undoOf) await requireLastStockChange(tx, who, kitchenId, action.ingredientId, action.undoOf);
      return apply(kitchen, action);
    }, fingerprint);
    if (result.status === "rejected") throw new KitchenError(result.message, "conflict");
    return result;
  }
  return apply(await store.open(who, kitchenId), action);
}

/**
 * Refuses an Undo unless the change it takes back is still the last one to this stock. Equal amounts do not show that:
 * someone can add stock and use it up again. A change and its receipt share one transaction, so they have the same time.
 */
async function requireLastStockChange(tx: TransactionSql, who: Who, kitchenId: string, ingredientId: string, operationId: string): Promise<void> {
  const [last] = await tx`select 1 from tools.kitchen_stock s join tools.kitchen_applied_actions done on done.applied_at = s.updated_at
    where s.kitchen_id = ${kitchenId} and s.ingredient_id = ${ingredientId}
      and done.subject = ${who.subject} and done.client_action_id = ${operationId} and done.outcome->>'status' = 'applied'
    for update of s`;
  if (!last) throw new KitchenError(STOCK_CHANGED, "conflict");
}

function apply(kitchen: KitchenScope, action: Exclude<KitchenAction, { type: "recipe.copy" }>): Promise<unknown> {
  switch (action.type) {
    case "ingredient.save": {
      const { id: ingredientId, createId: newId, kcal, protein, carbs, fat, fiber, oldPerNew, addToRecipes, ...rest } = action;
      return kitchen.saveIngredient(ingredientId, { ...rest, nutrition: { kcal, protein, carbs, fat, fiber } }, { oldPerNew, addToRecipes, newId });
    }
    case "ingredient.scan": return kitchen.scanIngredient(action.scan, action.createId, action.stock);
    case "ingredient.delete": return kitchen.deleteIngredient(action.id);
    case "recipe.save": return kitchen.saveRecipe(action.id, action, action.createId);
    case "recipe.delete": return kitchen.deleteRecipe(action.id);
    case "plan.add": return kitchen.plan({ ...action, newId: action.createId });
    case "plan.update": return kitchen.updatePlan(action.id, action);
    case "plan.remove": return kitchen.removePlan(action.id);
    case "plan.customize": return kitchen.customizePlan(action.id, action.lines);
    case "plan.reset": return kitchen.resetPlan(action.id);
    case "plan.uncook": return kitchen.uncook(action.id, action.batchId);
    case "plan.cook": return kitchen.cook(action.id, action.leftover && { servings: action.leftover.servings, useBy: action.leftover.useBy, newId: action.leftover.createId }, action.cookedGrams);
    case "stock.set": return kitchen.setStock(action.ingredientId, action.amount, action.expected);
    case "stock.subtract": return kitchen.subtractStock(action.ingredientId, action.amount, action.unit);
    case "stock.add": return kitchen.addStock(action.ingredientId, action.amount, action.unit);
    case "leftover.add": return kitchen.addLeftover({ ...action, newId: action.createId });
    case "batch.correct": return kitchen.correctBatch(action.id, action);
    case "leftover.eat": return kitchen.eatLeftover(action.id, action.servings, action.undoId);
    case "leftover.restore": return kitchen.restoreLeftover(action.id, action.undoId, action.revision);
    case "leftover.remove": return kitchen.removeLeftover(action.id, action.undoId);
    case "extra.add": return kitchen.addExtra(action.name, action.everyWeek, action.createId, action.boughtWeek, action.boughtWeeks);
    case "extra.mark": return kitchen.markExtra(action.id, weekStart(action.week), action.bought);
    case "extra.remove": return kitchen.removeExtra(action.id);
    case "groups.set": return kitchen.setGroups(action.groups);
  }
}

/** One change the app queued offline. `action` is parsed one by one, so one bad change cannot block the rest. */
export const appActionBatch = z.object({
  actions: z.array(z.object({ clientActionId: z.string().uuid(), kitchenId: id, queuedAt: z.string().datetime({ offset: true }), action: z.unknown() })).max(MAX_ACTION_COUNT)
});

/**
 * The server keeps the answer to each app change for 30 days. A change queued earlier than this could be one whose
 * answer is already forgotten, so it is refused rather than applied twice. A queue time in the future is refused too,
 * because a phone clock that runs ahead would make an old change look new. The days between allow for a small clock error.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_QUEUE_AGE_MS = 28 * DAY_MS;
const MAX_CLOCK_AHEAD_MS = DAY_MS;

export type AppActionResult = Readonly<{ clientActionId: string } & AppliedOutcome>;

/** Applies the app's queued changes in order. Each change applies at most once, also when the app sends the batch again. */
export async function applyAppActions(store: KitchenStore, who: Who, batch: z.infer<typeof appActionBatch>, now = new Date(), diary?: (tx: TransactionSql) => BodyshopScope): Promise<AppActionResult[]> {
  await store.forgetOldAppliedActions(who);
  const results: AppActionResult[] = [];
  for (const { clientActionId, kitchenId, queuedAt, action: raw } of batch.actions) {
    const parsed = nativeKitchenAction.safeParse(raw);
    const age = now.getTime() - Date.parse(queuedAt);
    const stock = parsed.success && ("operationId" in parsed.data || "undoOf" in parsed.data) ? parsed.data : undefined;
    const identity = stock && [kitchenId, stock.ingredientId, stock.type === "stock.set" ? stock.expected?.unit : stock.unit];
    const receipt = stock?.operationId ? JSON.stringify([...identity!, stock.type, stock.amount,
      stock.type === "stock.set" ? stock.expected?.amount : null]) : undefined;
    const outcome: AppliedOutcome = !parsed.success
      ? { status: "rejected", message: "The app sent a change that the server does not understand. Update the app." }
      : parsed.data.type === "recipe.copy"
        ? { status: "rejected", message: "Copy recipes to another kitchen on the web." }
        : await store.applyOnce(who, clientActionId, kitchenId, async (kitchen, tx) => {
          if (age > MAX_QUEUE_AGE_MS) throw new KitchenError("This change waited on the phone for more than four weeks. Make it again if you still need it.");
          if (age < -MAX_CLOCK_AHEAD_MS) throw new KitchenError("The phone's date is wrong. Correct it, then make this change again.");
          const action = parsed.data;
          if (stock?.operationId && (stock.operationId !== clientActionId || stock.undoOf)) throw new KitchenError("Invalid stock operation.");
          if (stock?.undoOf) {
            // Consume the original receipt in the same transaction as the inverse, even across separate uploads.
            const original = stock.type === "stock.set" ? "stock.set" : stock.type === "stock.add" ? "stock.subtract" : "stock.add";
            const expected = JSON.stringify([...identity!, original, stock.type === "stock.set" ? stock.expected?.amount : stock.amount,
              stock.type === "stock.set" ? stock.amount : null]);
            const [receipt] = await tx`update tools.kitchen_applied_actions
              set outcome = outcome || '{"undone":true}'::jsonb
              where subject = ${who.subject} and client_action_id = ${stock.undoOf}
                and outcome->>'status' = 'applied' and outcome->>'fingerprint' = ${expected}
                and not (outcome ? 'undone') returning subject`;
            if (!receipt) throw new KitchenError("The original stock change was not applied or was already undone.", "conflict");
          }
          if (action.type === "batch.log" || action.type === "batch.correctDiary") {
            if (!diary) throw new KitchenError("Bodyshop access is required.", "forbidden");
            const owner = diary(tx);
            if (action.type === "batch.log") {
              const batch = await kitchen.takePortion(action.id, action.amount, action.unit, action.revision);
              await saveBatchEntry(owner, kitchenId, batch, action, now);
            } else {
              const batch = await kitchen.correctBatch(action.id, action);
              await refreshBatchEntries(owner, kitchenId, batch, now);
            }
            return;
          }
          if (action.type === "plan.cook" && !action.leftover) return apply(kitchen, { ...action, leftover: { useBy: addDays(queuedAt.slice(0, 10), 3) } });
          if (action.type !== "recipe.copy") return apply(kitchen, action);
        }, receipt);
    results.push({ clientActionId, ...outcome });
  }
  return results;
}

export async function applyKitchenAdminAction(store: KitchenStore, who: Who, action: KitchenAdminAction): Promise<unknown> {
  const admin = store.admin(who);
  switch (action.type) {
    case "kitchen.create": return admin.create(action.name);
    case "kitchen.rename": return admin.rename(action.kitchenId, action.name);
    case "kitchen.remove": return admin.remove(action.kitchenId);
    case "kitchen.move": return admin.move(action.kitchenId, action.personId, action.leave);
    case "kitchen.restore": return admin.restore(action.kitchenId);
    case "member.add": return admin.addMember(action.kitchenId, action.personId);
    case "member.remove": return admin.removeMember(action.kitchenId, action.personId);
  }
}
