import { kitchenStore } from "../../../products/kitchen/repository.js";
import { templateRecipe } from "../../../products/bodyshop/food-library.js";
import { applyFoodLibraryAction } from "../../../products/bodyshop/food-library-service.js";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformPrincipal } from "#security";
import { handleMcpRequest } from "../../../platform/access/mcp.js";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { createSealer } from "../../../platform/security/sealed.js";
import { addDays, type FoodEntry, type WeightReading } from "../../../products/bodyshop/domain.js";
import { handleBodyshopHealth, importWeightChanges } from "../../../products/bodyshop/health.js";
import { dailyWeights, food, checkIn as closedDay } from "./model-fixtures.js";
import type { BodyshopAppSnapshot } from "../../../products/bodyshop/snapshot.js";
import { entryNutrients } from "../../../products/bodyshop/model/day.js";
import { registerBodyshopTools } from "../../../products/bodyshop/mcp-tools.js";
import { handleBodyshopActions, handleBodyshopToday } from "../../../products/bodyshop/app.js";
import { type BodyshopStore, bodyshopStore } from "../../../products/bodyshop/repository.js";
import { commitImport, correctEntry, dayView, logFood, logMeal, logWeight, previewImport, progress, removeRecord, saveFood, updateDay, updateProfile, updateSettings } from "../../../products/bodyshop/service.js";
import { requireLoopbackPostgres } from "../../harness/postgres.ts";
import { eatingWorkbook } from "./workbook-fixture.js";

const databaseUrl = process.env.TEST_DATABASE_URL ? requireLoopbackPostgres(process.env.TEST_DATABASE_URL) : undefined;
const confirmed = process.env.MONEY_TEST_DATABASE_CONFIRM === "money-repository-test";
const sql = databaseUrl && confirmed ? postgres(databaseUrl, { max: 2 }) : undefined;
const store = sql ? bodyshopStore(sql, createSealer(randomBytes(32), "bodyshop")) : undefined;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => {
    await sql`truncate tools.bodyshop_records, tools.bodyshop_imports, tools.bodyshop_commands`;
  });
});

afterAll(async () => { await sql?.end(); });

function entry(day: string, food = "Pumpernickel", amount = 80): FoodEntry {
  return {
    id: randomUUID(), day, time: null, meal: "Breakfast", food, amount, unit: "g", source: "Saved food", notes: "",
    reference: { food, amount: 100, unit: "g", nutrients: { kcal: 200, protein: 6, carbs: 38, fat: 1, fiber: 8 }, range: 0.1, fiberRange: 0.1, notes: "" },
    range: 0.1, fiberRange: 0.1, createdAt: "2026-11-03T08:00:00.000Z", updatedAt: "2026-11-03T08:00:00.000Z"
  };
}

const weight = (day: string, kg: number): WeightReading => ({ id: randomUUID(), day, kg, time: null, notes: "", source: "Reported" });

