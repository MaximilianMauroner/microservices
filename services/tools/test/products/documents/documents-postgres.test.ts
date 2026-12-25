import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { createMarkdownShareRepository, documentChangeKey } from "../../../products/documents/repository.js";

/** Runs only against a confirmed, disposable loopback PostgreSQL. */
function loopbackDatabaseUrl(url: string | undefined) {
  if (!url) return undefined;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
  return url;
}
const databaseUrl = loopbackDatabaseUrl(process.env.TEST_DATABASE_URL);
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 2 }) : undefined;
const repository = sql ? createMarkdownShareRepository(databaseUrl!) : undefined as never;

beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`
      select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`
      select sentinel_value value from public.tools_runtime_test_sentinel
      where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate tools.markdown_documents cascade`; });
});

afterAll(async () => { await repository?.close(); await sql?.end(); });

describe.skipIf(!sql)("document repository", () => {
  const create = () => repository.create({ requestId: crypto.randomUUID(), filename: "a.md", format: "markdown", markdown: "hello" }, "owner");
  const insert = (text: string) => [{ stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text }] } }];

  it("wakes viewers only for a presence change they can see", async () => {
    const { token } = await create();
    let wakes = 0;
    const listener = await sql!.listen("markdown_share", (key) => { if (key === documentChangeKey(token)) wakes += 1; });
    const woken = async (change: () => Promise<unknown>) => {
      const before = wakes;
      await change();
      // A later notification on the same channel arrives after every earlier one.
      await new Promise<void>((resolve) => { void sql!.listen("markdown_share_flush", () => resolve()).then(() => sql!.notify("markdown_share_flush", "")); });
      return wakes - before;
    };
    const beat = (name = "A") => repository.touch(token, { sessionId: "s", userId: "u", name });
    const online = async () => (await repository.updates(token, 0)).presence.map((entry) => [entry.name, entry.online]);

    expect(await woken(() => beat())).toBe(1);
    expect(await woken(() => beat())).toBe(0);
    expect(await online()).toEqual([["A", true]]);
    const [{ touched_at }] = await sql!`select touched_at from tools.markdown_presence`;
    expect((await repository.updates(token, 0)).nextLapse).toBe(Number(touched_at) + 45_000);
    expect(await woken(() => beat("B"))).toBe(1);
    expect(await woken(() => repository.leave(token, "s"))).toBe(1);
    expect(await online()).toEqual([["B", false]]);
    expect((await repository.updates(token, 0)).nextLapse).toBeUndefined();
    expect(await woken(() => beat("B"))).toBe(1);
    await sql!`update tools.markdown_presence set touched_at = touched_at - 45000`;
    expect(await online()).toEqual([["B", false]]);
    expect(await woken(() => beat("B"))).toBe(1);
    expect(await online()).toEqual([["B", true]]);
    await listener.unlisten();
  });

  it("edits, checkpoints, compares, pins and reopens a document", async () => {
    const { token } = await create();
    const first = await repository.checkpoint(token, "A");
    expect(await repository.submit(token, { version: 0, clientId: "c", steps: insert("well ") })).toMatchObject({ status: "synced", version: 1 });
    const second = await repository.checkpoint(token, "A");
    const compared = await repository.compare(token, first._id, second._id);
    expect([compared.older.markdown, compared.newer.markdown]).toEqual(["hello", "well hello"]);
    expect(await repository.setPinned(token, true)).toMatchObject({ token, filename: "a.md", pinned: true });
    expect(await repository.updates(token, 0)).toMatchObject({ version: 1, clientIds: ["c"], document: { pinned: true }, checkpoints: [{ version: 1 }, { version: 0 }] });
    expect(JSON.stringify((await repository.open(token))?.content)).toContain("well hello");
  });

  it("refuses every operation on an expired document", async () => {
    const { token } = await create();
    await sql!`update tools.markdown_documents set expires_at = 1`;
    expect(await repository.open(token)).toBeNull();
    for (const operation of [() => repository.updates(token, 0), () => repository.touch(token, { sessionId: "s", userId: "u", name: "A" }), () => repository.leave(token, "s"), () => repository.setPinned(token, true), () => repository.checkpoint(token, "A")]) {
      await expect(operation()).rejects.toThrow("does not exist or has expired");
    }
  });
});
