import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { fetchOpenFoodFactsPage, kitchenCatalog, parseBillaList, parseOpenFoodFactsPage } from "../../../products/kitchen/catalog.js";

/** Runs only against a confirmed, disposable loopback PostgreSQL. */
const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;

const products = (page: number, length = 100) => Array.from({ length }, (_, index) => ({ code: String(10_000_000 + page * 1000 + index), product_name: `Brot ${page}-${index}`, nutriments: { "energy-kcal_100g": 250 } }));

describe("the end of a source", () => {
  it("is only where its own count says", () => {
    expect(parseOpenFoodFactsPage({ count: 250, products: products(3, 50) }, 3).last).toBe(true);
    expect(parseOpenFoodFactsPage({ count: 200, products: products(2) }, 2).last).toBe(true);
    expect(parseOpenFoodFactsPage({ count: 0, products: [] }, 1).last).toBe(true);
    expect(parseOpenFoodFactsPage({ count: 5000, products: products(3) }, 3).last).toBe(false);
    expect(() => parseOpenFoodFactsPage({ count: 5000, products: [] }, 3)).toThrow("only 0 products on page 3");
    expect(() => parseBillaList({ total: 5000, results: [{ sku: "1" }] }, 2)).toThrow("only 1 products on page 2");
    expect(() => parseOpenFoodFactsPage({ count: 250, products: [] }, 3)).toThrow("only 0 products on page 3");
    expect(() => parseOpenFoodFactsPage({ count: 250, products: products(3, 49) }, 3)).toThrow("only 49 products on page 3");
    // Products were removed while the refresh ran, so the list now ends before this page.
    expect(parseOpenFoodFactsPage({ count: 200, products: [] }, 3).last).toBe(true);
    expect(parseBillaList({ total: 51, results: [{ sku: "1" }] }, 2).last).toBe(true);
  });
});

describe.skipIf(!sql)("a refresh that gets an empty page", () => {
  beforeEach(async () => {
    await withVerifiedDisposableDatabase({
      readRelationKind: async () => (await sql!<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
      readValue: async () => (await sql!<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
    }, async () => { await sql!`truncate tools.kitchen_catalog_products, tools.kitchen_catalog_refresh`; });
  });
  afterAll(async () => { await sql?.end(); });

  it.each([2, 3])("keeps its products when that is page %i of 3, and asks for it again", async (broken) => {
    let empty = false;
    const answer = (async (url: URL) => {
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json({ count: 250, products: empty && page === broken ? [] : products(page, page === 3 ? 50 : 100) });
    }) as unknown as typeof fetch;
    const catalog = kitchenCatalog(sql!, [{ id: "open-food-facts", refreshEveryMs: 1000, pagesPerRun: 10, pauseMs: 0, fetchPage: (page, signal) => fetchOpenFoodFactsPage(page, signal, answer) }]);
    const count = async () => (await sql!<{ count: number }[]>`select count(*)::int count from tools.kitchen_catalog_products`)[0]!.count;
    const at = (seconds: number) => ({ now: () => new Date(Date.UTC(2026, 11, 1) + seconds * 1000) });
    await catalog.refresh(at(0));
    expect(await count()).toBe(250);

    empty = true;
    const failed = await catalog.refresh(at(60)).then(() => undefined, (error: AggregateError) => error);
    expect(await count()).toBe(250);
    expect(await sql!`select next_page from tools.kitchen_catalog_refresh`).toEqual([{ next_page: broken }]);
    expect(failed?.errors[0]).toMatchObject({ message: expect.stringContaining(`page ${broken}`) });

    empty = false;
    expect(await catalog.refresh(at(120))).toEqual({ "open-food-facts": { status: "finished", products: 250 } });
  });
});