describe.skipIf(!store)("Bodyshop store", () => {
  it("shows a person only their own records, also when the other person is the admin", async () => {
    const mine = store!.owner("owner-subject");
    const admin = store!.owner("admin-subject");
    await mine.save([{ kind: "entry", record: entry("2026-11-03") }]);
    expect(await mine.list("entry")).toHaveLength(1);
    expect(await admin.list("entry")).toEqual([]);
    const [only] = await mine.list("entry");
    expect(await admin.get("entry", only!.id)).toBeUndefined();
    await expect(admin.save([{ kind: "entry", remove: only!.id }])).rejects.toThrow("does not exist");
  });

  it("applies only the reviewed check-in and keeps the accepted targets private and atomic on retry", async () => {
    const principal: PlatformPrincipal = { role: "member", subject: "coach-owner", email: "member@example.test", products: ["bodyshop"] };
    const scope = store!.owner(principal.subject);
    const today = (await dayView(scope)).today;
    const weekday = new Date(today + "T00:00:00Z").getUTCDay();
    const goal = { kg: 98, date: addDays(today, 30), weekday };
    const dateFor = (index: number) => addDays(today, index - 29);
    const weights = dailyWeights(30).map((w, index) => ({ kind: "weight" as const, record: { ...w, day: dateFor(index), id: randomUUID() } }));
    const diary = weights.flatMap(({ record }) => [
      { kind: "entry" as const, record: { ...food(record.day, "Sample", 3000), id: randomUUID() } },
      { kind: "checkin" as const, record: { ...closedDay(record.day, { reported: "Complete" }), id: randomUUID() } },
    ]);
    await scope.save([...weights, ...diary]);
    const post = (action: unknown) => handleBodyshopActions(new Request("https://tools.example.test/api/bodyshop/app/actions", {
      method: "POST", body: JSON.stringify({ action, day: dateFor(7) }),
    }), async () => principal, store!);
    const snapshot = async (response: Response) => {
      expect(response.status).toBe(200);
      return (await response.json()).snapshot as BodyshopAppSnapshot;
    };
    const before = await snapshot(await post({ type: "coaching.goal", goal }));
    expect(before.day).toBe(dateFor(7));
    expect(before.targets.kcal).toBe(2500);
    const review = before.coaching;
    if (review?.state !== "proposal") throw new Error("Expected a weekly proposal");
    const edit = { type: "coaching.accept", proposalId: review.id, kcal: 2100 };
    expect((await post({ ...edit, kcal: 800 })).status).toBe(400);
    await updateSettings(scope, { fatTarget: 70 });
    expect((await post(edit)).status).toBe(409);
    const refreshed = await snapshot(await post({ type: "coaching.goal", goal }));
    if (refreshed.coaching?.state !== "proposal") throw new Error("Expected the updated proposal");
    const accept = { ...edit, proposalId: refreshed.coaching.id };
    const responses = await Promise.all([post(accept), post(accept)]);
    for (const response of responses) {
      const after = await snapshot(response);
      expect(after.targets).toMatchObject({ kcal: 2100, protein: 150, fiber: 30 });
      expect(after.targets.carbs / after.targets.fat).toBeCloseTo(300 / 70);
      expect(after.coaching).toMatchObject({ state: "scheduled", next: addDays(today, 7) });
    }
    const rows = await scope.list("setting");
    const calorieRow = rows.find((row) => row.label === "Daily calorie target")!;
    expect(await scope.history("setting", calorieRow.id)).toHaveLength(1);
    expect(await store!.owner("other-person").list("setting")).toEqual([]);
  });

  it("stores no food names, amounts, or weights in readable columns", async () => {
    await store!.owner("owner-subject").save([{ kind: "entry", record: entry("2026-11-03", "Secret Strudel", 321.25) }, { kind: "weight", record: weight("2026-11-03", 98.7) }]);
    const raw = JSON.stringify(await sql!`select * from tools.bodyshop_records`);
    expect(raw).not.toContain("Secret Strudel");
    expect(raw).not.toContain("321.25");
    expect(raw).not.toContain("98.7");
  });

  it("refuses a sealed payload that was moved to another owner's row", async () => {
    await store!.owner("owner-subject").save([{ kind: "weight", record: weight("2026-11-03", 80) }]);
    await store!.owner("other-subject").save([{ kind: "weight", record: weight("2026-11-03", 90) }]);
    await sql!`update tools.bodyshop_records set payload = (select payload from tools.bodyshop_records where owner_subject = 'owner-subject') where owner_subject = 'other-subject'`;
    await expect(store!.owner("other-subject").list("weight")).rejects.toThrow();
  });

  it("keeps one current revision per correction and every earlier one in the history", async () => {
    const scope = store!.owner("owner-subject");
    const first = entry("2026-11-03");
    await scope.save([{ kind: "entry", record: first }]);
    await scope.save([{ kind: "entry", record: { ...first, amount: 120 } }]);
    expect((await scope.list("entry")).map((one) => one.amount)).toEqual([120]);
    await scope.save([{ kind: "entry", remove: first.id }]);
    expect(await scope.list("entry")).toEqual([]);
    expect((await scope.history("entry", first.id)).map((one) => [one.revision, one.removed, one.record.amount])).toEqual([[1, false, 80], [2, false, 120], [3, true, 120]]);
  });

  it("lists records of a day range", async () => {
    const scope = store!.owner("owner-subject");
    await scope.save(["2026-11-01", "2026-11-02", "2026-11-03"].map((day) => ({ kind: "weight" as const, record: weight(day, 80) })));
    expect((await scope.list("weight", { from: "2026-11-02", to: "2026-11-02" })).map((one) => one.day)).toEqual(["2026-11-02"]);
  });

  it("replays a repeated import, and a new import replaces only imported records", async () => {
    const scope = store!.owner("owner-subject");
    const typed = entry("2026-11-03", "Logged in Bodyshop");
    await scope.save([{ kind: "entry", record: typed }]);
    const first = await scope.commitImport("digest-1", { rows: 1 }, { entry: [{ record: entry("2026-10-01", "From sheet"), source: "Food Log!2" }] });
    expect(first.replay).toBe(false);
    const again = await scope.commitImport("digest-1", { rows: 99 }, { entry: [{ record: entry("2026-10-01", "Twice"), source: "Food Log!2" }] });
    expect(again).toEqual({ receipt: { rows: 1 }, replay: true });
    expect((await scope.list("entry")).map((one) => one.food).sort()).toEqual(["From sheet", "Logged in Bodyshop"]);

    await scope.commitImport("digest-2", { rows: 1 }, { entry: [{ record: entry("2026-10-01", "Newer sheet"), source: "Food Log!2" }] });
    expect((await scope.list("entry")).map((one) => one.food).sort()).toEqual(["Logged in Bodyshop", "Newer sheet"]);
    expect((await scope.imports()).map((one) => one.digest)).toEqual(["digest-2", "digest-1"]);
  });
});

