import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { PlatformPrincipal } from "#security";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { type KitchenStore, kitchenStore } from "../../../products/kitchen/repository.js";
import { handleKitchenSync } from "../../../products/kitchen/sync.js";

const member: PlatformPrincipal = { role: "member", subject: "member-subject", email: "member@example.test", products: ["kitchen"] };
const read = (store: KitchenStore, tag?: string, who: PlatformPrincipal | undefined = member) =>
  handleKitchenSync(new Request("https://tools.example.test/api/kitchen/sync", { headers: tag ? { "If-None-Match": tag } : {} }), async () => who, store);

function fakeStore(extras: { id: string }[] = []) {
  const kitchen = { id: "home", name: "Home", mcpEnabled: false, hidden: false, members: [], groups: [] };
  const none = async () => [];
  return { list: async () => [kitchen], open: async () => ({ kitchen, ingredients: none, recipes: none, planFrom: none, stock: none, leftovers: none, storedExtras: async () => extras }) } as unknown as KitchenStore;
}

afterEach(() => { vi.useRealTimers(); });

describe("Kitchen app sync answers", () => {
  it("sends nothing again when the app holds this content, also when a proxy changed the tag's strength", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T12:00:00Z") });
    const full = await read(fakeStore());
    const tag = full.headers.get("etag")!;
    expect(tag).toMatch(/^W\/"[\w-]{43}"$/);
    expect(full.headers.get("content-type")).toBe("application/json");
    for (const held of [tag, tag.slice(2), `"other", ${tag}`]) {
      const same = await read(fakeStore(), held);
      expect([same.status, await same.text(), same.headers.get("etag"), same.headers.get("cache-control")]).toEqual([304, "", tag, "no-store"]);
    }
  });

  it("sends the full kitchen to an app without a tag, after a change, and on a new day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
    const tag = (await read(fakeStore())).headers.get("etag")!;
    const old = await read(fakeStore());
    expect([old.status, old.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await old.json()).toMatchObject({ today: "2026-12-24", kitchens: [{ kitchen: { id: "home" } }] });
    expect((await read(fakeStore([{ id: "milk" }]), tag)).status).toBe(200);
    vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
    const tomorrow = await read(fakeStore(), tag);
    expect([tomorrow.status, (await tomorrow.json()).today]).toEqual([200, "2026-12-25"]);
  });

  it("never answers 304 to a person without access, even with the right tag", async () => {
    const tag = (await read(fakeStore())).headers.get("etag")!;
    const untouched = new Proxy({}, { get: () => { throw new Error("The store must stay closed."); } }) as KitchenStore;
    const request = new Request("https://tools.example.test/api/kitchen/sync", { headers: { "If-None-Match": tag } });
    expect((await handleKitchenSync(request, async () => undefined, untouched)).status).toBe(401);
    expect((await read(untouched, tag, { ...member, products: ["bodyshop"] })).status).toBe(403);
  });
});

/** Runs only against a confirmed, disposable loopback PostgreSQL. */
const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 3 }) : undefined;
afterAll(async () => { await sql?.end(); });

it.skipIf(!sql)("gives the same tag to the same rows, whatever order the database holds them in", async () => {
  const clear = () => withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql!<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql!<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql!`truncate tools.kitchens cascade`; });
  const k = randomUUID(), at = new Date("2026-12-01T10:00:00Z"), day = "2026-12-01";
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  const rows = Array.from({ length: 12 }, (_, i) => [i, randomUUID()] as const);
  const recipe = rows[0]![1];
  const tagOf = async (order: typeof rows) => {
    await clear();
    await sql!`insert into tools.kitchens (id, name, created_at) values (${k}, 'Home', ${at})`;
    for (const [i, id] of order) {
      const name = [..."milk"].map((letter, bit) => i >> bit & 1 ? letter.toUpperCase() : letter).join("");
      await sql!`insert into tools.kitchen_ingredients (id, kitchen_id, name, unit, section, updated_at) values (${id}, ${k}, ${name}, 'g', 'Dairy', ${at})`;
      await sql!`insert into tools.kitchen_stock (kitchen_id, ingredient_id, amount, updated_at) values (${k}, ${id}, 5, ${at})`;
      await sql!`insert into tools.kitchen_recipes (id, kitchen_id, name, servings, updated_at) values (${id}, ${k}, ${name}, 2, ${at})`;
      await sql!`insert into tools.kitchen_extras (id, kitchen_id, name, created_at) values (${id}, ${k}, ${name}, ${at})`;
      await sql!`insert into tools.kitchen_leftovers (id, kitchen_id, name, servings, use_by, created_at) values (${id}, ${k}, ${name}, 2, ${day}, ${at})`;
      await sql!`insert into tools.kitchen_plan_entries (id, kitchen_id, day, meal, recipe_id, servings, created_at) values (${id}, ${k}, ${day}, 'dinner', ${id}, 2, ${at})`;
    }
    for (const [, id] of order) await sql!`insert into tools.kitchen_recipe_lines (kitchen_id, recipe_id, ingredient_id, position, amount) values (${k}, ${recipe}, ${id}, 0, 5)`;
    return (await read(kitchenStore(sql!), undefined, { ...member, role: "admin" })).headers.get("etag");
  };
  expect(await tagOf([...rows].reverse())).toBe(await tagOf(rows));
});
