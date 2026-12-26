import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { type Sql, type TransactionSql } from "postgres";
import type { PlatformPrincipal } from "#security";
import {
  addDays, cookedBatch, correctedLeftover, eatenPortion, manualBatch, takenPortion, today,
  type BatchCorrection, type BatchFacts,
  type ExtraItem,
  type Ingredient,
  type IngredientInput,
  type IngredientUnit,
  type ScannedIngredient,
  matchScannedIngredient, scannedInput,
  type Kitchen,
  KitchenError,
  type Leftover,
  type Meal,
  type PlanEntry,
  type Recipe,
  type RecipeInput,
  type RecipeLineInput,
  type RecipeUse,
  type ShoppingLine,
  type StockItem, type StockTaken,
  type StoredExtra,
  editedFiber,
  ingredientGroups,
  parseIngredientInput,
  parseLines,
  parseDay,
  parseGroups,
  cookedRemaining, parseLeftoverServings,
  parseMeal,
  parseRecipeInput,
  parseRecipeUses,
  parseServings,
  parseStockAmount,
  requiredName,
  scaledLines,
  shoppingList,
  UNSORTED_SECTION
} from "./domain.js";

type Db = Sql | TransactionSql;
type Who = Pick<PlatformPrincipal, "role" | "subject">;

export type KitchenWeek = Readonly<{ start: string; entries: readonly PlanEntry[] }>;
export type KitchenShopping = Readonly<{ start: string; lines: readonly ShoppingLine[]; extras: readonly ExtraItem[] }>;
export type KitchenPerson = Readonly<{ id: string; email: string }>;
export type AppliedOutcome = Readonly<{ status: "applied"; id?: string } | { status: "rejected"; message: string }>;

export interface KitchenStore {
  /** Kitchens the person can open: every kitchen for the admin, their own kitchens for a member. */
  list(who: Who, options?: { includeHidden?: boolean }): Promise<readonly Kitchen[]>;
  /** Opens one kitchen, or fails with not_found when the person may not open it. */
  open(who: Who, kitchenId: string): Promise<KitchenScope>;
  setMcpEnabled(who: Who, kitchenId: string, enabled: boolean): Promise<void>;
  leave(who: Who, kitchenId: string): Promise<void>;
  /** Admin-only kitchen management. */
  admin(who: Who): KitchenAdmin;
  /** Copies a recipe and the ingredients it uses into another kitchen the person can open. */
  copyRecipe(who: Who, fromKitchenId: string, recipeId: string, toKitchenId: string): Promise<Recipe>;
  /**
   * Runs one change from the app at most once for this person and client action ID. A repeat returns the first outcome.
   * The change and its record commit together. A rejected change leaves no data change.
   */
  applyOnce(who: Who, clientActionId: string, kitchenId: string, work: (kitchen: KitchenScope, transaction: TransactionSql) => Promise<unknown>, fingerprint?: string): Promise<AppliedOutcome>;
  /** Forgets app changes older than 30 days. The app never resends a change that old. */
  forgetOldAppliedActions(who: Who): Promise<void>;
  readiness(): Promise<void>;
  close(): Promise<void>;
}

export interface KitchenAdmin {
  create(name: string): Promise<Kitchen>;
  rename(kitchenId: string, name: string): Promise<Kitchen>;
  move(kitchenId: string, personId: string, leave: boolean): Promise<void>;
  restore(kitchenId: string): Promise<void>;
  remove(kitchenId: string): Promise<void>;
  /** Adds an invited person and grants them Kitchen, so the kitchen opens for them at once. */
  addMember(kitchenId: string, personId: string): Promise<Kitchen>;
  removeMember(kitchenId: string, personId: string): Promise<Kitchen>;
  people(): Promise<readonly KitchenPerson[]>;
}

export interface KitchenScope {
  readonly kitchen: Kitchen;
  /** Sets the order of the ingredient groups. */
  setGroups(groups: readonly string[]): Promise<void>;
  scanIngredient(scan: ScannedIngredient, createId: string, stock?: number): Promise<Ingredient>;
  ingredients(): Promise<readonly Ingredient[]>;
  /**
   * Creates or changes an ingredient. To change the unit of an ingredient that recipes or stock use, give
   * `oldPerNew`, how much of the old unit one new unit holds. Those amounts then change to the new unit.
   * `addToRecipes` puts the ingredient at the end of each of those recipes, with its amount in the saved unit.
   */
  saveIngredient(id: string | undefined, input: IngredientInput, options?: { oldPerNew?: number; addToRecipes?: readonly RecipeUse[]; newId?: string }): Promise<Ingredient>;
  /** Finds an ingredient by name, ignoring case, or creates it with the given unit. */
  ingredientNamed(name: string, unit: IngredientUnit): Promise<Ingredient>;
  deleteIngredient(id: string): Promise<void>;
  recipes(): Promise<readonly Recipe[]>;
  recipe(id: string): Promise<Recipe>;
  saveRecipe(id: string | undefined, input: RecipeInput, newId?: string): Promise<Recipe>;
  deleteRecipe(id: string): Promise<void>;
  week(start: string): Promise<KitchenWeek>;
  /** Every planned meal on this day or later. */
  planFrom(day: string): Promise<readonly PlanEntry[]>;
  plan(input: { day: string; meal: Meal; recipeId: string; servings: number; newId?: string; restore?: { basisServings?: number; cookedAt: string | null; lines?: readonly RecipeLineInput[] } }): Promise<PlanEntry>;
  updatePlan(id: string, input: { day: string; meal: Meal; servings: number }): Promise<PlanEntry>;
  removePlan(id: string): Promise<void>;
  /**
   * Gives one planned meal its own ingredients, for its current servings. The recipe stays as it is.
   * The shopping list and cooking then use these lines.
   */
  customizePlan(id: string, lines: readonly RecipeLineInput[]): Promise<PlanEntry>;
  /** Lets a planned meal use its recipe's ingredients again. */
  resetPlan(id: string): Promise<PlanEntry>;
  /** Marks a meal as cooked, takes its ingredients out of stock, and keeps any leftover servings. */
  cook(id: string, leftover: { servings?: number; useBy: string; newId?: string } | undefined, cookedGrams?: number): Promise<void>;
  uncook(id: string, batchId: string): Promise<void>;
  stock(): Promise<readonly StockItem[]>;
  setStock(ingredientId: string, amount: number, expected?: { amount: number; unit: IngredientUnit }): Promise<void>;
  /** Undo a purchase only while the unit and available stock still permit it. */
  subtractStock(ingredientId: string, amount: number, unit: string): Promise<void>;
  addStock(ingredientId: string, amount: number, unit?: IngredientUnit): Promise<void>;
  leftovers(): Promise<readonly Leftover[]>;
  correctBatch(id: string, correction: BatchCorrection): Promise<Leftover & { batch: BatchFacts }>;
  takePortion(id: string, amount: number, unit: "g" | "portion", revision: number): Promise<Leftover & { batch: BatchFacts }>;
  addLeftover(input: { name: string; servings: number; useBy: string; newId?: string; kcal?: number | null }): Promise<Leftover>;
  /** Eats some servings of a leftover. The leftover goes away when none remain. */
  eatLeftover(id: string, servings: number, undoId?: string): Promise<void>;
  restoreLeftover(id: string, undoId: string, revision: number): Promise<void>;
  removeLeftover(id: string, undoId?: string): Promise<void>;
  shopping(start: string): Promise<KitchenShopping>;
  /** Extra items with the week each every-week item is bought for, so a client can show any week. */
  storedExtras(): Promise<readonly StoredExtra[]>;
  addExtra(name: string, everyWeek?: boolean, newId?: string, boughtWeek?: string | null, boughtWeeks?: readonly string[]): Promise<ExtraItem>;
  /** Marks an every-week item as bought, or not bought, for the week that starts on `week`. */
  markExtra(id: string, week: string, bought: boolean): Promise<void>;
  removeExtra(id: string): Promise<void>;
}