const at = (time: string) => new Date(`2026-11-03T${time}:00+01:00`);
const butter = { name: "Butter", amount: 100, unit: "g", nutrients: { kcal: 716, protein: 0.7, carbs: 0.6, fat: 81, fiber: 0 }, range: 0.05, fiberRange: 0.05, fullSize: { amount: 250, unit: "g" }, container: "pack" };

describe.skipIf(!store)("Bodyshop logging", () => {
  it("logs a full pack in grams and keeps one entry when the same food is sent twice within ten minutes", async () => {
    const scope = store!.owner("owner-subject");
    await saveFood(scope, butter);
    const first = await logFood(scope, { items: [{ food: "butter", meal: "Breakfast", amount: 1, unit: "pack" }] }, at("08:00"));
    expect(first.entries[0]).toMatchObject({ day: "2026-11-03", food: "Butter", amount: 250, unit: "g", notes: "1 pack = 250 g" });

    const again = await logFood(scope, { items: [{ food: "Butter", meal: "Breakfast", amount: 1, unit: "pack" }] }, at("08:05"));
    expect(again).toEqual({ entries: [first.entries[0]], repeated: [first.entries[0]!.id] });
    await logFood(scope, { items: [{ food: "Butter", meal: "Breakfast", amount: 1, unit: "pack" }], repeat: true }, at("08:06"));
    await logFood(scope, { items: [{ food: "Butter", meal: "Breakfast", amount: 1, unit: "pack" }] }, at("08:30"));
    expect(await scope.list("entry")).toHaveLength(3);
  });

  it("keeps one entry when the same food comes twice in one request or in two requests at the same time", async () => {
    const scope = store!.owner("owner-subject");
    await saveFood(scope, butter);
    const item = { food: "Butter", meal: "Breakfast" as const, amount: 14 };
    const one = await logFood(scope, { items: [item, item] }, at("08:00"));
    expect(one.repeated).toEqual([one.entries[0]!.id]);
    await Promise.all([logFood(scope, { items: [{ ...item, amount: 20 }] }, at("08:01")), logFood(scope, { items: [{ ...item, amount: 20 }] }, at("08:01"))]);
    expect((await scope.list("entry")).map((entry) => entry.amount).sort()).toEqual([14, 20]);
  });

  it("keeps one weight when it is sent twice within ten minutes, and logs the same weight again later in the day", async () => {
    const scope = store!.owner("owner-subject");
    const first = await logWeight(scope, { kg: 104.2 }, at("07:00"));
    expect(await logWeight(scope, { kg: 104.2 }, at("07:05"))).toEqual(first);
    await logWeight(scope, { kg: 104.2 }, at("21:00"));
    expect(await scope.list("weight")).toHaveLength(2);
  });

  it("changes only the nutrients a correction gives, and refuses a saved food id that does not exist", async () => {
    const scope = store!.owner("owner-subject");
    await saveFood(scope, butter);
    const { entries: [entry] } = await logFood(scope, { items: [{ food: "Butter", meal: "Breakfast", amount: 100 }] }, at("08:00"));
    const fixed = await correctEntry(scope, entry!.id, { nutrients: { kcal: 700 } }, at("09:00"));
    expect(fixed.reference?.nutrients).toMatchObject({ kcal: 700, protein: 0.7, fat: 81 });
    const doubled = await correctEntry(scope, entry!.id, { amount: 200, nutrients: { kcal: 1500 } }, at("09:10"));
    expect(entryNutrients(doubled)).toMatchObject({ kcal: 1500, protein: 1.4, fat: 162 });

    const gone = await saveFood(scope, { ...butter, name: "Ghee" });
    await removeRecord(scope, "food", gone.id);
    await expect(saveFood(scope, { id: gone.id, name: "Butter", nutrients: { kcal: 1 } })).rejects.toThrow("does not exist");
    expect((await scope.list("food")).map((food) => food.nutrients.kcal)).toEqual([716]);
  });

  it("refuses settings the model cannot use", async () => {
    const scope = store!.owner("owner-subject");
    await expect(updateSettings(scope, { trendAlpha: 0 })).rejects.toThrow("share from 0 to 1");
    await expect(updateSettings(scope, { modelWindow: 2.5 })).rejects.toThrow("whole number");
    await expect(updateSettings(scope, { dayStartHour: 13 })).rejects.toThrow("whole hour");
    await expect(updateSettings(scope, { rateTargetPercent: 200 })).rejects.toThrow("from 0 to 10 %");
    await expect(updateSettings(scope, { expenditureMin: 9000 })).rejects.toThrow("must be below");
    expect((await updateSettings(scope, { calorieTarget: 2300 })).calorieTarget).toBe(2300);
  });

  it("estimates resting energy from the age on the current day once a birthday and sex are set", async () => {
    const scope = store!.owner("owner-subject");
    for (const day of ["2026-10-30", "2026-11-01", "2026-11-02"]) await logWeight(scope, { day, kg: 100 }, at("07:00"));
    expect((await progress(scope, at("10:00"))).steps.resting).toBeNull();
    await expect(updateProfile(scope, { birthday: "2015-01-01" }, at("10:00"))).rejects.toThrow("age from 18 to 110");
    // Born on 4 November 1998, the person is still 27 on 3 November 2026: 10 × 100 + 6.25 × 187 − 5 × 27 + 5.
    await updateProfile(scope, { birthday: "1998-11-04", sex: "Male" }, at("10:00"));
    expect((await progress(scope, at("10:00"))).steps.resting).toBeCloseTo(2038.75);
    await updateProfile(scope, { sex: null }, at("10:00"));
    expect((await progress(scope, at("10:00"))).steps.resting).toBeNull();
  });

  it("counts the food of the day a pooled log was split from", async () => {
    const scope = store!.owner("owner-subject");
    await saveFood(scope, butter);
    await logFood(scope, { day: "2026-10-01", items: [{ food: "Butter", meal: "Dinner", amount: 100 }] }, at("08:00"));
    await scope.save([{ kind: "allocation", record: { id: randomUUID(), day: "2026-10-20", sourceDay: "2026-10-01", fraction: 0.5, basis: "Pooled" } }]);
    const view = await dayView(scope, "2026-10-20", at("10:00"));
    expect(view.entries).toEqual([]);
    expect(view.summary?.kcal).toBeCloseTo(358);
    const person = { role: "admin" as const, subject: "owner-subject", email: "owner@example.test" };
    const url = "https://tools.example.test/api/bodyshop/app/today?day=2026-10-20";
    const full = await handleBodyshopToday(new Request(url), async () => person, store!);
    const panel = await handleBodyshopToday(new Request(url + "&view=day"), async () => person, store!);
    expect(full.status).toBe(200);
    expect(panel.status).toBe(200);
    expect(await full.json()).toMatchObject(await panel.json());
  });

  it("puts food eaten before 04:00 on the day before", async () => {
    const scope = store!.owner("owner-subject");
    await saveFood(scope, butter);
    const late = await logFood(scope, { items: [{ food: "Butter", meal: "Snack", amount: 10 }] }, at("02:30"));
    expect(late.entries[0]!.day).toBe("2026-11-02");
  });

  it("corrects an entry in place, keeps the earlier version, and a later change to the food does not change the entry", async () => {
    const scope = store!.owner("owner-subject");
    const food = await saveFood(scope, butter);
    const { entries: [entry] } = await logFood(scope, { items: [{ food: "Butter", meal: "Breakfast", amount: 14 }] }, at("08:00"));
    await correctEntry(scope, entry!.id, { amount: 20 }, at("09:00"));
    await saveFood(scope, { id: food.id, name: "Butter", nutrients: { kcal: 500 } });
    const view = await dayView(scope, "2026-11-03", at("10:00"));
    expect(view.entries.map((one) => one.amount)).toEqual([20]);
    expect(view.entries[0]!.nutrients.kcal).toBeCloseTo(143.2);
    expect((await scope.history("entry", entry!.id)).map((one) => one.record.amount)).toEqual([14, 20]);
  });

  it("asks for the food of a variable template part, then logs the whole meal", async () => {
    const scope = store!.owner("owner-subject");
    const bytes = eatingWorkbook();
    const preview = await previewImport(scope, bytes, "Eating.xlsx", at("10:00"));
    await commitImport(scope, bytes, "Eating.xlsx", preview, at("10:00"));
    await expect(logMeal(scope, { template: "usual breakfast" }, at("08:00"))).rejects.toThrow(`Choose the food for "Bread item (variable)"`);
    const meal = await logMeal(scope, { template: "usual breakfast", choices: [{ part: "Bread item (variable)", food: "Semmel", amount: 2 }] }, at("08:00"));
    expect(meal.entries.map((one) => [one.food, one.amount, one.meal])).toEqual([["Semmel", 2, "Breakfast"], ["Butter", 14, "Breakfast"]]);
  });

  it("imports only the file the preview checked, replays the same file, and keeps what was logged in Bodyshop", async () => {
    const scope = store!.owner("owner-subject");
    await saveFood(scope, { ...butter, name: "Own butter" });
    await logFood(scope, { day: "2026-09-22", items: [{ food: "Own butter", meal: "Dinner", amount: 5 }] }, at("08:00"));
    const bytes = eatingWorkbook();
    const preview = await previewImport(scope, bytes, "Eating.xlsx", at("10:00"));
    expect(preview).toMatchObject({ errors: [], overlap: { entries: 1, weights: 0, days: ["2026-09-22"] }, previous: null });
    await expect(commitImport(scope, eatingWorkbook({ weight: 99 }), "Eating.xlsx", preview, at("10:00"))).rejects.toThrow("not the file you checked");

    expect((await commitImport(scope, bytes, "Eating.xlsx", preview, at("10:00"))).replay).toBe(false);
    expect((await commitImport(scope, bytes, "Eating.xlsx", preview, at("11:00"))).replay).toBe(true);
    expect((await scope.list("entry")).map((one) => one.food).sort()).toEqual(["Butter", "Cake", "Own butter"]);

    const [cake] = (await scope.list("entry")).filter((one) => one.food === "Cake");
    await correctEntry(scope, cake!.id, { amount: 40 }, at("11:30"));
    const newer = eatingWorkbook({ weight: 103.9 });
    const replacing = await previewImport(scope, newer, "Eating.xlsx", at("12:00"));
    expect(replacing.replacedChanges).toBe(1);
    await correctEntry(scope, cake!.id, { amount: 50 }, at("12:05"));
    await expect(commitImport(scope, newer, "Eating.xlsx", replacing, at("12:10"))).rejects.toThrow("changed after you checked");
    await commitImport(scope, newer, "Eating.xlsx", await previewImport(scope, newer, "Eating.xlsx", at("12:15")), at("12:15"));
    expect((await scope.list("weight")).map((one) => one.kg)).toEqual([103.9]);
    expect(await scope.list("food")).toHaveLength(3);
  });

  it("gives an MCP client only its own person's records, and a repeated log returns the first entry", async () => {
    const me = { role: "member", subject: "owner-subject", email: "me@example.test", products: ["bodyshop"] } as unknown as PlatformPrincipal;
    const admin = { role: "admin", subject: "admin-subject", email: "admin@example.test", products: [] } as unknown as PlatformPrincipal;
    const mine = await connect(store!, me);
    const call = async (client: Client, name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { text: string }[] };
      return { error: result.isError === true, body: result.content[0]!.text };
    };
    expect((await call(mine, "bodyshop_food_save", butter)).error).toBe(false);
    const item = { food: "Butter", meal: "Breakfast", amount: 14 };
    const first = JSON.parse((await call(mine, "bodyshop_food_log", { items: [item], day: "2026-11-03" })).body);
    const second = JSON.parse((await call(mine, "bodyshop_food_log", { items: [item], day: "2026-11-03" })).body);
    expect(second.entries[0].entryId).toBe(first.entries[0].entryId);
    expect(second.alreadyLogged).toEqual([first.entries[0].entryId]);
    expect(await call(mine, "bodyshop_food_log", { items: [{ food: "Ghee", meal: "Lunch", amount: 5 }] })).toMatchObject({ error: true });

    const corrected = JSON.parse((await call(mine, "bodyshop_entry_correct", { entryId: first.entries[0].entryId, amount: 10 })).body);
    expect([corrected.amount, corrected.kcal]).toEqual([10, 71.6]);
    expect(JSON.parse((await call(mine, "bodyshop_today", { day: "2026-11-03" })).body).entries).toHaveLength(1);

    await call(mine, "bodyshop_weight_log", { kg: 104.2, day: "2026-11-02", time: "07:00" });
    await call(mine, "bodyshop_weight_log", { kg: 104.6, day: "2026-11-02", time: "21:00" });
    await call(mine, "bodyshop_day_update", { day: "2026-11-02", training: "Upper body", trainingNotes: "Bench 5x5 at 80 kg", steps: 9000, sleep: 7.5, reported: "Partial" });
    const range = { from: "2026-11-01", to: "2026-11-03", entries: true };
    const history = JSON.parse((await call(mine, "bodyshop_history", range)).body);
    expect(history.days.map((one: { day: string }) => one.day)).toEqual(["2026-11-02", "2026-11-03"]);
    expect(history.days[0]).toEqual({ day: "2026-11-02", status: "Partial", basis: "Not complete: Partial", weightKg: 104.4, steps: 9000, training: "Upper body", trainingNotes: "Bench 5x5 at 80 kg", sleep: 7.5, log: [] });
    expect(history.days[1]).toMatchObject({ status: "Unknown", food: { kcal: 71.6, entries: 1 }, log: [{ food: "Butter", amount: 10 }] });
    expect(history.days[1]).not.toHaveProperty("weightKg");
    expect(await call(mine, "bodyshop_history", { from: "2026-01-01", to: "2026-11-03" })).toMatchObject({ error: true });
    expect(await call(mine, "bodyshop_history", { from: "2026-10-01", to: "2026-11-03", entries: true })).toMatchObject({ error: true, body: expect.stringContaining("from 2026-10-21 to 2026-11-03") });
    expect(JSON.parse((await call(mine, "bodyshop_history", { from: "2026-10-01", to: "2026-11-03" })).body).days).toHaveLength(2);

    const tools = new Map((await mine.listTools()).tools.map((one) => [one.name, one.annotations]));
    expect(tools.get("bodyshop_history")).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(tools.get("bodyshop_settings")).toMatchObject({ readOnlyHint: true });
    expect(tools.get("bodyshop_food_log")).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.get("bodyshop_entry_remove")).toMatchObject({ readOnlyHint: false, destructiveHint: true });

    const theirs = await connect(store!, admin);
    expect(JSON.parse((await call(theirs, "bodyshop_history", range)).body).days).toEqual([]);
    expect(JSON.parse((await call(theirs, "bodyshop_today", { day: "2026-11-03" })).body).entries).toEqual([]);
    expect(await call(theirs, "bodyshop_entry_remove", { entryId: first.entries[0].entryId })).toEqual({ error: true, body: "This record does not exist." });
    await mine.close();
    await theirs.close();
  });
});

