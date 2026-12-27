import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DISPOSABLE_DATABASE_SENTINEL, withVerifiedDisposableDatabase } from "../../../platform/database/postgres-push-guard.js";
import { backfillArtifactMetadata } from "../../../products/publisher/artifact-backfill.js";
import { createMetadataBackedUploadStorage } from "../../../products/publisher/postgres-storage.js";
import { htmlKey, type UploadBodyStorage } from "../../../products/publisher/storage.js";

/** Runs only against a confirmed, disposable loopback PostgreSQL. */
const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) throw new Error("TEST_DATABASE_URL must point at a loopback PostgreSQL.");
const sql = databaseUrl && process.env.TOOLS_TEST_DATABASE_CONFIRM === "tools-platform-test" ? postgres(databaseUrl, { max: 4, connection: { application_name: "interrupted-update-test" } }) : undefined;

/** The bucket. `down` counts the calls that still fail. */
const stored = new Map<string, Buffer>();
let down = 0, damaged = false, during: (() => Promise<unknown>) | undefined, beforeDelete: (() => Promise<unknown>) | undefined, arrived: (() => Promise<unknown>) | undefined;
const call = () => { if (down > 0) { down--; throw new Error("The bucket does not answer."); } };
const bodies = {
  async putHtml(id: string, path: string, _: unknown, options: { objectKey?: string }) { const run = during; during = undefined; await run?.(); call(); stored.set(options.objectKey ?? htmlKey(id), damaged ? Buffer.from("half") : await readFile(path)); const next = arrived; arrived = undefined; await next?.(); if (damaged) throw new Error("The file arrived damaged."); },
  async getHtml(id: string, options: { objectKey?: string } = {}) {
    call();
    const body = stored.get(options.objectKey ?? htmlKey(id));
    return body ? { body: Readable.from([body]), bytes: body.length, sha256: createHash("sha256").update(body).digest("hex"), lastModified: new Date() } : null;
  },
  async deleteUpload(id: string, options: { objectKey?: string } = {}) { const run = beforeDelete; beforeDelete = undefined; await run?.(); call(); stored.delete(options.objectKey ?? htmlKey(id)); }
} as unknown as UploadBodyStorage;

