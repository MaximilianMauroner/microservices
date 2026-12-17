import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { classifyRoute } from "#security";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { normalizeSlug, normalizeTargetUrl, parseShortLinkInput, ShortLinkInputError, shortLinkUrl } from "../../../products/links/domain.js";
import { handleShortLink } from "../../../products/links/redirect-handler.js";
import { shortLinkRepository } from "../../../products/links/repository.js";

describe("short link input", () => {
  it("accepts lowercase slugs with digits, hyphens and underscores, case-insensitively", () => {
    expect(normalizeSlug("nat27_wow")).toBe("nat27_wow");
    expect(normalizeSlug("  NAT27_Wow ")).toBe("nat27_wow");
    expect(normalizeSlug("a")).toBe("a");
    for (const bad of ["", "-start", "_start", "has space", "slash/inside", "dots.no", "ä", "x".repeat(64)]) {
      expect(() => normalizeSlug(bad), bad).toThrow(ShortLinkInputError);
    }
  });

  it("keeps only absolute web addresses and adds https to a bare host", () => {
    expect(normalizeTargetUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(normalizeTargetUrl("example.com/page")).toBe("https://example.com/page");
    for (const bad of ["", "javascript:alert(1)", "data:text/html,hi", "ftp://example.com", "https://user:pw@example.com", `https://example.com/${"a".repeat(2048)}`]) {
      expect(() => normalizeTargetUrl(bad), bad).toThrow(ShortLinkInputError);
    }
  });

  it("refuses a link that points to another short link on the same site", () => {
    expect(() => normalizeTargetUrl("https://tools.example/s/other", "https://tools.example")).toThrow(ShortLinkInputError);
    expect(() => normalizeTargetUrl("http://www.tools.example/S/other", "https://tools.example")).toThrow(ShortLinkInputError);
    expect(normalizeTargetUrl("https://tools.example/share", "https://tools.example")).toBe("https://tools.example/share");
  });

  it("parses a full input and builds the public address", () => {
    expect(parseShortLinkInput({ slug: "Nat27_Wow", targetUrl: "example.com", note: " party " })).toEqual({ slug: "nat27_wow", targetUrl: "https://example.com/", note: "party", enabled: true });
    expect(parseShortLinkInput({ slug: "x", targetUrl: "https://example.com", enabled: false }).enabled).toBe(false);
    expect(shortLinkUrl("https://www.tools.mauroner.net/", "nat27_wow")).toBe("https://www.tools.mauroner.net/s/nat27_wow");
  });
});

describe("short link routing", () => {
  it("lets anyone follow /s/:slug but keeps management private", () => {
    expect(classifyRoute("/s/nat27_wow", "GET")).toEqual({ kind: "public" });
    expect(classifyRoute("/s/nat27_wow", "HEAD")).toEqual({ kind: "public" });
    expect(classifyRoute("/S/nat27_wow", "GET")).toEqual({ kind: "public" });
    expect(classifyRoute("/s/nat27_wow", "POST")).toEqual({ kind: "human-session" });
    expect(classifyRoute("/s/a/b", "GET")).toEqual({ kind: "human-session" });
    expect(classifyRoute("/links", "GET")).toEqual({ kind: "human-session" });
  });

  it("redirects an enabled link temporarily and counts only GET visits", async () => {
    const calls: [string, boolean][] = [];
    const resolve = async (slug: string, count: boolean) => { calls.push([slug, count]); return slug === "nat27_wow" ? "https://example.com/party" : undefined; };

    const found = await handleShortLink(new Request("https://tools.example/s/NAT27_WOW"), "NAT27_WOW", resolve);
    expect(found.status).toBe(302);
    expect(found.headers.get("location")).toBe("https://example.com/party");
    expect(found.headers.get("cache-control")).toBe("no-store");
    expect(found.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    await handleShortLink(new Request("https://tools.example/s/nat27_wow", { method: "HEAD" }), "nat27_wow", resolve);
    expect(calls).toEqual([["nat27_wow", true], ["nat27_wow", false]]);

    const missing = await handleShortLink(new Request("https://tools.example/s/nope"), "nope", resolve);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("This link does not exist");
    expect(missing.headers.get("content-security-policy")).toContain("default-src 'none'");

    const invalid = await handleShortLink(new Request("https://tools.example/s/%E0%A4%A"), "%E0%A4%A", resolve);
    expect(invalid.status).toBe(404);
    expect(calls).toHaveLength(3);
  });
});

/** The database suite runs only against a confirmed, disposable loopback PostgreSQL. */
function loopbackDatabaseUrl(url: string | undefined) {
  if (!url) return undefined;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
  return url;
}
const databaseUrl = loopbackDatabaseUrl(process.env.TEST_DATABASE_URL);
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.short_links`; });
});

afterAll(async () => { await sql?.end(); });

describe.skipIf(!sql)("short link repository", () => {
  it("creates, resolves, counts, pauses, renames and deletes a link", async () => {
    const links = shortLinkRepository(sql!);
    await links.create({ slug: "nat27_wow", targetUrl: "https://example.com/party", note: "Party", enabled: true });
    await expect(links.create({ slug: "nat27_wow", targetUrl: "https://example.com/other", note: "", enabled: true })).rejects.toThrow("already taken");

    expect(await links.resolve("nat27_wow", true)).toBe("https://example.com/party");
    expect(await links.resolve("nat27_wow", false)).toBe("https://example.com/party");
    expect(await links.resolve("missing", true)).toBeUndefined();
    const [counted] = await links.list();
    expect(counted).toMatchObject({ slug: "nat27_wow", clicks: 1, note: "Party", enabled: true });
    expect(counted?.lastClickedAt).toBeDefined();

    await links.update("nat27_wow", { slug: "nat27_wow", targetUrl: "https://example.com/party", note: "Party", enabled: false });
    expect(await links.resolve("nat27_wow", true)).toBeUndefined();

    await links.create({ slug: "taken", targetUrl: "https://example.com/t", note: "", enabled: true });
    await expect(links.update("nat27_wow", { slug: "taken", targetUrl: "https://example.com/party", note: "", enabled: true })).rejects.toThrow("already taken");
    const renamed = await links.update("nat27_wow", { slug: "nat27", targetUrl: "https://example.com/new", note: "", enabled: true });
    expect(renamed).toMatchObject({ slug: "nat27", clicks: 1, targetUrl: "https://example.com/new" });
    expect(await links.resolve("nat27_wow", true)).toBeUndefined();

    expect(await links.delete("nat27")).toBe(true);
    expect(await links.delete("nat27")).toBe(false);
    await expect(links.update("nat27", { slug: "nat27", targetUrl: "https://example.com", note: "", enabled: true })).rejects.toThrow("no longer exists");
  });
});

describe("reserved short links", () => {
  it("are valid inputs, so the schema push never violates the table checks", async () => {
    const { RESERVED_SHORT_LINKS } = await import("../../../products/links/reserved.js");
    expect(RESERVED_SHORT_LINKS.map((link) => link.slug)).toContain("nat27_wow");
    for (const link of RESERVED_SHORT_LINKS) expect(parseShortLinkInput(link, "https://tools.mauroner.net")).toEqual(link);
  });
});

describe.skipIf(!sql)("reserved short links in the schema push", () => {
  it("creates a missing reserved link paused and keeps an edited one unchanged", async () => {
    const { reconcileRuntimeSchema } = await import("../../../platform/database/runtime-schema-reconciliation.js");
    const links = shortLinkRepository(sql!);
    await reconcileRuntimeSchema(sql!);
    expect((await links.list()).find((link) => link.slug === "nat27_wow")).toMatchObject({ enabled: false, clicks: 0 });
    expect(await links.resolve("nat27_wow", true)).toBeUndefined();

    await links.update("nat27_wow", { slug: "nat27_wow", targetUrl: "https://example.com/party", note: "", enabled: true });
    await reconcileRuntimeSchema(sql!);
    expect(await links.resolve("nat27_wow", true)).toBe("https://example.com/party");
  });
});