async function connect(store: BodyshopStore, principal: PlatformPrincipal) {
  const client = new Client({ name: "bodyshop-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://tools.example.test/api/mcp"), {
    fetch: (url, init) => handleMcpRequest(new Request(url, init), "https://tools.example.test", async () => principal, (server, who) => registerBodyshopTools(server, store, who))
  }));
  return client;
}

describe.skipIf(!store)("Bodyshop app API", () => {
  const person: PlatformPrincipal = { role: "member", subject: "app-person", email: "app@example.test", products: ["bodyshop"] };
  const act = (body: unknown) => handleBodyshopActions(new Request("https://tools.example.test/api/bodyshop/app/actions", { method: "POST", body: JSON.stringify(body) }), async () => person, store!);

  it("commits an explicit second meal once even on concurrent replay and rejects changed payloads", async () => {
    const clientActionId = randomUUID();
    const day = "2026-11-03";
    const item = { food: "Rice", meal: "Lunch", unit: "portion", amount: 1, nutrients: { kcal: 200 } };
    const action = { type: "food.log", day, items: [item], repeat: true };
    const send = async () => (await act({ clientActionId, action })).json();
    const [first, second] = await Promise.all([send(), send()]);
    expect(first).toEqual({ result: { id: expect.any(String), repeated: 0 } });
    expect(second).toEqual(first);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 11 * 60_000);
      expect(await send()).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
    expect((await act({ clientActionId, action: { ...action, repeat: false } })).status).toBe(409);
    await act({ clientActionId: randomUUID(), action });
    for (const change of [{ unit: "bowl" }, { nutrients: { kcal: 400 } }]) {
      const answer = await act({ clientActionId: randomUUID(), action: { ...action, repeat: false, items: [{ ...item, ...change }] } });
      expect((await answer.json()).result.repeated).toBe(0);
    }
    const panel = await handleBodyshopToday(new Request(`https://tools.example.test/api/bodyshop/app/today?day=${day}&view=day`), async () => person, store!);
    const view = await panel.json();
    expect(view.entries).toHaveLength(4);
    for (const edit of [
      { type: "entry.correct", id: first.result.id, amount: 2 },
      { type: "food.save", name: "Cooked rice", amount: 1, unit: "portion", nutrients: { kcal: 200 } },
    ]) {
      const command = { action: edit, clientActionId: randomUUID() };
      const receipt = await (await act(command)).json();
      expect(receipt).toEqual({ result: { id: expect.any(String) } });
      expect(await (await act(command)).json()).toEqual(receipt);
      expect((await act({ ...command, action: { ...edit, amount: 3 } })).status).toBe(409);
    }
    expect(view).not.toHaveProperty("history");
  });

  it("logs a food estimate from the app and answers with the day after it, once also when the app sends it again", async () => {
    const action = { type: "food.log", day: "2026-11-03", items: [{ food: "Linsencurry", meal: "Dinner", amount: 1, unit: "serving", nutrients: { kcal: 520, protein: 24 } }] };
    const first = await act({ action, day: "2026-11-03" });
    expect(first.status).toBe(200);
    const { snapshot } = await first.json();
    expect(snapshot.day).toBe("2026-11-03");
    expect(snapshot.entries.map((one: FoodEntry) => one.food)).toEqual(["Linsencurry"]);
    expect((await (await act({ action, day: "2026-11-03" })).json()).result.repeated, "a retry after a lost answer logs nothing twice").toBe(1);
  });

  it("answers a Bodyshop rule with its message, and reads a day with every saved food", async () => {
    const missing = await act({ action: { type: "food.log", day: "2026-11-03", items: [{ food: "Unbekannt", meal: "Lunch", amount: 100 }] } });
    expect(missing.status).toBe(404);
    expect((await missing.json()).message).toContain("No saved food");
    await saveFood(store!.owner(person.subject), { name: "Skyr", amount: 100, unit: "g", nutrients: { kcal: 63, protein: 11 } });
    const today = await handleBodyshopToday(new Request("https://tools.example.test/api/bodyshop/app/today?day=2026-11-03"), async () => person, store!);
    expect((await today.json()).foods).toMatchObject([{ name: "Skyr", nutrients: { kcal: 63, protein: 11 } }]);
  });

  it("sends the weigh-ins of the last 90 days with any day, so the app can draw the weight page", async () => {
    const read = async (day?: string) => (await handleBodyshopToday(new Request(`https://tools.example.test/api/bodyshop/app/today${day ? `?day=${day}` : ""}`), async () => person, store!)).json();
    const { today } = await read();
    const scope = store!.owner(person.subject);
    for (const [back, kg] of [[90, 99], [89, 98.4], [30, 97.6], [0, 96.8]] as const) await logWeight(scope, { kg, day: addDays(today, -back) });
    const shown = await read(addDays(today, -60));
    expect(shown.weights, "the shown day keeps its own weigh-ins").toEqual([]);
    expect(shown.history.map((one: WeightReading) => one.kg)).toEqual([98.4, 97.6, 96.8]);
  });
});