type IngredientRow = { id: string; name: string; unit: IngredientUnit; section: string; other_groups: string[]; kcal: number | null; protein: number | null; carbs: number | null; fat: number | null; fiber: number | null; product: Ingredient["product"] | null; notes: string; recipe_count: number };
type RecipeRow = { id: string; name: string; servings: number; minutes: number | null; instructions: string; updated_at: Date };
type LineRow = { recipe_id: string; ingredient_id: string; ingredient: string; unit: IngredientUnit; amount: number; note: string };
type PlanRow = { id: string; day: string; meal: Meal; recipe_id: string; recipe: string; servings: number; custom_servings: number | null; cooked_at: string | null };
type PlanLineRow = { entry_id: string; ingredient_id: string; ingredient: string; unit: IngredientUnit; amount: number; note: string; base: number; servings: number };

export function createPostgresKitchenStore(databaseUrl: string, options: { readOnly?: boolean } = {}): KitchenStore {
  return kitchenStore(connectPostgres(databaseUrl, { max: 3, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }));
}

export function kitchenStore(sql: Sql): KitchenStore {
  async function kitchensWhere(db: Db, who: Who, filter: postgres.PendingQuery<postgres.Row[]>): Promise<Kitchen[]> {
    const rows = await db<{ id: string; name: string; mcp_enabled: boolean; hidden: boolean; groups: string[]; members: { personId: string; email: string }[] }[]>`
      select k.id, k.name, k.groups,
        coalesce((select s.mcp_enabled from tools.kitchen_person_settings s where s.kitchen_id = k.id and s.subject = ${who.subject}), false) mcp_enabled,
        coalesce((select s.hidden from tools.kitchen_person_settings s where s.kitchen_id = k.id and s.subject = ${who.subject}), false) hidden,
        coalesce(json_agg(json_build_object('personId', p.id, 'email', p.email) order by p.email) filter (where p.id is not null), '[]') members
      from tools.kitchens k
      left join tools.kitchen_members m on m.kitchen_id = k.id
      left join tools.people p on p.id = m.person_id
      where ${filter}
      group by k.id order by lower(k.name), k.created_at, k.id`;
    return rows.map((row) => ({ id: row.id, name: row.name, mcpEnabled: row.mcp_enabled, hidden: row.hidden, members: row.members, groups: row.groups }));
  }

  function visibleTo(who: Who) {
    return who.role === "admin"
      ? sql`true`
      : sql`k.id in (select m.kitchen_id from tools.kitchen_members m join tools.people p on p.id = m.person_id where p.google_subject = ${who.subject})`;
  }

  async function openKitchen(who: Who, kitchenId: string, db: Db = sql): Promise<Kitchen> {
    if (!isUuid(kitchenId)) throw new KitchenError("This kitchen does not exist.", "not_found");
    const [kitchen] = await kitchensWhere(db, who, sql`k.id = ${kitchenId} and ${visibleTo(who)}`);
    if (!kitchen) throw new KitchenError("This kitchen does not exist.", "not_found");
    return kitchen;
  }

  return {
    async list(who, options = {}) {
      const all = await kitchensWhere(sql, who, visibleTo(who));
      return options.includeHidden && who.role === "admin" ? all : all.filter((one) => !one.hidden);
    },
    async setMcpEnabled(who, kitchenId, enabled) {
      await openKitchen(who, kitchenId);
      await sql.begin(async (tx) => {
        await tx`select id from tools.kitchens where id = ${kitchenId} for update`;
        const kitchen = await openKitchen(who, kitchenId, tx);
        if (kitchen.hidden) throw new KitchenError("Return this kitchen to your list before enabling MCP access.", "forbidden");
        await tx`insert into tools.kitchen_person_settings (kitchen_id, subject, mcp_enabled)
          values (${kitchenId}, ${who.subject}, ${enabled})
          on conflict (kitchen_id, subject) do update set mcp_enabled = excluded.mcp_enabled`;
      });
    },
    async leave(who, kitchenId) {
      await openKitchen(who, kitchenId);
      await sql.begin(async (tx) => {
        await tx`select id from tools.kitchens where id = ${kitchenId} for update`;
        await openKitchen(who, kitchenId, tx);
        const [other] = await tx`select m.person_id from tools.kitchen_members m join tools.people p on p.id = m.person_id
          where m.kitchen_id = ${kitchenId} and p.google_subject is distinct from ${who.subject} limit 1`;
        if (!other) throw new KitchenError("Add another person before leaving this kitchen.", "conflict");
        await leaveKitchen(tx, who, kitchenId);
      });
    },
    async open(who, kitchenId) {
      return scope(sql, await openKitchen(who, kitchenId));
    },
    admin(who) {
      if (who.role !== "admin") throw new KitchenError("Only the admin can manage kitchens.", "forbidden");
      const one = async (kitchenId: string) => {
        const [kitchen] = await kitchensWhere(sql, who, sql`k.id = ${kitchenId}`);
        if (!kitchen) throw new KitchenError("This kitchen does not exist.", "not_found");
        return kitchen;
      };
      return {
        async create(name) {
          const id = randomUUID();
          await sql`insert into tools.kitchens (id, name, created_at) values (${id}, ${requiredName(name, "kitchen")}, now())`;
          return one(id);
        },
        async rename(kitchenId, name) {
          await one(kitchenId);
          await sql`update tools.kitchens set name = ${requiredName(name, "kitchen")} where id = ${kitchenId}`;
          return one(kitchenId);
        },
        async move(kitchenId, personId, leave) {
          await one(kitchenId);
          if (!isUuid(personId)) throw new KitchenError("This person is not invited.", "not_found");
          await sql.begin(async (tx) => {
            await tx`select id from tools.kitchens where id = ${kitchenId} for update`;
            const [person] = await tx<{ google_subject: string | null }[]>`select google_subject from tools.people where id = ${personId}`;
            if (!person) throw new KitchenError("This person is not invited.", "not_found");
            if (person.google_subject === who.subject) throw new KitchenError("Choose another person.");
            await tx`insert into tools.kitchen_members (kitchen_id, person_id, added_at) values (${kitchenId}, ${personId}, now()) on conflict do nothing`;
            await tx`update tools.kitchen_person_settings set hidden = false where kitchen_id = ${kitchenId} and subject in (select google_subject from tools.people where id = ${personId})`;
            await tx`insert into tools.product_grants (person_id, product_id, granted_at) values (${personId}, 'kitchen', now()) on conflict do nothing`;
            if (leave) await leaveKitchen(tx, who, kitchenId);
          });
        },
        async restore(kitchenId) {
          await one(kitchenId);
          await sql`update tools.kitchen_person_settings set hidden = false where kitchen_id = ${kitchenId} and subject = ${who.subject}`;
        },
        async remove(kitchenId) {
          await one(kitchenId);
          await sql`delete from tools.kitchens where id = ${kitchenId}`;
        },
        async addMember(kitchenId, personId) {
          await one(kitchenId);
          if (!isUuid(personId)) throw new KitchenError("This person is not invited.", "not_found");
          await sql.begin(async (tx) => {
            const [person] = await tx`select id from tools.people where id = ${personId}`;
            if (!person) throw new KitchenError("This person is not invited.", "not_found");
            await tx`insert into tools.kitchen_members (kitchen_id, person_id, added_at) values (${kitchenId}, ${personId}, now()) on conflict do nothing`;
            await tx`update tools.kitchen_person_settings set hidden = false where kitchen_id = ${kitchenId} and subject in (select google_subject from tools.people where id = ${personId})`;
            await tx`insert into tools.product_grants (person_id, product_id, granted_at) values (${personId}, 'kitchen', now()) on conflict do nothing`;
          });
          return one(kitchenId);
        },
        async removeMember(kitchenId, personId) {
          await one(kitchenId);
          if (isUuid(personId)) await sql.begin(async (tx) => {
            await tx`select id from tools.kitchens where id = ${kitchenId} for update`;
            await tx`delete from tools.kitchen_person_settings where kitchen_id = ${kitchenId} and subject in (select google_subject from tools.people where id = ${personId})`;
            await tx`delete from tools.kitchen_members where kitchen_id = ${kitchenId} and person_id = ${personId}`;
          });
          return one(kitchenId);
        },
        async people() {
          return sql<KitchenPerson[]>`select id, email from tools.people where google_subject is distinct from ${who.subject} order by email`;
        }
      };
    },
    async copyRecipe(who, fromKitchenId, recipeId, toKitchenId) {
      const from = scope(sql, await openKitchen(who, fromKitchenId));
      const target = await openKitchen(who, toKitchenId);
      if (target.id === from.kitchen.id) throw new KitchenError("Choose another kitchen.");
      const recipe = await from.recipe(recipeId);
      const ingredients = new Map((await from.ingredients()).map((ingredient) => [ingredient.id, ingredient]));
      return sql.begin(async (tx) => {
        const into = scope(tx, target);
        const lines = [];
        for (const line of recipe.lines) {
          const source = ingredients.get(line.ingredientId)!;
          const [existing] = await tx<{ id: string; unit: string }[]>`select id, unit from tools.kitchen_ingredients
            where kitchen_id = ${target.id} and lower(name) = lower(${source.name.trim()}) for share`;
          if (source.unit !== line.unit || (existing && existing.unit !== line.unit)) {
            throw new KitchenError(`Cannot copy ${source.name} with a different unit. Check the units in both kitchens.`, "conflict");
          }
          const id = existing?.id ?? (await into.saveIngredient(undefined, source)).id;
          lines.push({ ingredientId: id, amount: line.amount, note: line.note });
        }
        const name = await freeRecipeName(tx, target.id, recipe.name);
        return into.saveRecipe(undefined, { ...recipe, name, lines });
      });
    },
    async applyOnce(who, clientActionId, kitchenId, work, fingerprint) {
      const stored = async (db: Db): Promise<AppliedOutcome | undefined> => {
        const row = (await db<{ outcome: AppliedOutcome & { fingerprint?: string; undone?: boolean } }[]>`select outcome from tools.kitchen_applied_actions
          where subject = ${who.subject} and client_action_id = ${clientActionId}`)[0];
        if (!row) return undefined;
        const { fingerprint: previous, undone: _undone, ...result } = row.outcome;
        if (previous !== fingerprint) return { status: "rejected", message: "This request was already used. Check the original entry before saving again." };
        return result;
      };
      try {
        return await sql.begin(async (tx) => {
          const [claimed] = await tx`insert into tools.kitchen_applied_actions (subject, client_action_id, outcome, applied_at)
            values (${who.subject}, ${clientActionId}, ${tx.json({ status: "applied" })}, now()) on conflict do nothing returning subject`;
          if (!claimed) return (await stored(tx))!;
          const result = await work(scope(tx, await openKitchen(who, kitchenId, tx)), tx);
          const outcome: AppliedOutcome = result && typeof result === "object" && "id" in result ? { status: "applied", id: String(result.id) } : { status: "applied" };
          await tx`update tools.kitchen_applied_actions set outcome = ${tx.json({ ...outcome, fingerprint })} where subject = ${who.subject} and client_action_id = ${clientActionId}`;
          return outcome;
        });
      } catch (error) {
        const message = error instanceof KitchenError ? error.message : clashMessage(error);
        if (!message) throw error;
        const outcome: AppliedOutcome = { status: "rejected", message };
        await sql`insert into tools.kitchen_applied_actions (subject, client_action_id, outcome, applied_at)
          values (${who.subject}, ${clientActionId}, ${sql.json({ ...outcome, fingerprint })}, now()) on conflict do nothing`;
        return (await stored(sql)) ?? outcome;
      }
    },
    async forgetOldAppliedActions(who) {
      await sql`delete from tools.kitchen_applied_actions where subject = ${who.subject} and applied_at < now() - interval '30 days'`;
    },
    async readiness() {
      await sql`select 1 from tools.kitchen_extras limit 1`;
    },
    close: () => sql.end()
  };
}

