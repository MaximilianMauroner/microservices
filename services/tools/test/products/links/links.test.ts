import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { classifyRoute } from "#security";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { isRobot, isScheduled, normalizeSlug, normalizeTargetUrl, recentVisitDays, visitDay, parseShortLinkInput, parseShortLinkUpdate, ShortLinkInputError, shortLinkUrl } from "../../../products/links/domain.js";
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

describe("publish time", () => {
  const input = { slug: "x", targetUrl: "https://example.com/" };

  it("accepts a UTC moment or nothing", () => {
    expect(parseShortLinkInput({ ...input, publishAt: "2026-12-26T08:00:00Z" }).publishAt).toBe("2026-12-26T08:00:00.000Z");
    for (const none of [undefined, null, ""]) expect(parseShortLinkInput({ ...input, publishAt: none })).not.toHaveProperty("publishAt");
    for (const bad of ["2026-12-26T09:00", "2026-13-26T08:00:00Z", "tomorrow", 1]) {
      expect(() => parseShortLinkInput({ ...input, publishAt: bad }), String(bad)).toThrow(ShortLinkInputError);
    }
  });

  it("keeps an unsent time apart from a removed one in an edit", () => {
    expect(parseShortLinkUpdate(input)).toEqual({ ...input, note: "" });
    expect(parseShortLinkUpdate({ ...input, enabled: false }).enabled).toBe(false);
    for (const removed of [null, ""]) expect(parseShortLinkUpdate({ ...input, publishAt: removed }).publishAt).toBeNull();
    expect(parseShortLinkUpdate({ ...input, publishAt: "2026-12-26T08:00:00Z" }).publishAt).toBe("2026-12-26T08:00:00.000Z");
  });

  it("is scheduled only while the link is on and the time is ahead", () => {
    const publishAt = "2026-12-26T08:00:00.000Z";
    expect(isScheduled({ enabled: true, publishAt }, new Date("2026-12-26T07:59:59Z"))).toBe(true);
    expect(isScheduled({ enabled: true, publishAt }, new Date(publishAt))).toBe(false);
    expect(isScheduled({ enabled: false, publishAt }, new Date("2026-12-26T07:00:00Z"))).toBe(false);
    expect(isScheduled({ enabled: true }, new Date(publishAt))).toBe(false);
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

describe("visit counting", () => {
  it("does not count chat previews and search robots", async () => {
    for (const robot of ["WhatsApp/2.23.20.0", "TelegramBot (like TwitterBot)", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)", "facebookexternalhit/1.1", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"]) {
      expect(isRobot(robot), robot).toBe(true);
    }
    for (const person of [null, "", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1", "Mozilla/5.0 (Linux; Android 13; CUBOT P80) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36"]) {
      expect(isRobot(person), String(person)).toBe(false);
    }
    const counts: boolean[] = [];
    const response = await handleShortLink(new Request("https://tools.example/s/a", { headers: { "User-Agent": "WhatsApp/2.23.20.0" } }), "a", async (_slug, count) => { counts.push(count); return "https://example.com/"; });
    expect(response.status).toBe(302);
    expect(counts).toEqual([false]);
  });

  it("uses Vienna days, also across a clock change", () => {
    expect(visitDay(new Date("2026-12-24T22:59:00Z"))).toBe("2026-12-24");
    expect(visitDay(new Date("2026-12-24T23:00:00Z"))).toBe("2026-12-25");
    const days = recentVisitDays(new Date("2026-11-05T12:00:00Z"));
    expect(new Set(days).size).toBe(30);
    expect([days[0], days.at(-1)]).toEqual(["2026-10-07", "2026-11-05"]);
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
  }, async () => { await sql`truncate tools.short_links cascade`; });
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
    expect(renamed).toMatchObject({ slug: "nat27", clicks: 2, targetUrl: "https://example.com/new" });
    expect(await links.resolve("nat27_wow", true)).toBeUndefined();

    expect(await links.delete("nat27")).toBe(true);
    expect(await links.delete("nat27")).toBe(false);
    await expect(links.update("nat27", { slug: "nat27", targetUrl: "https://example.com", note: "", enabled: true })).rejects.toThrow("no longer exists");
  });
});

describe.skipIf(!sql)("an outdated links page", () => {
  it("cannot delete, switch or edit a different link that reuses the address", async () => {
    const links = shortLinkRepository(sql!);
    const input = { slug: "party", targetUrl: "https://example.com/first", note: "", enabled: true };
    await links.create(input);
    // A row made in the database has microseconds, which the page never sees.
    await sql!`update tools.short_links set created_at = '2026-12-01T10:00:00.123456Z' where slug = 'party'`;
    const shown = (await links.list())[0]!.createdAt;
    await links.update("party", { ...input, slug: "old-party" }, shown);
    await links.create({ ...input, targetUrl: "https://example.com/second" });

    expect(await links.delete("party", shown)).toBe(false);
    await expect(links.setEnabled("party", false, shown)).rejects.toThrow("no longer exists");
    await expect(links.update("party", { ...input, note: "stale" }, shown)).rejects.toThrow("no longer exists");
    expect(await links.resolve("party", false)).toBe("https://example.com/second");
    expect(await links.resolve("old-party", false)).toBe("https://example.com/first");
    expect(await links.setEnabled("old-party", false, shown)).toMatchObject({ enabled: false });
    expect(await links.delete("old-party", shown)).toBe(true);
  });
});

describe.skipIf(!sql)("the links list", () => {
  it("shows every link, so the oldest of many can still be paused", async () => {
    const links = shortLinkRepository(sql!);
    await sql!`insert into tools.short_links (slug, target_url, note, enabled, clicks, created_at, updated_at)
      select 'link-' || i, 'https://example.com/' || i, '', true, 0, '2026-12-01'::timestamptz + i * interval '1 second', now() from generate_series(1, 1001) i`;
    const all = await links.list();
    expect(all).toHaveLength(1001);
    const oldest = all.at(-1)!;
    expect(oldest.slug).toBe("link-1");
    await links.setEnabled(oldest.slug, false, oldest.createdAt);
    expect(await links.resolve("link-1", true)).toBeUndefined();
  });
});

describe.skipIf(!sql)("scheduled links", () => {
  it("open at their publish time, not before, and only while on", async () => {
    const links = shortLinkRepository(sql!);
    const input = { slug: "soon", targetUrl: "https://example.com/", note: "", enabled: true, publishAt: "2026-12-26T08:00:00.000Z" };
    const before = new Date("2026-12-26T07:59:59.999Z");
    const due = new Date(input.publishAt);
    expect(await links.create(input)).toMatchObject({ publishAt: input.publishAt });
    for (const count of [true, false]) {
      expect(await links.resolve("soon", count, before)).toBeUndefined();
      expect(await links.resolve("soon", count, due)).toBe(input.targetUrl);
    }
    expect((await links.list(due))[0]).toMatchObject({ clicks: 2, publishAt: input.publishAt });

    await links.update("soon", { ...input, enabled: false });
    expect(await links.resolve("soon", true, due)).toBeUndefined();
    const { publishAt: _, ...untouched } = input;
    expect(await links.update("soon", { ...untouched, note: "edited" })).toMatchObject({ note: "edited", publishAt: input.publishAt });
    expect(await links.setEnabled("soon", false)).toMatchObject({ enabled: false, note: "edited", publishAt: input.publishAt });
    expect(await links.setEnabled("soon", true)).toMatchObject({ enabled: true, publishAt: input.publishAt });
    await links.setEnabled("soon", false);
    const { enabled: __, ...noteOnly } = untouched;
    expect(await links.update("soon", { ...noteOnly, note: "still paused" })).toMatchObject({ enabled: false, note: "still paused" });
    await links.setEnabled("soon", true);
    await expect(links.setEnabled("gone", true)).rejects.toThrow("no longer exists");
    expect(await links.update("soon", { ...untouched, publishAt: null })).not.toHaveProperty("publishAt");
    expect(await links.resolve("soon", true, before)).toBe(input.targetUrl);
  });
});

describe.skipIf(!sql)("daily visits", () => {
  it("counts per Vienna day, survives a rename and goes with the link", async () => {
    const links = shortLinkRepository(sql!);
    const input = { slug: "a", targetUrl: "https://example.com/", note: "", enabled: true };
    await links.create(input);
    await links.resolve("a", true, new Date("2026-11-01T12:00:00Z"));
    await Promise.all(Array.from({ length: 5 }, () => links.resolve("a", true, new Date("2026-12-24T22:59:00Z"))));
    await links.resolve("a", true, new Date("2026-12-24T23:00:00Z"));
    await links.resolve("a", false, new Date("2026-12-24T23:00:00Z"));

    await links.update("a", { ...input, slug: "b" });
    const [link] = await links.list(new Date("2026-12-25T12:00:00Z"));
    expect(link).toMatchObject({ slug: "b", clicks: 7 });
    expect(link!.recent).toHaveLength(30);
    expect(link!.recent.slice(-3)).toEqual([{ day: "2026-12-23", visits: 0 }, { day: "2026-12-24", visits: 5 }, { day: "2026-12-25", visits: 1 }]);
    expect(link!.recent.reduce((sum, { visits }) => sum + visits, 0)).toBe(6);

    await links.update("b", { ...input, slug: "b", enabled: false });
    expect(await links.resolve("b", true, new Date("2026-12-25T12:00:00Z"))).toBeUndefined();
    const [paused] = await links.list(new Date("2026-12-25T12:00:00Z"));
    expect(paused).toMatchObject({ clicks: 8, lastClickedAt: "2026-12-25T12:00:00.000Z" });
    expect(paused!.recent.at(-1)!.visits).toBe(2);

    await links.delete("b");
    expect(await sql!`select 1 from tools.short_link_days`).toHaveLength(0);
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