describe.skipIf(!store)("Bodyshop Health Connect", () => {
  it("imports, corrects, and deletes by external identity without changing manual readings or another owner", async () => {
    const mine = store!.owner("owner-subject");
    const other = store!.owner("other-subject");
    const manual = await logWeight(mine, { day: "2026-11-04", kg: 71 });
    const external = {
      provider: "health-connect" as const, externalId: "health-record", sourceApp: "scale.example",
      measuredAt: "2026-11-04T08:00:00Z", modifiedAt: "2026-11-04T09:00:00Z", offsetSeconds: 3600, kg: 70,
    };
    await Promise.all([mine, mine, other].map((scope) => importWeightChanges(scope, [{ type: "upsert", weight: external }])));
    const imported = (await mine.list("weight")).find((item) => item.external);
    expect(imported).toMatchObject({ kg: 70, day: "2026-11-04", time: "09:00", source: "scale.example" });
    expect(await mine.history("weight", imported!.id)).toHaveLength(1);
    await importWeightChanges(mine, [{ type: "upsert", weight: { ...external, modifiedAt: "2026-11-04T10:00:00Z", kg: 72 } }]);
    expect(await mine.get("weight", imported!.id)).toMatchObject({ kg: 72 });
    const apple = { ...external, provider: "healthkit" as const, kg: 73 };
    await importWeightChanges(mine, [{ type: "upsert", weight: apple }]);
    const deleted = { type: "delete", externalId: external.externalId } as const;
    await importWeightChanges(mine, [deleted, deleted, { type: "upsert", weight: external }]);
    expect(await mine.list("weight")).toEqual(expect.arrayContaining([manual, expect.objectContaining({ external: expect.objectContaining({ provider: "healthkit" }) })]));
    await importWeightChanges(mine, [{ ...deleted, provider: "healthkit" }]);
    expect(await mine.list("weight")).toEqual([manual]);
    expect(await other.list("weight")).toHaveLength(1);
  });

  it("includes web logs, revisions, and tombstones after opt-in, scoped to the bearer owner", async () => {
    const owner = "health-owner";
    const scope = store!.owner(owner);
    const person: PlatformPrincipal = { role: "member", subject: owner, email: "health@example.test", products: ["bodyshop"] };
    const request = (suffix = "", principal = person) => handleBodyshopHealth(
      new Request(`https://tools.example.test/api/bodyshop/app/health${suffix}`), async () => principal, store!,
    );
    const log = (food: string) => logFood(scope, { day: "2026-11-03", items: [
      { food, meal: "Dinner", amount: 1, unit: "g", nutrients: { kcal: 9, fiber: null } },
    ] });
    const old = await log("Old entry");
    const { cursor, namespace } = await (await request()).json();
    await correctEntry(scope, old.entries[0]!.id, { amount: 2 });
    const { entries: [entry] } = await log("New entry");
    await correctEntry(scope, entry!.id, { amount: 2 });
    await removeRecord(scope, "entry", entry!.id);
    const position = `?baseline=${cursor}&after=${cursor}`;
    const { changes } = await (await request(position)).json();
    expect(changes.map((row: { id: string }) => row.id)).toEqual([entry!.id, entry!.id, entry!.id]);
    expect(changes[1]).toMatchObject({ revision: 2, food: { nutrients: { kcal: 18, fiber: null } } });
    expect(changes[2]).toMatchObject({ revision: 3, food: null });
    const other = { ...person, subject: "another-health-owner" };
    expect((await (await request(position, other)).json()).changes).toEqual([]);
    expect((await (await request("", other)).json()).namespace).not.toBe(namespace);
  });
});