async function leaveKitchen(sql: TransactionSql, who: Who, kitchenId: string) {
  await sql`delete from tools.kitchen_members where kitchen_id = ${kitchenId} and person_id in (select id from tools.people where google_subject = ${who.subject})`;
  await sql`insert into tools.kitchen_person_settings (kitchen_id, subject, hidden, mcp_enabled)
    values (${kitchenId}, ${who.subject}, true, false)
    on conflict (kitchen_id, subject) do update set hidden = true, mcp_enabled = false`;
}

function scope(sql: Db, kitchen: Kitchen): KitchenScope {
  const k = kitchen.id;
  const begin = <T>(work: (tx: TransactionSql) => Promise<T>): Promise<T> =>
    "begin" in sql ? (sql as Sql).begin(work) as Promise<T> : work(sql as TransactionSql);

  type BatchRow = { id: string; name: string; servings: number; use_by: string; batch: BatchFacts | null };
  function fromBatchRow(row: BatchRow) {
    return { id: row.id, name: row.name, servings: row.servings, useBy: row.use_by, batch: row.batch ?? manualBatch(row.servings) };
  }

  async function lockBatch(tx: Db, id: string) {
    const [row] = isUuid(id) ? await tx<BatchRow[]>`select id, name, servings, use_by::text, batch from tools.kitchen_leftovers
      where kitchen_id = ${k} and id = ${id} for update` : [];
    if (!row) throw new KitchenError("This batch does not exist.", "not_found");
    return fromBatchRow(row);
  }

  async function insertBatch(db: Db, item: Leftover & { batch: BatchFacts }) {
    await db`insert into tools.kitchen_leftovers (id, kitchen_id, name, servings, use_by, batch, created_at)
      values (${item.id}, ${k}, ${item.name}, ${item.servings}, ${item.useBy}, ${db.json(item.batch)}, now())`;
    return item;
  }

  async function ingredient(db: Db, id: string): Promise<Ingredient> {
    const [row] = isUuid(id) ? await db<IngredientRow[]>`${ingredientSelect(db, k)} and i.id = ${id} group by i.id` : [];
    if (!row) throw new KitchenError("This ingredient does not exist.", "not_found");
    return ingredientFromRow(row);
  }

  /** A malformed ID would otherwise be a raw database error, which stops the rest of an app's queued changes. */
  function requireIngredientIds(lines: readonly RecipeLineInput[]) {
    if (!lines.every((line) => isUuid(line.ingredientId))) throw new KitchenError("This ingredient does not exist.", "not_found");
  }

  /** Checks every line's ingredient with one query, however many lines there are. */
  async function requireIngredients(db: Db, lines: readonly RecipeLineInput[]) {
    if (!lines.length) return;
    requireIngredientIds(lines);
    const missing = await db`select 1 from unnest(${lines.map((line) => line.ingredientId)}::uuid[]) as line(id)
      where not exists (select 1 from tools.kitchen_ingredients i where i.kitchen_id = ${k} and i.id = line.id) limit 1`;
    if (missing.length) throw new KitchenError("This ingredient does not exist.", "not_found");
  }

  /** The lines of one recipe or planned meal as rows, in order, so that one insert writes them all. */
  function lineRows(db: Db, parent: string, lines: readonly RecipeLineInput[]) {
    return db`select ${k}::uuid, ${parent}::uuid, ingredient_id, position - 1, amount, note
      from unnest(${lines.map((line) => line.ingredientId)}::uuid[], ${lines.map((line) => line.amount)}::float8[], ${lines.map((line) => line.note)}::text[])
        with ordinality as line(ingredient_id, amount, note, position) order by position`;
  }

  async function insertPlanLines(db: Db, entryId: string, lines: readonly RecipeLineInput[]) {
    if (lines.length) await db`insert into tools.kitchen_plan_lines (kitchen_id, entry_id, ingredient_id, position, amount, note) ${lineRows(db, entryId, lines)}`;
  }

  async function recipes(db: Db, id?: string): Promise<Recipe[]> {
    const rows = await db<RecipeRow[]>`select id, name, servings, minutes, instructions, updated_at from tools.kitchen_recipes
      where kitchen_id = ${k} ${id ? db`and id = ${id}` : db``} order by lower(name), id`;
    if (!rows.length) return [];
    const lines = await db<LineRow[]>`select l.recipe_id, l.ingredient_id, i.name ingredient, i.unit, l.amount, l.note
      from tools.kitchen_recipe_lines l join tools.kitchen_ingredients i on i.kitchen_id = l.kitchen_id and i.id = l.ingredient_id
      where l.kitchen_id = ${k} ${id ? db`and l.recipe_id = ${id}` : db``} order by l.recipe_id, l.position, l.ingredient_id`;
    const byRecipe = new Map<string, LineRow[]>();
    for (const line of lines) byRecipe.set(line.recipe_id, [...(byRecipe.get(line.recipe_id) ?? []), line]);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      servings: row.servings,
      minutes: row.minutes,
      instructions: row.instructions,
      updatedAt: new Date(row.updated_at).toISOString(),
      lines: (byRecipe.get(row.id) ?? []).map((line) => ({ ingredientId: line.ingredient_id, ingredient: line.ingredient, unit: line.unit, amount: line.amount, note: line.note }))
    }));
  }

  async function recipe(db: Db, id: string): Promise<Recipe> {
    const [found] = isUuid(id) ? await recipes(db, id) : [];
    if (!found) throw new KitchenError("This recipe does not exist.", "not_found");
    return found;
  }

  async function entry(db: Db, id: string): Promise<PlanEntry> {
    const [row] = isUuid(id) ? await db<PlanRow[]>`${planSelect(db, k)} and e.id = ${id}` : [];
    if (!row) throw new KitchenError("This meal is not in the plan.", "not_found");
    const [found] = await withLines(db, [row]);
    return found!;
  }

  /** Adds what each meal uses: its own lines when it has them, else its recipe's lines, scaled to its servings. */
  async function withLines(db: Db, rows: readonly PlanRow[]): Promise<PlanEntry[]> {
    const ids = rows.map((row) => row.id);
    const lines = ids.length ? await db<PlanLineRow[]>`
      select e.id entry_id, l.ingredient_id, i.name ingredient, i.unit, l.amount, l.note, l.position, r.servings base, e.servings
        from tools.kitchen_plan_entries e
        join tools.kitchen_recipes r on r.kitchen_id = e.kitchen_id and r.id = e.recipe_id
        join tools.kitchen_recipe_lines l on l.kitchen_id = e.kitchen_id and l.recipe_id = e.recipe_id
        join tools.kitchen_ingredients i on i.kitchen_id = l.kitchen_id and i.id = l.ingredient_id
        where e.kitchen_id = ${k} and e.id = any(${ids}::uuid[]) and e.custom_servings is null
      union all
      select e.id, p.ingredient_id, i.name, i.unit, p.amount, p.note, p.position, e.custom_servings, e.servings
        from tools.kitchen_plan_entries e
        join tools.kitchen_plan_lines p on p.entry_id = e.id
        join tools.kitchen_ingredients i on i.kitchen_id = p.kitchen_id and i.id = p.ingredient_id
        where e.kitchen_id = ${k} and e.id = any(${ids}::uuid[]) and e.custom_servings is not null
      order by 1, 7, 2` : [];
    const byEntry = new Map<string, PlanLineRow[]>();
    for (const line of lines) byEntry.set(line.entry_id, [...(byEntry.get(line.entry_id) ?? []), line]);
    return rows.map((row) => {
      const own = byEntry.get(row.id) ?? [];
      const base = own[0]?.base ?? row.servings;
      const recipeLines = own.map((line) => ({ ingredientId: line.ingredient_id, ingredient: line.ingredient, unit: line.unit, amount: line.amount, note: line.note }));
      const basis = { servings: base, lines: recipeLines };
      return { ...planFromRow(row), ...(row.custom_servings !== null && { customBasis: basis }), lines: scaledLines(basis, row.servings) };
    });
  }

  async function stock(db: Db): Promise<StockItem[]> {
    const rows = await db<{ ingredient_id: string; ingredient: string; unit: IngredientUnit; section: string; amount: number }[]>`
      select s.ingredient_id, i.name ingredient, i.unit, i.section, s.amount from tools.kitchen_stock s
      join tools.kitchen_ingredients i on i.kitchen_id = s.kitchen_id and i.id = s.ingredient_id
      where s.kitchen_id = ${k} and s.amount > 0 order by i.section, lower(i.name), i.id`;
    return rows.map((row) => ({ ingredientId: row.ingredient_id, ingredient: row.ingredient, unit: row.unit, section: row.section, amount: row.amount }));
  }

  async function rememberGroup(db: Db, group: string) {
    if (group === UNSORTED_SECTION) return;
    await db`update tools.kitchens set groups = array_append(groups, ${group}::text) where id = ${k} and not (${group}::text = any(groups))`;
  }

  /** Recipe and stock amounts are in the ingredient's unit, so a new unit needs new amounts. */
  async function convertAmounts(tx: Db, current: Ingredient, unit: IngredientUnit, oldPerNew: number | undefined) {
    const [{ used }] = await tx<[{ used: boolean }]>`select ${current.recipeCount > 0}::boolean
      or exists (select 1 from tools.kitchen_stock where kitchen_id = ${k} and ingredient_id = ${current.id} and amount > 0)
      or exists (select 1 from tools.kitchen_plan_lines where kitchen_id = ${k} and ingredient_id = ${current.id}) used`;
    if (!used) return;
    if (oldPerNew === undefined) {
      throw new KitchenError(`Recipes or stock use ${current.name} in ${current.unit}. Say how much ${current.unit} one ${unit} holds, so those amounts change too.`);
    }
    await tx`update tools.kitchen_recipe_lines set amount = greatest(round((amount / ${oldPerNew}::float8)::numeric, 3), 0.001)
      where kitchen_id = ${k} and ingredient_id = ${current.id}`;
    await tx`update tools.kitchen_plan_lines set amount = greatest(round((amount / ${oldPerNew}::float8)::numeric, 3), 0.001)
      where kitchen_id = ${k} and ingredient_id = ${current.id}`;
    await tx`update tools.kitchen_stock set amount = round((amount / ${oldPerNew}::float8)::numeric, 3), updated_at = now()
      where kitchen_id = ${k} and ingredient_id = ${current.id}`;
  }

  async function putInRecipes(tx: Db, ingredientId: string, name: string, uses: readonly RecipeUse[]) {
    for (const use of uses) {
      const found = await recipe(tx, use.recipeId);
      if (found.lines.some((line) => line.ingredientId === ingredientId)) throw new KitchenError(`${found.name} already has ${name}.`, "conflict");
      await tx`insert into tools.kitchen_recipe_lines (kitchen_id, recipe_id, ingredient_id, position, amount, note)
        values (${k}, ${found.id}, ${ingredientId}, ${found.lines.length}, ${use.amount}, '')`;
      await tx`update tools.kitchen_recipes set updated_at = now() where kitchen_id = ${k} and id = ${found.id}`;
    }
  }

  return {
    kitchen,
    async setGroups(groups) {
      await sql`update tools.kitchens set groups = ${parseGroups(groups) as string[]}::text[] where id = ${k}`;
    },
    async ingredients() {
      const rows = await sql<IngredientRow[]>`${ingredientSelect(sql, k)} group by i.id order by lower(i.name), i.id`;
      return rows.map(ingredientFromRow);
    },
    async saveIngredient(id, raw, { oldPerNew, addToRecipes = [], newId } = {}) {
      const input = parseIngredientInput(raw);
      const uses = parseRecipeUses(addToRecipes);
      return begin(async (tx) => {
        const clash = await findIngredient(tx, k, input.name);
        if (clash && clash.id !== id) throw new KitchenError(`${clash.name} already exists in this kitchen.`, "conflict");
        const n = input.nutrition;
        if (id) {
          const current = await ingredient(tx, id);
          if (current.unit !== input.unit) await convertAmounts(tx, current, input.unit, oldPerNew);
          await tx`update tools.kitchen_ingredients set name = ${input.name}, unit = ${input.unit}, section = ${input.section}, other_groups = ${[...input.otherGroups]}::text[],
            kcal = ${n.kcal}, protein = ${n.protein}, carbs = ${n.carbs}, fat = ${n.fat}, fiber = ${editedFiber(input, current, oldPerNew)},
            product = ${input.product ? tx.json(input.product) : tx`product`}, notes = ${input.notes}, updated_at = now() where kitchen_id = ${k} and id = ${id}`;
          for (const group of ingredientGroups(input)) await rememberGroup(tx, group);
          await putInRecipes(tx, id, input.name, uses);
          return ingredient(tx, id);
        }
        const created = newId ?? randomUUID();
        await tx`insert into tools.kitchen_ingredients (id, kitchen_id, name, unit, section, other_groups, kcal, protein, carbs, fat, fiber, product, notes, updated_at)
          values (${created}, ${k}, ${input.name}, ${input.unit}, ${input.section}, ${[...input.otherGroups]}::text[], ${n.kcal}, ${n.protein}, ${n.carbs}, ${n.fat}, ${n.fiber ?? null}, ${input.product ? tx.json(input.product) : null}, ${input.notes}, now())`;
        for (const group of ingredientGroups(input)) await rememberGroup(tx, group);
        await putInRecipes(tx, created, input.name, uses);
        return ingredient(tx, created);
      });
    },
    async scanIngredient(scan, createId, stock) {
      return begin(async (tx) => {
        await tx`select id from tools.kitchens where id = ${k} for update`;
        const opened = scope(tx, kitchen);
        const existing = matchScannedIngredient(await opened.ingredients(), scan);
        const ingredient = await opened.saveIngredient(existing?.id, scannedInput(existing, scan), { newId: createId });
        if (stock !== undefined) await opened.addStock(ingredient.id, stock);
        return ingredient;
      });
    },
    async ingredientNamed(name, unit) {
      const existing = await findIngredient(sql, k, requiredName(name, "ingredient"));
      if (existing) return ingredient(sql, existing.id);
      return this.saveIngredient(undefined, { name, unit, section: "", nutrition: { kcal: null, protein: null, carbs: null, fat: null }, notes: "" });
    },
    async deleteIngredient(id) {
      const found = await ingredient(sql, id);
      if (found.recipeCount) {
        throw new KitchenError(`${found.name} is used in ${found.recipeCount === 1 ? "1 recipe" : `${found.recipeCount} recipes`}. Remove it from them first.`, "conflict");
      }
      await sql`delete from tools.kitchen_ingredients where kitchen_id = ${k} and id = ${id}`;
    },
    recipes: () => recipes(sql),
    recipe: (id) => recipe(sql, id),
    async saveRecipe(id, raw, newId) {
      const input = parseRecipeInput(raw);
      return begin(async (tx) => {
        const [clash] = await tx<{ id: string; name: string }[]>`select id, name from tools.kitchen_recipes where kitchen_id = ${k} and lower(name) = lower(${input.name})`;
        if (clash && clash.id !== id) throw new KitchenError(`${clash.name} already exists in this kitchen.`, "conflict");
        await requireIngredients(tx, input.lines);
        const recipeId = id ?? newId ?? randomUUID();
        if (id) {
          await recipe(tx, id);
          await tx`update tools.kitchen_recipes set name = ${input.name}, servings = ${input.servings}, minutes = ${input.minutes}, instructions = ${input.instructions}, updated_at = now()
            where kitchen_id = ${k} and id = ${id}`;
          await tx`delete from tools.kitchen_recipe_lines where kitchen_id = ${k} and recipe_id = ${id}`;
        } else {
          await tx`insert into tools.kitchen_recipes (id, kitchen_id, name, servings, minutes, instructions, updated_at)
            values (${recipeId}, ${k}, ${input.name}, ${input.servings}, ${input.minutes}, ${input.instructions}, now())`;
        }
        if (input.lines.length) {
          await tx`insert into tools.kitchen_recipe_lines (kitchen_id, recipe_id, ingredient_id, position, amount, note) ${lineRows(tx, recipeId, input.lines)}`;
        }
        return recipe(tx, recipeId);
      });
    },
    async deleteRecipe(id) {
      await recipe(sql, id);
      await sql`delete from tools.kitchen_recipes where kitchen_id = ${k} and id = ${id}`;
    },
    async week(day) {
      const start = parseDay(day);
      const rows = await sql<PlanRow[]>`${planSelect(sql, k)} and e.day >= ${start} and e.day < ${addDays(start, 7)}
        order by e.day, array_position(array['breakfast', 'lunch', 'dinner', 'snack'], e.meal), e.created_at`;
      return { start, entries: await withLines(sql, rows) };
    },
    async planFrom(day) {
      const rows = await sql<PlanRow[]>`${planSelect(sql, k)} and e.day >= ${parseDay(day)}
        order by e.day, array_position(array['breakfast', 'lunch', 'dinner', 'snack'], e.meal), e.created_at, e.id`;
      return withLines(sql, rows);
    },
    async plan(input) {
      const id = input.newId ?? randomUUID();
      const servings = parseServings(input.servings);
      const lines = input.restore?.lines === undefined ? undefined : parseLines(input.restore.lines);
      return begin(async (tx) => {
        await recipe(tx, input.recipeId);
        await requireIngredients(tx, lines ?? []);
        await tx`insert into tools.kitchen_plan_entries (id, kitchen_id, day, meal, recipe_id, servings, custom_servings, cooked_at, created_at)
          values (${id}, ${k}, ${parseDay(input.day)}, ${parseMeal(input.meal)}, ${input.recipeId}, ${servings}, ${lines === undefined ? null : parseServings(input.restore?.basisServings ?? servings)}, ${input.restore?.cookedAt ?? null}::text::timestamptz, now())`;
        await insertPlanLines(tx, id, lines ?? []);
        return entry(tx, id);
      });
    },
    async updatePlan(id, input) {
      await entry(sql, id);
      await sql`update tools.kitchen_plan_entries set day = ${parseDay(input.day)}, meal = ${parseMeal(input.meal)}, servings = ${parseServings(input.servings)} where kitchen_id = ${k} and id = ${id}`;
      return entry(sql, id);
    },
    async removePlan(id) {
      await entry(sql, id);
      await sql`delete from tools.kitchen_plan_entries where kitchen_id = ${k} and id = ${id}`;
    },
    async customizePlan(id, input) {
      if (input.some(line => line.note.length > 200)) throw new KitchenError("Use up to 200 characters per note.");
      const lines = parseLines(input);
      return begin(async (tx) => {
        const planned = await entry(tx, id);
        if (planned.cooked) throw new KitchenError("This meal is already cooked, so its ingredients cannot change.");
        requireIngredientIds(lines);
        await tx`update tools.kitchen_plan_entries set custom_servings = servings where kitchen_id = ${k} and id = ${id}`;
        await tx`delete from tools.kitchen_plan_lines where entry_id = ${id}`;
        await insertPlanLines(tx, id, lines);
        return entry(tx, id);
      });
    },
    async resetPlan(id) {
      return begin(async (tx) => {
        await entry(tx, id);
        await tx`delete from tools.kitchen_plan_lines where entry_id = ${id}`;
        await tx`update tools.kitchen_plan_entries set custom_servings = null where kitchen_id = ${k} and id = ${id}`;
        return entry(tx, id);
      });
    },
    async cook(id, leftover, cookedGrams) {
      await begin(async (tx) => {
        const [row] = isUuid(id)
          ? await tx<{ id: string }[]>`select id from tools.kitchen_plan_entries where kitchen_id = ${k} and id = ${id} and cooked_at is null for update`
          : [];
        if (!row) throw new KitchenError("This meal is not in the plan, or it is already cooked.", "not_found");
        const cooked = await entry(tx, id);
        const stockTaken: StockTaken[] = [];
        for (const line of [...cooked.lines].sort((a, b) => a.ingredientId.localeCompare(b.ingredientId))) {
          const [current] = await tx<{ amount: number }[]>`select amount from tools.kitchen_stock
            where kitchen_id = ${k} and ingredient_id = ${line.ingredientId} for update`;
          const amount = Math.min(line.amount, current?.amount ?? 0);
          if (!amount) continue;
          await tx`update tools.kitchen_stock set amount = amount - ${amount}, updated_at = now()
            where kitchen_id = ${k} and ingredient_id = ${line.ingredientId}`;
          stockTaken.push({ ingredientId: line.ingredientId, unit: line.unit, amount });
        }
        await tx`update tools.kitchen_plan_entries set cooked_at = now() where kitchen_id = ${k} and id = ${id}`;
        const batch = cookedBatch(cooked, await scope(tx, kitchen).ingredients(), cookedGrams ?? null, stockTaken);
        const servings = cookedRemaining(cooked.servings, leftover?.servings);
        await insertBatch(tx, { id: leftover?.newId ?? id, name: cooked.recipe, servings,
          useBy: parseDay(leftover?.useBy ?? addDays(today(), 3)), batch });
      });
    },
    async uncook(id, batchId) {
      await begin(async (tx) => {
        const [planned] = isUuid(id) ? await tx`select id from tools.kitchen_plan_entries where id = ${id} and kitchen_id = ${k} and cooked_at is not null for update` : [];
        const item = await lockBatch(tx, batchId);
        if (!planned || item.batch.planId !== id || !item.batch.stockTaken || item.batch.revision !== 1 || item.servings !== item.batch.totalServings) {
          throw new KitchenError("This batch changed. Cooking cannot be undone.", "conflict");
        }
        for (const taken of item.batch.stockTaken) {
          const [restored] = await tx`update tools.kitchen_stock s set amount = s.amount + ${taken.amount}, updated_at = now()
            from tools.kitchen_ingredients i where s.kitchen_id = ${k} and s.ingredient_id = ${taken.ingredientId}
            and i.id = s.ingredient_id and i.unit = ${taken.unit} returning s.ingredient_id`;
          if (!restored) throw new KitchenError("A stock ingredient changed. Cooking cannot be undone.", "conflict");
        }
        await tx`delete from tools.kitchen_leftovers where id = ${batchId} and kitchen_id = ${k}`;
        await tx`update tools.kitchen_plan_entries set cooked_at = null where id = ${id} and kitchen_id = ${k}`;
      });
    },
    stock: () => stock(sql),
    async setStock(ingredientId, amount, expected) {
      if (expected) {
        const [updated] = await sql`update tools.kitchen_stock s set amount = ${parseStockAmount(amount)}, updated_at = now()
          from tools.kitchen_ingredients i where s.kitchen_id = ${k} and s.ingredient_id = ${ingredientId}
          and i.id = s.ingredient_id and i.unit = ${expected.unit} and abs(s.amount - ${expected.amount}) < 0.0000001 returning s.ingredient_id`;
        if (!updated) throw new KitchenError("Stock changed. Check the current amount and try again.", "conflict");
        return;
      }
      await ingredient(sql, ingredientId);
      await sql`insert into tools.kitchen_stock (kitchen_id, ingredient_id, amount, updated_at) values (${k}, ${ingredientId}, ${parseStockAmount(amount)}, now())
        on conflict (kitchen_id, ingredient_id) do update set amount = excluded.amount, updated_at = now()`;
    },
    async subtractStock(ingredientId, amount, unit) {
      const quantity = parseStockAmount(amount);
      const [row] = await sql`update tools.kitchen_stock s set amount = s.amount - ${quantity}, updated_at = now()
        from tools.kitchen_ingredients i where s.kitchen_id = ${k} and s.ingredient_id = ${ingredientId}
        and i.id = s.ingredient_id and i.unit = ${unit} and s.amount >= ${quantity} returning s.ingredient_id`;
      if (!row) throw new KitchenError("Stock changed. This purchase cannot be undone.", "conflict");
    },
    async addStock(ingredientId, amount, unit) {
      if (unit) {
        const [updated] = await sql`insert into tools.kitchen_stock (kitchen_id, ingredient_id, amount, updated_at)
          select kitchen_id, id, ${parseStockAmount(amount)}, now() from tools.kitchen_ingredients
          where kitchen_id = ${k} and id = ${ingredientId} and unit = ${unit} for share
          on conflict (kitchen_id, ingredient_id) do update set amount = tools.kitchen_stock.amount + excluded.amount, updated_at = now()
          returning ingredient_id`;
        if (!updated) throw new KitchenError("The ingredient changed. Cannot restore stock.", "conflict");
        return;
      }
      await ingredient(sql, ingredientId);
      await sql`insert into tools.kitchen_stock (kitchen_id, ingredient_id, amount, updated_at) values (${k}, ${ingredientId}, ${parseStockAmount(amount)}, now())
        on conflict (kitchen_id, ingredient_id) do update set amount = tools.kitchen_stock.amount + excluded.amount, updated_at = now()`;
    },
    async leftovers() {
      const rows = await sql<BatchRow[]>`select id, name, servings, use_by::text, batch from tools.kitchen_leftovers
        where kitchen_id = ${k} and servings > 0 order by use_by, created_at, id`;
      return rows.map(fromBatchRow);
    },
    async addLeftover(input) {
      const servings = parseLeftoverServings(input.servings);
      return insertBatch(sql, { id: input.newId ?? randomUUID(), name: requiredName(input.name, "leftover"),
        servings, useBy: parseDay(input.useBy), batch: manualBatch(servings, input.kcal ?? null) });
    },
    async correctBatch(id, correction) {
      return begin(async (tx) => {
        const item = await lockBatch(tx, id);
        const { servings, batch } = correctedLeftover(item, correction);
        await tx`update tools.kitchen_leftovers set servings = ${servings}, batch = ${tx.json(batch)} where kitchen_id = ${k} and id = ${id}`;
        return { ...item, servings, batch };
      });
    },
    async takePortion(id, amount, unit, revision) {
      return begin(async (tx) => {
        const item = await lockBatch(tx, id);
        if (item.batch.revision !== revision) throw new KitchenError("This batch changed. Open it again.", "conflict");
        const { servings, batch } = takenPortion(item, amount, unit);
        await tx`update tools.kitchen_leftovers set servings = ${servings}, undo = null, batch = ${tx.json(batch)} where kitchen_id = ${k} and id = ${id}`;
        return item;
      });
    },
    async eatLeftover(id, servings, undoId) {
      const eaten = parseLeftoverServings(servings);
      await begin(async (tx) => {
        const item = await lockBatch(tx, id);
        if (!item.servings) throw new KitchenError("This leftover does not exist.", "not_found");
        const { servings: remaining, batch } = eatenPortion(item, eaten);
        await tx`update tools.kitchen_leftovers set servings = ${remaining},
          undo = ${undoId ? tx.json({ id: undoId, servings: item.servings, logged: item.batch.logged ?? null }) : null}, batch = ${tx.json(batch)}
          where kitchen_id = ${k} and id = ${id}`;
      });
    },
    async removeLeftover(id, undoId) {
      await begin(async (tx) => {
        const item = await lockBatch(tx, id);
        if (!item.servings) return;
        await tx`update tools.kitchen_leftovers set servings = 0, undo = ${undoId ? tx.json({ id: undoId, servings: item.servings, logged: item.batch.logged ?? null }) : null}, batch = ${tx.json(item.batch)} where kitchen_id = ${k} and id = ${id}`;
      });
    },
    async restoreLeftover(id, undoId, revision) {
      const [restored] = isUuid(id) ? await sql`update tools.kitchen_leftovers set servings = (undo->>'servings')::float8, undo = null,
        batch = case when jsonb_typeof(undo->'logged') = 'object' then jsonb_set(batch, '{logged}', undo->'logged') else batch - 'logged' end
        where kitchen_id = ${k} and id = ${id} and undo->>'id' = ${undoId}
          and (batch->>'revision')::int = ${revision} returning id` : [];
      if (!restored) throw new KitchenError("This batch changed. The removal cannot be undone.", "conflict");
    },
    async shopping(start) {
      const [{ entries }, items, sections, extras, [current]] = await Promise.all([
        this.week(start),
        stock(sql),
        sql<{ id: string; section: string }[]>`select id, section from tools.kitchen_ingredients where kitchen_id = ${k}`,
        sql<ExtraItem[]>`select id, name, every_week "everyWeek", bought_week::text "boughtWeek", coalesce(bought_weeks, to_jsonb(array_remove(array[bought_week], null))) "boughtWeeks",
          (every_week and coalesce(bought_weeks ? ${start}::text, bought_week is not distinct from ${start}::date)) bought
          from tools.kitchen_extras where kitchen_id = ${k} order by created_at`,
        sql<{ groups: string[] }[]>`select groups from tools.kitchens where id = ${k}`
      ]);
      return {
        start,
        lines: shoppingList(entries, items, new Map(sections.map((row) => [row.id, row.section])), current?.groups ?? []),
        extras: [...extras]
      };
    },
    storedExtras: () => sql<StoredExtra[]>`select id, name, every_week "everyWeek", bought_week::text "boughtWeek", coalesce(bought_weeks, to_jsonb(array_remove(array[bought_week], null))) "boughtWeeks"
      from tools.kitchen_extras where kitchen_id = ${k} order by created_at, id`,
    async addExtra(name, everyWeek = false, newId, boughtWeek, boughtWeeks) {
      const id = newId ?? randomUUID();
      const item = requiredName(name, "item");
      const bought = boughtWeek == null ? null : parseDay(boughtWeek);
      const weeks = boughtWeeks && [...new Set(boughtWeeks.map(parseDay))];
      await sql`insert into tools.kitchen_extras (id, kitchen_id, name, every_week, bought_week, bought_weeks, created_at)
        values (${id}, ${k}, ${item}, ${everyWeek}, ${bought}, ${weeks ? sql.json(weeks) : null}, now())`;
      return { id, name: item, everyWeek, bought: false, boughtWeek: bought, boughtWeeks: weeks };
    },
    async markExtra(id, week, bought) {
      const rows = isUuid(id)
        ? await sql`update tools.kitchen_extras set
            bought_weeks = (coalesce(bought_weeks, to_jsonb(array_remove(array[bought_week], null))) - ${week}::text)
              || case when ${bought}::boolean then jsonb_build_array(${week}::text) else '[]'::jsonb end,
            bought_week = case when ${bought}::boolean then ${week}::date when bought_week = ${week}::date then null else bought_week end
            where kitchen_id = ${k} and id = ${id} and every_week returning id`
        : [];
      if (!rows.length) throw new KitchenError("This every-week item does not exist.", "not_found");
    },
    async removeExtra(id) {
      if (isUuid(id)) await sql`delete from tools.kitchen_extras where kitchen_id = ${k} and id = ${id}`;
    }
  };
}

