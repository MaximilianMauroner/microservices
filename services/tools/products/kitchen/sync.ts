import type { BodyshopStore } from "../bodyshop/repository.js";
import { principalSeesProduct } from "../../platform/access/product-access.js";
import type { PlatformPrincipal } from "#security";
import { asAppProduct, type AppTokenResolver } from "../../platform/app-api.js";
import { MAX_ACTION_BYTES, addDays, type Ingredient, type Kitchen, type Leftover, type PlanEntry, type Recipe, type StockItem, type StoredExtra, today, weekStart } from "./domain.js";
import { applyAppActions, appActionBatch } from "./actions.js";
import type { KitchenCatalog } from "./catalog.js";
import type { KitchenStore } from "./repository.js";
import { readBoundedBody, RequestBodyTooLargeError } from "../../platform/request-body.js";

/** The app keeps this many past weeks of the plan offline. Older weeks need a connection. */
export const SYNC_WEEKS_BACK = 4;

export type KitchenSnapshot = Readonly<{
  kitchen: Kitchen;
  ingredients: readonly Ingredient[];
  recipes: readonly Recipe[];
  plan: readonly PlanEntry[];
  stock: readonly StockItem[];
  leftovers: readonly Leftover[];
  /** Local projection only. A server refresh replaces these with authoritative stock. */
  stockUndo?: readonly string[];
  portionUndo?: readonly { id: string; token: string }[];
  extras: readonly StoredExtra[];
}>;

/** Everything the app shows, for every kitchen the person can open. The app replaces its copy with this. */
export type KitchenSync = Readonly<{ today: string; planFrom: string; kitchens: readonly KitchenSnapshot[] }>;

export async function kitchenSync(store: KitchenStore, who: PlatformPrincipal, now = new Date()): Promise<KitchenSync> {
  const day = today(now);
  const planFrom = addDays(weekStart(day), -7 * SYNC_WEEKS_BACK);
  const kitchens = await Promise.all((await store.list(who)).map(async (kitchen) => {
    const scope = await store.open(who, kitchen.id);
    const [ingredients, recipes, plan, stock, leftovers, extras] = await Promise.all([
      scope.ingredients(), scope.recipes(), scope.planFrom(planFrom), scope.stock(), scope.leftovers(), scope.storedExtras()
    ]);
    return { kitchen: scope.kitchen, ingredients, recipes, plan, stock, leftovers, extras };
  }));
  return { today: day, planFrom, kitchens };
}

export function handleKitchenSync(request: Request, resolveAppToken: AppTokenResolver, store: KitchenStore): Promise<Response> {
  return asAppProduct(request, resolveAppToken, "kitchen", async (who) => Response.json(await kitchenSync(store, who), { headers: { "Cache-Control": "no-store" } }));
}

export function handleKitchenCatalog(request: Request, resolveAppToken: AppTokenResolver, catalog: KitchenCatalog): Promise<Response> {
  return asAppProduct(request, resolveAppToken, "kitchen", async () => {
    const params = new URL(request.url).searchParams;
    const barcode = params.get("code");
    const products = barcode === null ? await catalog.search((params.get("q") ?? "").slice(0, 100)) : [await catalog.lookup(barcode)].filter((one) => one !== undefined);
    return Response.json({ products }, { headers: { "Cache-Control": "no-store" } });
  });
}

export function handleKitchenActions(request: Request, resolveAppToken: AppTokenResolver, store: KitchenStore, bodyshop?: BodyshopStore): Promise<Response> {
  return asAppProduct(request, resolveAppToken, "kitchen", async (who) => {
    let body: unknown;
    try {
      const bytes = await readBoundedBody(request, MAX_ACTION_BYTES);
      body = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return Response.json({ error: "request_too_large" }, { status: 413, headers: { "Cache-Control": "no-store" } });
    }
    const batch = appActionBatch.safeParse(body);
    if (!batch.success) return Response.json({ error: "invalid_request" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    return Response.json({ results: await applyAppActions(store, who, batch.data, new Date(),
      bodyshop && principalSeesProduct(who, "bodyshop") ? (tx) => bodyshop.owner(who.subject, tx) : undefined) }, { headers: { "Cache-Control": "no-store" } });
  });
}