describe.skipIf(!store)("Health Connect check-in import", () => {
  it("fills only blank values under the authenticated owner and replays without revisions", async () => {
    const owner = "activity-owner";
    const scope = store!.owner(owner);
    const other = store!.owner("other-activity-owner");
    const person: PlatformPrincipal = { role: "member", subject: owner, email: "activity@example.test", products: ["bodyshop"] };
    const day = "2026-11-25";
    const send = (checkIns: unknown) => handleBodyshopHealth(new Request("https://tools.example.test/api/bodyshop/app/health", {
      method: "POST", body: JSON.stringify({ checkIns }),
    }), async () => person, store!);
    await updateDay(scope, { day, steps: 0, notes: "Manual check-in" });
    expect((await send([{ day, steps: 5000, sleep: 7.5 }])).status).toBe(204);
    const [checkIn] = await scope.list("checkin");
    expect(checkIn).toMatchObject({ steps: 0, sleep: 7.5, notes: "Manual check-in" });
    expect((await send([{ day, steps: 6000, sleep: 8 }])).status).toBe(204);
    expect(await scope.history("checkin", checkIn!.id)).toHaveLength(2);
    expect(await other.list("checkin")).toEqual([]);
    const wakeDay = "2026-11-26";
    await send([{ day: wakeDay, sleep: 3, sleepProvider: "healthkit" }]);
    await send([{ day: wakeDay, sleep: 7.5, sleepProvider: "healthkit" }]);
    const [night] = await scope.list("checkin", { from: wakeDay, to: wakeDay });
    expect(night?.sleep).toBe(7.5);
    await updateDay(scope, { day: wakeDay, sleep: 8 });
    await send([{ day: wakeDay, sleep: 6, sleepProvider: "healthkit" }]);
    expect((await scope.list("checkin", { from: wakeDay, to: wakeDay }))[0]?.sleep).toBe(8);
    expect((await send([{ day: "2026-02-31", steps: 5000 }])).status).toBe(400);
  });
});