function ingredientSelect(db: Db, kitchenId: string) {
  return db`select i.id, i.name, i.unit, i.section, i.other_groups, i.kcal, i.protein, i.carbs, i.fat, i.fiber, i.product, i.notes, count(l.recipe_id)::int recipe_count
    from tools.kitchen_ingredients i left join tools.kitchen_recipe_lines l on l.kitchen_id = i.kitchen_id and l.ingredient_id = i.id
    where i.kitchen_id = ${kitchenId}`;
}

function planSelect(db: Db, kitchenId: string) {
  return db`select e.id, e.day::text, e.meal, e.recipe_id, r.name recipe, e.servings, e.custom_servings,
    to_char(e.cooked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cooked_at from tools.kitchen_plan_entries e
    join tools.kitchen_recipes r on r.kitchen_id = e.kitchen_id and r.id = e.recipe_id where e.kitchen_id = ${kitchenId}`;
}

async function findIngredient(db: Db, kitchenId: string, name: string) {
  const [row] = await db<{ id: string; name: string }[]>`select id, name from tools.kitchen_ingredients where kitchen_id = ${kitchenId} and lower(name) = lower(${name.trim()})`;
  return row;
}

async function freeRecipeName(db: Db, kitchenId: string, name: string): Promise<string> {
  const taken = new Set((await db<{ name: string }[]>`select lower(name) name from tools.kitchen_recipes where kitchen_id = ${kitchenId}`).map((row) => row.name));
  if (!taken.has(name.toLowerCase())) return name;
  for (let copy = 2; ; copy += 1) {
    const candidate = `${name} (${copy})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function ingredientFromRow(row: IngredientRow): Ingredient {
  return {
    id: row.id,
    name: row.name,
    unit: row.unit,
    section: row.section,
    otherGroups: row.other_groups,
    ...(row.product && { product: row.product }),
    nutrition: { fiber: row.fiber, kcal: row.kcal, protein: row.protein, carbs: row.carbs, fat: row.fat },
    notes: row.notes,
    recipeCount: row.recipe_count
  };
}

function planFromRow(row: PlanRow): Omit<PlanEntry, "lines"> {
  return { id: row.id, day: row.day, meal: row.meal, recipeId: row.recipe_id, recipe: row.recipe, servings: row.servings, cooked: row.cooked_at !== null, cookedAt: row.cooked_at, custom: row.custom_servings !== null };
}

/** A change that met a newer change from someone else: a reused ID, or an item that is gone. The app shows it; it is not a server fault. */
function clashMessage(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "23505" || code === "23503" ? "This change no longer fits the kitchen. Someone else changed the same thing." : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID.test(value);
}