const id = "p".repeat(32), other = "o".repeat(32);
let folder: string;
beforeEach(async () => {
  if (!sql) return;
  await withVerifiedDisposableDatabase({
    readRelationKind: async () => (await sql<{ kind: string }[]>`select c.relkind::text kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = ${DISPOSABLE_DATABASE_SENTINEL.relation}`)[0]?.kind,
    readValue: async () => (await sql<{ value: string }[]>`select sentinel_value value from public.tools_runtime_test_sentinel where sentinel_key = ${DISPOSABLE_DATABASE_SENTINEL.key}`)[0]?.value,
  }, async () => { await sql`truncate artifacts.objects, artifacts.operations, artifacts.upload_sessions cascade`; });
  stored.clear(); down = 0; damaged = false; during = beforeDelete = arrived = undefined;
  folder = await mkdtemp(join(tmpdir(), "interrupted-update-"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); if (folder) await rm(folder, { recursive: true }); });
afterAll(async () => { await sql?.end(); });

describe.skipIf(!sql)("a page whose update was interrupted", () => {
  const storage = sql ? createMetadataBackedUploadStorage(bodies, sql) : undefined as never;
  const mine = sql ? storage.owner("owner") : undefined as never;
  async function put(text: string, page = id, as = mine) {
    const path = join(folder, "page.html"), body = Buffer.from(text);
    await writeFile(path, body);
    await as.putHtml(page, path, { originalName: "page.html", bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });
  }
  async function read(page = id) {
    const html = await storage.getHtml(page);
    if (!html) return null;
    const chunks: Buffer[] = [];
    for await (const chunk of html.body) chunks.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks).toString();
  }
  const pending = () => sql!<{ operation_kind: string; seconds: number }[]>`select operation_kind, extract(epoch from lease_until - now())::int seconds from artifacts.operations`;
  /** The bucket fails while it writes and while the server checks what arrived. */
  async function interrupt(text = "new", page = id) { down = 2; await expect(put(text, page)).rejects.toThrow("bucket"); expect(down).toBe(0); }
  const later = () => sql!`update artifacts.operations set lease_until = now() - interval '1 second'`;

  it("can be revoked as soon as the bucket works again", async () => {
    await put("old");
    await interrupt();
    expect(await read()).toBe("old");
    await mine.deleteUpload(id);
    expect(await read()).toBeNull();
    expect(await pending()).toEqual([]);
    expect(stored.size).toBe(0);
    // What the update may have left in the bucket goes with the other failed uploads.
    expect(await sql!`select state, target_id from artifacts.upload_sessions`).toEqual([{ state: "failed", target_id: id }]);
  });

  it("is hidden also while the bucket is still down, and a second try removes the file", async () => {
    await put("old");
    await interrupt();
    down = 1;
    await expect(mine.deleteUpload(id)).rejects.toThrow("bucket");
    expect(await read()).toBeNull();
    await mine.deleteUpload(id);
    expect([await pending(), stored.size]).toEqual([[], 0]);
  });

  it("stays revoked when the update still goes on", async () => {
    await put("old");
    during = () => mine.deleteUpload(id);
    await expect(put("new")).rejects.toThrow();
    expect(await read()).toBeNull();
    expect(await pending()).toEqual([]);
  });

  it("can be updated again after a minute", async () => {
    await put("old");
    await interrupt();
    expect((await pending())[0]!.seconds).toBeLessThanOrEqual(60);
    await later();
    await put("newer");
    expect(await read()).toBe("newer");
  });

  it("does not break other pages while its recovery fails", async () => {
    await put("old");
    await put("fine", other);
    await interrupt();
    await later();
    down = 1;
    expect(await read(other)).toBe("fine");
    expect((await pending())[0]!.seconds).toBeLessThanOrEqual(60);
  });

  it("cannot be revoked by someone else who asked just before it was published", async () => {
    await put("first");
    // The page is not there yet when the other person asks, and appears while their revoke waits.
    await sql!`update artifacts.objects set id = 'hidden' where id = ${id}`;
    let revoked: Promise<void> | undefined;
    await sql!.begin(async (tx) => {
      await tx`lock table artifacts.operations in access exclusive mode`;
      revoked = storage.owner("someone else").deleteUpload(id);
      await vi.waitFor(async () => expect((await sql!`select 1 from pg_locks where relation = 'artifacts.operations'::regclass and not granted`).length).toBe(1), 5000);
      await tx`update artifacts.objects set id = ${id} where id = 'hidden'`;
    });
    await revoked;
    expect([await read(), await pending(), stored.size]).toEqual(["first", [], 1]);
  });

  it("leaves nothing of a first upload that arrived damaged, and the old page after a damaged update", async () => {
    damaged = true;
    await expect(put("first")).rejects.toThrow("damaged");
    expect([await pending(), stored.size]).toEqual([[], 0]);
    damaged = false;
    await put("old");
    damaged = true;
    await expect(put("new")).rejects.toThrow("damaged");
    expect(await read()).toBe("old");
  });

  it("never deletes the file of another page that a request reads during the recovery", async () => {
    await put("fine", other);
    await interrupt("first");
    stored.set(htmlKey(id), Buffer.from("half"));
    await later();
    expect(await storage.getHtml(other, { objectKey: htmlKey(other) })).not.toBeNull();
    expect([await read(other), stored.size, await pending()]).toEqual(["fine", 1, []]);
  });

  it("never publishes a first upload while a slow recovery removes its file", async () => {
    await put("fine", other);
    await interrupt("first");
    await later();
    // The writer finishes after all, and a second recovery starts, before the first one deletes.
    beforeDelete = async () => { stored.set(htmlKey(id), Buffer.from("first")); await later(); await read(other); };
    await read(other);
    expect(await sql!`select id from artifacts.objects where id = ${id}`).toEqual([]);
    expect(stored.has(htmlKey(id))).toBe(false);
  });

  it("leaves no file of a first upload that its owner revokes before the file has arrived", async () => {
    during = () => mine.deleteUpload(id);
    await expect(put("first")).rejects.toThrow("no longer owned");
    expect([await read(), await pending(), stored.size]).toEqual([null, [], 0]);
  });

  it("stays hidden when the metadata import of a deployment lists its file during the delete", async () => {
    const listed = () => sql!`insert into artifacts.objects (id, owner_subject, kind, filename, content_type, bytes, object_key, created_at, updated_at)
      values (${id}, 'admin', 'html', 'page.html', 'text/html', 5, ${htmlKey(id)}, now(), now()) on conflict (id) do nothing`;
    const visible = () => sql!`select id from artifacts.objects where revoked_at is null`;
    await interrupt("first");
    stored.set(htmlKey(id), Buffer.from("first"));
    beforeDelete = listed;
    await mine.deleteUpload(id);
    expect([await visible(), await pending(), stored.size]).toEqual([[], [], 0]);
    // The same while the failed upload itself removes what it stored after the revoke.
    await sql!`delete from artifacts.objects`;
    during = async () => { await mine.deleteUpload(id); beforeDelete = listed; };
    await expect(put("first")).rejects.toThrow("no longer owned");
    expect([await visible(), await pending(), stored.size]).toEqual([[], [], 0]);
  });

  it("lists no file that is deleted or still uploaded while a deployment imports the metadata", async ({ signal }) => {
    const [gone, going, busy, kept] = ["g", "h", "b", "k"].map((letter) => letter.repeat(32)) as [string, string, string, string], looks: string[] = [];
    let revoked: Promise<unknown> | undefined;
    await interrupt("first", busy);
    const bucket = createServer((request, response) => void (async () => {
      const url = new URL(request.url!, "http://bucket"), page = url.pathname.replace("/bucket/pages/", "").replace(".html", "");
      if (url.searchParams.has("list-type")) {
        const pages = url.searchParams.get("prefix") === "pages/" ? [gone, going, busy, kept] : [];
        return response.setHeader("content-type", "application/xml").end(`<ListBucketResult><IsTruncated>false</IsTruncated>${pages.map((key) => `<Contents><Key>pages/${key}.html</Key><Size>5</Size></Contents>`).join("")}</ListBucketResult>`);
      }
      looks.push(page);
      if (page === going && !revoked) {
        revoked = storage.owner("admin").deleteUpload(going);
        // Keep the HEAD response pending until the revoke actually waits on the import.
        // An unrelated blocked query must not release the response.
        let finished = false;
        void revoked.then(() => { finished = true; }, () => { finished = true; });
        while (true) {
          const waiting = await sql!`select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and application_name = 'interrupted-update-test'
              and cardinality(pg_blocking_pids(pid)) > 0`;
          if (waiting.length) break;
          // Recorded in `looks`, not thrown: the storage client retries a dropped response and would hide the error.
          if (finished) { looks.push("the revoke did not wait for the import"); break; }
          await delay(10, undefined, { signal });
        }
      }
      if (page === gone) response.statusCode = 404; else response.setHeader("content-length", "5");
      response.end();
    })().catch((error: Error) => response.destroy(error)));
    await new Promise<void>((resolve) => bucket.listen(0, "127.0.0.1", resolve));
    try {
      const env = { DATABASE_URL: databaseUrl, AUTH_ALLOWED_GOOGLE_SUBJECT: "admin", ARTIFACT_S3_BUCKET: "bucket", ARTIFACT_S3_REGION: "local", ARTIFACT_S3_FORCE_PATH_STYLE: "true",
        ARTIFACT_S3_ENDPOINT: `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`, ARTIFACT_S3_ACCESS_KEY_ID: "test", ARTIFACT_S3_SECRET_ACCESS_KEY: "test" } as unknown as NodeJS.ProcessEnv;
      await backfillArtifactMetadata(env);
      await revoked;
      await backfillArtifactMetadata(env);
      // First, so that a revoke that did not wait is reported as such.
      expect(looks).toEqual([gone, going, kept, gone]);
      expect(await sql!`select id from artifacts.objects where revoked_at is null`).toEqual([{ id: kept }]);
      // Only the interrupted upload is still pending, for its own recovery.
      expect(await sql!`select artifact_id, operation_kind from artifacts.operations`).toEqual([{ artifact_id: busy, operation_kind: "put_html" }]);
    } finally { bucket.closeAllConnections(); await new Promise((resolve) => bucket.close(resolve)); }
  });

  it("stays revoked when a deployment imports the metadata right after the file of a revoked first upload arrives", async () => {
    let looks = 0;
    const bucket = createServer((request, response) => {
      const url = new URL(request.url!, "http://bucket");
      if (!url.searchParams.has("list-type")) { looks++; return response.setHeader("content-length", "5").end(); }
      const page = url.searchParams.get("prefix") === "pages/" ? `<Contents><Key>${htmlKey(id)}</Key><Size>5</Size></Contents>` : "";
      return response.setHeader("content-type", "application/xml").end(`<ListBucketResult><IsTruncated>false</IsTruncated>${page}</ListBucketResult>`);
    });
    await new Promise<void>((resolve) => bucket.listen(0, "127.0.0.1", resolve));
    try {
      const env = { DATABASE_URL: databaseUrl, AUTH_ALLOWED_GOOGLE_SUBJECT: "admin", ARTIFACT_S3_BUCKET: "bucket", ARTIFACT_S3_REGION: "local", ARTIFACT_S3_FORCE_PATH_STYLE: "true",
        ARTIFACT_S3_ENDPOINT: `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`, ARTIFACT_S3_ACCESS_KEY_ID: "test", ARTIFACT_S3_SECRET_ACCESS_KEY: "test" } as unknown as NodeJS.ProcessEnv;
      during = () => mine.deleteUpload(id);
      arrived = async () => { expect(stored.size).toBe(1); await backfillArtifactMetadata(env); };
      await expect(put("first")).rejects.toThrow("no longer owned");
      expect([await sql!`select id from artifacts.objects where revoked_at is null`, await pending(), stored.size, looks]).toEqual([[], [], 0, 0]);
    } finally { bucket.closeAllConnections(); await new Promise((resolve) => bucket.close(resolve)); }
  });

  it("leaves nothing behind when the metadata import of a deployment stops in the middle", async () => {
    const page = "s".repeat(32);
    const bucket = createServer((request, response) => {
      if (!request.url!.includes("list-type")) { response.statusCode = 403; return response.end(); }
      return response.setHeader("content-type", "application/xml").end(`<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>pages/${page}.html</Key><Size>5</Size></Contents></ListBucketResult>`);
    });
    await new Promise<void>((resolve) => bucket.listen(0, "127.0.0.1", resolve));
    try {
      const env = { DATABASE_URL: databaseUrl, AUTH_ALLOWED_GOOGLE_SUBJECT: "admin", ARTIFACT_S3_BUCKET: "bucket", ARTIFACT_S3_REGION: "local", ARTIFACT_S3_FORCE_PATH_STYLE: "true",
        ARTIFACT_S3_ENDPOINT: `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`, ARTIFACT_S3_ACCESS_KEY_ID: "test", ARTIFACT_S3_SECRET_ACCESS_KEY: "test" } as unknown as NodeJS.ProcessEnv;
      await expect(backfillArtifactMetadata(env)).rejects.toThrow();
      expect([await sql!`select id from artifacts.objects`, await pending()]).toEqual([[], []]);
    } finally { bucket.closeAllConnections(); await new Promise((resolve) => bucket.close(resolve)); }
  });

  it("tries again when the bucket fails while the file of a revoked first upload is removed", async () => {
    let goOn: (() => void) | undefined, revoked: Promise<void> | undefined;
    during = async () => {
      beforeDelete = () => new Promise<void>((resolve) => { goOn = resolve; });
      revoked = mine.deleteUpload(id);
      await vi.waitFor(() => expect(goOn).toBeDefined());
      beforeDelete = async () => { down = 1; };
    };
    await expect(put("first")).rejects.toThrow("no longer owned");
    goOn!();
    await revoked;
    // The revoke has not finished what the failed upload took over.
    expect(await pending()).toMatchObject([{ operation_kind: "delete" }]);
    stored.set(htmlKey(id), Buffer.from("first"));
    await later();
    expect([await read(), await pending(), stored.size]).toEqual([null, [], 0]);
  });

  it("keeps a first upload that the recovery publishes after all", async () => {
    await put("fine", other);
    // The upload loses its operation to a recovery, which finds the complete file.
    during = async () => { stored.set(htmlKey(id), Buffer.from("first")); await later(); await read(other); };
    await expect(put("first")).rejects.toThrow("no longer owned");
    expect([await read(), await pending(), stored.size]).toEqual(["first", [], 2]);
  });

  it("hides a page whose half-done revoke it takes over", async () => {
    await put("fine", other);
    during = async () => {
      stored.set(htmlKey(id), Buffer.from("first")); await later(); await read(other);
      // What the server version before this one leaves when it stops right after preparing a delete.
      await sql!`insert into artifacts.operations (operation_id, artifact_id, owner_id, owner_subject, lease_until, operation_kind)
        values (gen_random_uuid(), ${id}, gen_random_uuid(), 'owner', now() + interval '6 hours', 'delete')`;
    };
    await expect(put("first")).rejects.toThrow("no longer owned");
    expect([await pending(), [...stored.keys()]]).toEqual([[], [htmlKey(other)]]);
    expect(await sql!`select id from artifacts.objects where revoked_at is null`).toEqual([{ id: other }]);
  });

  it("goes on with other expired files when one of them is revoked during the cleanup", async () => {
    await put("one", other);
    await put("two");
    await sql!`update artifacts.objects set kind = 'file', expires_at = now() - interval '1 hour'`;
    beforeDelete = () => mine.deleteUpload(other);
    await storage.deleteExpiredTemporaryFiles(new Date());
    expect([await pending(), stored.size]).toEqual([[], 0]);
    expect(await sql!`select id from artifacts.objects where revoked_at is null`).toEqual([]);
  });

  it("keeps the file of an upload that is published after someone else asked", async () => {
    stored.set(htmlKey(id), Buffer.from("first"));
    await storage.owner("someone else").deleteUpload(id);
    expect([stored.size, await pending()]).toEqual([1, []]);
  });

  it("cannot be revoked by someone else", async () => {
    // The first upload was interrupted, so there is no page yet that says whose it is.
    await interrupt("first");
    await storage.owner("someone else").deleteUpload(id);
    expect(await pending()).toMatchObject([{ operation_kind: "put_html" }]);
  });
});