describe.skipIf(!store)("native food library", () => {
  const who: PlatformPrincipal = { role: "admin", subject: "food-library-person", email: "tester@example.test" };
  const day = "2026-11-25";
  it("replays a combined scan once and rolls back a refused diary entry", async () => {
    const kitchens = kitchenStore(sql!);
    const kitchen = await kitchens.admin(who).create("Scan " + randomUUID());
    const opened = await kitchens.open(who, kitchen.id);
    const action = { type: "scan.log", requestId: randomUUID(), kitchenId: kitchen.id, day, meal: "Lunch", time: null, amount: 25, stock: 180,
      scan: { name: "Tofu", unit: "g", product: { code: "12345678", brand: "Brand", quantity: "200 g" }, nutrition: { kcal: 160, carbs: 4, protein: 16, fat: 8, fiber: 2 } },
      range: 0.1, notes: "Private estimate" } as const;
    await applyFoodLibraryAction(store!, kitchens, who, action);
    await applyFoodLibraryAction(store!, kitchens, who, action);
    expect(await opened.stock()).toMatchObject([{ amount: 180 }]);
    expect(await opened.ingredients()).toMatchObject([{ product: action.scan.product, nutrition: action.scan.nutrition, notes: "" }]);
    expect(await store!.owner(who.subject).list("entry")).toMatchObject([{ amount: 25, range: 0.1, fiberRange: 0.1, notes: "Private estimate", reference: { nutrients: { kcal: 40, fiber: 0.5 } } }]);
    await expect(applyFoodLibraryAction(store!, kitchens, who, { ...action, requestId: randomUUID(), scan: { ...action.scan, nutrition: { ...action.scan.nutrition, kcal: null } } })).rejects.toThrow("calories");
    expect(await opened.stock()).toMatchObject([{ amount: 180 }]);
    expect(await opened.ingredients()).toMatchObject([{ nutrition: { kcal: 160 } }]);
  });

  it("copies only confirmed ingredient facts and preserves earlier diary revisions", async () => {
    const kitchens = kitchenStore(sql!);
    const kitchen = await kitchens.admin(who).create("Templates " + randomUUID());
    const opened = await kitchens.open(who, kitchen.id);
    const body = store!.owner(who.subject);
    const food = await saveFood(body, { name: "Bread", amount: 50, unit: "g", nutrients: { kcal: 120, fiber: 4 }, range: 0.2, notes: "Personal note" });
    await body.save([{ kind: "template", record: { id: randomUUID(), template: "Breakfast", aliases: [], order: 1, food: food.name, amount: 75, unit: "g", quantity: "Fixed", meal: "Breakfast", effectiveFrom: day, notes: "Private" } }]);
    const { entries } = await logMeal(body, { template: "Breakfast", day });
    const before = await body.history("entry", entries[0]!.id);
    const lines = templateRecipe([{ part: food.name, unit: "g", amount: 75 }], [food], []);
    const action = { type: "template.convert", name: "Breakfast", template: "Breakfast", day, lines, kitchenId: kitchen.id, requestId: randomUUID() } as const;
    await expect(applyFoodLibraryAction(store!, kitchens, who, { ...action, lines: [{ ...lines[0]!, amount: 5 }] })).rejects.toThrow("changed");
    expect(await body.list("template")).toHaveLength(1);
    expect(await opened.ingredients()).toEqual([]);
    await applyFoodLibraryAction(store!, kitchens, who, action);
    expect(await body.list("template")).toEqual([]);
    expect(await opened.recipes()).toMatchObject([{ name: "Breakfast", servings: 1, lines: [{ amount: 75, note: "" }] }]);
    expect(await opened.ingredients()).toMatchObject([{ name: "Bread", nutrition: { kcal: 240, fiber: 8 }, notes: "" }]);
    expect(await body.history("entry", entries[0]!.id)).toEqual(before);
  });
});
