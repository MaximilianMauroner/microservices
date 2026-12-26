import { pageArtifactMetadata } from "../../../products/publisher/postgres-storage.js";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { ActivityTracker } from "../../../products/publisher/activity-tracker.js";
import { attachPlatformPrincipal, type PlatformPrincipal } from "#security";
import { createFetchApp } from "../../../products/publisher/fetch-app.js";
import type { DirectUploads } from "../../../products/publisher/direct-uploads.js";
import type { CreatedUploadLink, OwnedUploadLinks, UploadLink, UploadLinkListOptions, UploadLinkRepository } from "../../../products/publisher/upload-links.js";
import { RangeNotSatisfiableError } from "../../../products/publisher/storage.js";
import type {
  GetStoredObjectOptions,
  GetTemporaryFileOptions,
  ListUploadsOptions,
  PutHtmlMetadata,
  PutHtmlOptions,
  PutTemporaryFileMetadata,
  StorageOperationOptions,
  StoredHtml,
  StoredTemporaryFile,
  StoredUploadPage,
  UploadStorage
} from "../../../products/publisher/storage.js";

const admin: PlatformPrincipal = { role: "admin", subject: "admin-subject", email: "admin@example.test" };

function signedIn(input: string, init?: RequestInit, principal = admin) {
  return attachPlatformPrincipal(new Request(input, init), principal);
}

class MemoryUploadStorage implements UploadStorage {
  directUploads?: DirectUploads;
  readonly owners: string[] = [];
  readonly pages = new Map<string, { body: Buffer; metadata: PutHtmlMetadata }>();
  readonly files = new Map<string, { body: Buffer; metadata: Omit<PutTemporaryFileMetadata, "expiresAt"> & { expiresAt?: Date } }>();

  async putHtml(id: string, filePath: string, metadata: PutHtmlMetadata, _options?: PutHtmlOptions) {
    const body = await readFile(filePath);
    const project = metadata.project ?? this.pages.get(id)?.metadata.project;
    this.pages.set(id, { body, metadata: { ...metadata, ...(project ? { project } : {}) } });
  }

  async getHtml(id: string, options?: GetStoredObjectOptions): Promise<StoredHtml | null> {
    const page = this.pages.get(id);
    if (!page) return null;
    return {
      body: Readable.from(options?.headOnly ? [] : [page.body]),
      bytes: page.body.length,
      etag: `"sha256-${page.metadata.sha256}"`,
      sha256: page.metadata.sha256,
      lastModified: new Date("2026-01-01T00:00:00.000Z"),
      ...(page.metadata.project ? { project: page.metadata.project } : {})
    };
  }

  async putTemporaryFile(id: string, filePath: string, metadata: PutTemporaryFileMetadata) {
    this.files.set(id, { body: await readFile(filePath), metadata });
  }

  async getTemporaryFile(id: string, options?: GetTemporaryFileOptions): Promise<StoredTemporaryFile | null> {
    const file = this.files.get(id);
    if (!file) return null;
    return {
      body: Readable.from(options?.headOnly ? [] : [file.body]),
      bytes: file.body.length,
      contentType: file.metadata.contentType,
      originalName: file.metadata.originalName,
      ...(file.metadata.expiresAt ? { expiresAt: file.metadata.expiresAt } : {}),
      sha256: file.metadata.sha256,
      lastModified: new Date("2026-01-01T00:00:00.000Z")
    };
  }

  owner(subject: string) {
    this.owners.push(subject);
    return this;
  }

  async listUploads(_asOf: Date, _options: ListUploadsOptions): Promise<StoredUploadPage> {
    return { uploads: [] };
  }

  async updateHtmlProject(id: string, project: string) {
    const page = this.pages.get(id);
    if (!page) return false;
    page.metadata = { ...page.metadata, project };
    return true;
  }

  async updateFileExpiry(id: string, expiresAt: Date | null) {
    const file = this.files.get(id);
    if (!file) return false;
    file.metadata = { ...file.metadata, expiresAt: expiresAt ?? undefined };
    return true;
  }

  async deleteUpload(id: string, _options?: StorageOperationOptions) {
    this.pages.delete(id);
    this.files.delete(id);
  }

  async deleteExpiredTemporaryFiles(_expiresAtOrBefore: Date, _options?: StorageOperationOptions) {
    return 0;
  }
}

class MemoryUploadLinkRepository implements UploadLinkRepository, OwnedUploadLinks {
  readonly owners: string[] = [];
  ownerSubject = "admin-subject";
  readonly token = "u".repeat(43);
  readonly id = "123e4567-e89b-42d3-a456-426614174001";
  link: UploadLink | undefined;
  files: { id: string; filename: string; bytes: number }[] = [];

  async create(expiresAt: Date): Promise<CreatedUploadLink> {
    this.link = { id: this.id, ownerSubject: this.ownerSubject, createdAt: new Date("2026-09-15T12:00:00.000Z"), expiresAt, fileCount: this.files.length };
    return { ...this.link, token: this.token };
  }
  owner(subject: string) {
    this.owners.push(subject);
    return this;
  }
  async list(_options: UploadLinkListOptions) { return this.link ? [this.link] : []; }
  async find(token: string) { return token === this.token ? this.link ?? null : null; }
  async findActive(token: string, now: Date) {
    return token === this.token && this.link && !this.link.revokedAt && this.link.expiresAt > now ? this.link : null;
  }
  async listFiles(id: string) { return this.link?.id === id ? this.files : null; }
  async revoke(id: string, now: Date) {
    if (!this.link || id !== this.link.id) return false;
    this.link = { ...this.link, revokedAt: this.link.revokedAt ?? now };
    return true;
  }
}

function multipart(filename: string, content: string, type: string, project?: string) {
  const form = new FormData();
  if (project) form.set("project", project);
  form.set("file", new File([content], filename, { type }));
  return form;
}

describe("native artifact fetch handler", () => {
  it.each(["browser", "drop"] as const)("permits an Origin-less %s status GET while preserving mutation and explicit Origin guards", async (audience) => {
    const storage = new MemoryUploadStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    const now = new Date("2026-10-13T12:00:00Z");
    await uploadLinks.create(new Date(now.getTime() + 60_000));
    const sessionId = "123e4567-e89b-42d3-a456-426614174002";
    const status = vi.fn<DirectUploads["status"]>(async () => ({ sessionId, partBytes: 20 * 1024 * 1024,
      totalParts: 1, expiresAt: "2026-10-13T14:00:00Z", state: "uploading", uploaded: [1] }));
    storage.directUploads = { status, create: vi.fn<DirectUploads["create"]>(), sign: vi.fn<DirectUploads["sign"]>(),
      complete: vi.fn<DirectUploads["complete"]>(), abort: vi.fn<DirectUploads["abort"]>(),
      cleanup: vi.fn<DirectUploads["cleanup"]>(), close: vi.fn<DirectUploads["close"]>() };
    const app = createFetchApp({ storage, uploadLinks, uploadToken: "upload-token", adminSubject: "admin-subject", externalUpload: true,
      publicBaseUrl: "https://tools.example.test", now: () => now });
    const base = audience === "browser" ? "/api/external-uploads/sessions" : `/api/drop/${uploadLinks.token}/uploads/sessions`;
    const url = "https://tools.example.test" + base + "/" + sessionId;
    const response = await app(signedIn(url));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ sessionId, uploaded: [1] });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(status).toHaveBeenCalledWith(sessionId, { audience, subject: "admin-subject", ...(audience === "drop" ? { uploadLinkId: uploadLinks.id } : {}) }, expect.any(AbortSignal));
    expect((await app(signedIn(url, { headers: { Origin: "https://other.example.test" } }))).status).toBe(403);
    expect(status).toHaveBeenCalledTimes(1);
    for (const [method, path] of [["POST", base], ["POST", base + "/" + sessionId + "/parts"], ["POST", base + "/" + sessionId + "/complete"], ["DELETE", base + "/" + sessionId]]) {
      const denied = await app(new Request("https://tools.example.test" + path, { method }));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: "invalid_origin" });
    }
    if (audience === "drop") {
      await uploadLinks.revoke(uploadLinks.id, now);
      expect((await app(signedIn(url))).status).toBe(404);
      expect(status).toHaveBeenCalledTimes(1);
    }
    expect((await app(new Request("https://tools.example.test/api/uploads/sessions/" + sessionId))).status).toBe(401);
  });

  it("gives browser routes the signed-in person and guest uploads the owner of the link", async () => {
    const storage = new MemoryUploadStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    uploadLinks.ownerSubject = "friend-subject";
    const friend: PlatformPrincipal = { role: "member", subject: "friend-subject", email: "friend@example.test", products: ["publisher"] };
    const app = createFetchApp({ storage, uploadLinks, externalUpload: true, uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test" });
    const origin = { Origin: "https://tools.example.test" };
    for (const [method, path] of [["GET", "/api/external-uploads"], ["GET", "/api/upload-links"], ["POST", "/api/upload-links"],
      ["DELETE", `/api/external-uploads/${"a".repeat(32)}`], ["POST", "/api/external-uploads/sessions"]] as const) {
      const response = await app(new Request(`https://tools.example.test${path}`, { method, headers: origin }));
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(await response.json()).toMatchObject({ error: "authentication_required" });
    }

    storage.owners.splice(0);
    expect((await app(signedIn("https://tools.example.test/api/external-uploads", {}, friend))).status).toBe(200);
    expect((await app(signedIn("https://tools.example.test/api/upload-links?durationMs=86400000",
      { method: "POST", headers: origin }, friend))).status).toBe(201);
    expect(storage.owners).toEqual(["friend-subject"]);
    expect(uploadLinks.owners).toEqual(["friend-subject"]);
  });

  it("filters metadata before paging and binds size cursors to every criterion", async () => {
    const storage = new MemoryUploadStorage();
    const now = new Date("2026-10-17T12:00:00.000Z");
    const rows = [
      { id: "a".repeat(32), bytes: 30, project: "work", originalName: "report-a.pdf" },
      { id: "b".repeat(32), bytes: 30, project: "work", originalName: "report-b.pdf" },
      { id: "c".repeat(32), bytes: 50, project: "work", originalName: "report-c.pdf" },
      { id: "d".repeat(32), bytes: 90, project: "other", originalName: "report-d.pdf" },
      { id: "e".repeat(32), bytes: 80, originalName: "report-e.pdf" }
    ].map((row) => ({ ...row, key: `transfers/${row.id}`, kind: "file" as const,
      contentType: "application/octet-stream", updatedAt: now, expiresAt: new Date(now.getTime() + 3600000) }));
    const excluded = [
      { ...rows[0]!, id: "f".repeat(32), key: `transfers/${"f".repeat(32)}`, bytes: 100, originalName: "budget.pdf" },
      { ...rows[0]!, id: "g".repeat(32), key: `transfers/${"g".repeat(32)}`, bytes: 100, contentType: "image/png" },
      { ...rows[0]!, id: "h".repeat(32), key: `transfers/${"h".repeat(32)}`, bytes: 100, expiresAt: new Date(now.getTime() + 8 * 86400000) },
      { ...rows[0]!, id: "i".repeat(32), key: `transfers/${"i".repeat(32)}`, bytes: 100, kind: "html" as const, contentType: "text/html" }
    ];
    storage.listUploads = vi.fn(async (asOf, options) => pageArtifactMetadata([...rows, ...excluded].reverse(), asOf, options));
    const app = createFetchApp({ storage, externalUpload: true, uploadToken: "upload-token", adminSubject: "admin-subject", now: () => now });
    const criteria = new URLSearchParams({ limit: "1", q: " REPORT ", kind: "file", project: "named", projectName: "work", category: "pdf", expiry: "24h", sort: "size" });
    const list = async (params: URLSearchParams) => app(signedIn(`https://tools.example.test/api/external-uploads?${params}`));
    const firstResponse = await list(criteria);
    expect(firstResponse.status).toBe(200);
    const first = await firstResponse.json() as { uploads: Array<{ id: string; category: string; bytes: number }>; nextCursor: string };
    expect(first.uploads).toMatchObject([{ id: rows[2]!.id, category: "pdf", bytes: 50 }]);
    expect(JSON.parse(Buffer.from(first.nextCursor, "base64url").toString()).bytes).toBe(50);
    const secondCriteria = new URLSearchParams(criteria);
    secondCriteria.set("cursor", first.nextCursor);
    secondCriteria.set("q", "report");
    const secondResponse = await list(secondCriteria);
    expect(secondResponse.status).toBe(200);
    const second = await secondResponse.json() as typeof first;
    expect(second.uploads.map((row) => row.id)).toEqual([rows[0]!.id]);
    secondCriteria.set("cursor", second.nextCursor);
    const third = await (await list(secondCriteria)).json() as typeof first;
    expect(third.uploads.map((row) => row.id)).toEqual([rows[1]!.id]);
    expect(third.nextCursor).toBeUndefined();
    for (const [field, value] of Object.entries({ q: "other", kind: "html", projectName: "other", project: "unassigned", category: "other", expiry: "7d", sort: "newest" })) {
      const changed = new URLSearchParams(criteria);
      changed.set("cursor", first.nextCursor);
      changed.set(field, value);
      if (field === "project") changed.delete("projectName");
      expect((await list(changed)).status).toBe(400);
    }
    const plans = new URLSearchParams({ project: "named", projectName: "work", kind: "html" });
    expect((await (await list(plans)).json()).uploads.map((row: { id: string }) => row.id)).toEqual([excluded[3]!.id]);
    const unassigned = new URLSearchParams({ project: "unassigned", sort: "size" });
    expect((await (await list(unassigned)).json()).uploads.map((row: { id: string }) => row.id)).toEqual([rows[4]!.id]);
    for (const key of [`transfers/${rows[0]!.id}/${"z".repeat(32)}`, `pages/${rows[0]!.id}.html`, `files/${rows[0]!.id}`]) {
      const anchor = JSON.parse(Buffer.from(first.nextCursor, "base64url").toString());
      const params = new URLSearchParams(criteria);
      params.set("cursor", Buffer.from(JSON.stringify({ ...anchor, key })).toString("base64url"));
      expect((await list(params)).status).toBe(200);
    }
    for (const patch of [{ bytes: undefined }, { bytes: -1 }, { bytes: "30" }, { key: "transfers/invalid" }]) {
      const anchor = JSON.parse(Buffer.from(first.nextCursor, "base64url").toString());
      const params = new URLSearchParams(criteria);
      params.set("cursor", Buffer.from(JSON.stringify({ ...anchor, ...patch })).toString("base64url"));
      expect((await list(params)).status).toBe(400);
    }
  });

  it.each(["category=unknown", "sort=unknown", "category=pdf&category=html", "project=named", "project=all&projectName=work", "project=unknown"])("rejects invalid list criteria %s", async (query) => {
    const storage = new MemoryUploadStorage();
    storage.listUploads = vi.fn();
    const app = createFetchApp({ storage, externalUpload: true, uploadToken: "upload-token", adminSubject: "admin-subject" });
    expect((await app(signedIn(`https://tools.example.test/api/external-uploads?${query}`))).status).toBe(400);
    expect(storage.listUploads).not.toHaveBeenCalled();
  });

  it("returns an exact inventory summary when the first page requests it", async () => {
    const storage = new MemoryUploadStorage();
    storage.listUploads = vi.fn(async (_asOf, options) => ({
      uploads: [],
      ...(options.includeSummary ? {
        summary: {
          total: 142,
          activeBytes: 8192,
          permanent: 92,
          temporary: 50,
          expiringSoon: 8,
          projects: [{ project: "microservices", count: 41 }]
        }
      } : {})
    }));
    const app = createFetchApp({
      storage,
      externalUpload: true,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test"
    });

    const response = await app(signedIn("https://tools.example.test/api/external-uploads?limit=100&includeSummary=true"));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ summary: { total: 142, permanent: 92, activeBytes: 8192 } });
    expect(storage.listUploads).toHaveBeenCalledWith(expect.any(Date), expect.objectContaining({ limit: 100, includeSummary: true }));
  });

  it("lets a sandboxed artifact page read a stored file across origins", async () => {
    const storage = new MemoryUploadStorage();
    const id = "a".repeat(32);
    storage.files.set(id, {
      body: Buffer.from("lecture"),
      metadata: { originalName: "lecture.mp4", contentType: "video/mp4", bytes: 7, sha256: "b".repeat(64) }
    });
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test"
    });

    const response = await app(new Request(`https://tools.example.test/files/${id}/lecture.mp4`));

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("content-type")).toBe("video/mp4");
  });

  it("redirects video reads to short-lived storage URLs after checking the capability", async () => {
    class SignedStorage extends MemoryUploadStorage {
      readonly presignTemporaryFile = vi.fn(async () => "https://storage.example.test/signed-video");
    }
    const now = new Date("2026-09-15T12:00:00.000Z");
    const storage = new SignedStorage();
    const read = vi.spyOn(storage, "getTemporaryFile");
    const videoId = "a".repeat(32);
    const documentId = "b".repeat(32);
    storage.files.set(videoId, {
      body: Buffer.from("lecture"),
      metadata: {
        originalName: "lecture.mp4", contentType: "video/mp4", bytes: 7,
        sha256: "c".repeat(64), expiresAt: new Date(now.getTime() + 5_000)
      }
    });
    storage.files.set(documentId, {
      body: Buffer.from("private"),
      metadata: {
        originalName: "private.pdf", contentType: "application/pdf", bytes: 7,
        sha256: "d".repeat(64)
      }
    });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject", now: () => now });
    const videoUrl = `https://tools.example.test/files/${videoId}/lecture.mp4`;

    const video = await app(new Request(videoUrl));
    expect(video.status).toBe(307);
    expect(video.headers.get("location")).toBe("https://storage.example.test/signed-video");
    expect(video.headers.get("cache-control")).toBe("private, no-store");
    expect(storage.presignTemporaryFile).toHaveBeenCalledWith(videoId, 4);
    expect(read.mock.calls.every(([, options]) => options?.headOnly)).toBe(true);
    expect((await app(new Request(videoUrl, { method: "HEAD" }))).status).toBe(200);
    expect(storage.presignTemporaryFile).toHaveBeenCalledTimes(1);
    const document = await app(new Request(`https://tools.example.test/files/${documentId}/private.pdf`));
    expect(document.status).toBe(307);
    expect(document.headers.get("cache-control")).toBe("private, no-store");

    now.setTime(now.getTime() + 4_000);
    const nearlyExpired = await app(new Request(videoUrl));
    expect(nearlyExpired.status).toBe(200);
    expect(nearlyExpired.headers.get("cache-control")).toBe("private, no-store");
    now.setTime(now.getTime() + 1_000);
    expect((await app(new Request(videoUrl))).status).toBe(404);
  });

  it("redirects range reads but retains service handling for If-Range", async () => {
    class SignedStorage extends MemoryUploadStorage {
      readonly presignTemporaryFile = vi.fn(async () => "https://storage.example.test/signed-video");
    }
    const storage = new SignedStorage();
    const id = "a".repeat(32);
    storage.files.set(id, {
      body: Buffer.from("lecture"),
      metadata: { originalName: "lecture.mp4", contentType: "video/mp4", bytes: 7, sha256: "b".repeat(64) }
    });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject" });

    const url = `https://tools.example.test/files/${id}/lecture.mp4`;
    const response = await app(new Request(url, {
      headers: { Range: "bytes=0-1" }
    }));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://storage.example.test/signed-video");
    expect(storage.presignTemporaryFile).toHaveBeenCalledWith(id, 14_400);
    const ifRange = await app(new Request(url, {
      headers: { Range: "bytes=0-1", "If-Range": '"different"' }
    }));
    expect(ifRange.status).toBe(200);
    expect(ifRange.headers.get("cache-control")).toBe("private, no-store");
    expect(storage.presignTemporaryFile).toHaveBeenCalledTimes(1);
  });

  it("never continues a download with a part of the file that replaced it", async () => {
    const id = "a".repeat(32), url = `https://tools.example.test/files/${id}/notes.pdf`;
    const etag = (letter: string) => `"sha256-${letter.repeat(64)}"`;
    const stored = (body: string, letter: string) => ({
      body: Buffer.from(body), metadata: { originalName: "notes.pdf", contentType: "application/pdf", bytes: body.length, sha256: letter.repeat(64) }
    });
    /** Replaces the file after the first look at it, as an update at that moment does. */
    let next = stored("NEW VERSION", "b");
    class ReplacedStorage extends MemoryUploadStorage {
      declare presignTemporaryFile?: () => Promise<string>;
      override async getTemporaryFile(name: string, options?: GetTemporaryFileOptions) {
        const file = await super.getTemporaryFile(name, options);
        if (options?.headOnly) this.files.set(id, next);
        if (!file || !options?.range) return file;
        const body = this.files.get(name)!.body, start = Number(/\d+/.exec(options.range)![0]);
        if (start >= body.length) throw new RangeNotSatisfiableError(body.length);
        return { ...file, body: Readable.from([body.subarray(start)]), bytes: body.length - start, contentRange: `bytes ${start}-${body.length - 1}/${body.length}` };
      }
    }
    const get = async (headers: Record<string, string>, replace = true) => {
      const storage = replace ? new ReplacedStorage() : new class extends ReplacedStorage {
        override async getTemporaryFile(name: string, options?: GetTemporaryFileOptions) { const file = await super.getTemporaryFile(name, options); if (options?.headOnly) this.files.set(id, stored("old version", "a")); return file; }
      }();
      storage.files.set(id, stored("old version", "a"));
      const response = await createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject" })(new Request(url, { headers: { Range: "bytes=4-", ...headers } }));
      return { status: response.status, etag: response.headers.get("etag"), range: response.headers.get("content-range"), length: response.headers.get("content-length"), body: await response.text() };
    };
    expect(await get({ "If-Range": etag("a") }, false)).toEqual({ status: 206, etag: etag("a"), range: "bytes 4-10/11", length: "7", body: "version" });
    expect(await get({ "If-Range": etag("a") })).toEqual({ status: 200, etag: etag("b"), range: null, length: "11", body: "NEW VERSION" });
    expect(await get({ "If-Match": etag("a") })).toMatchObject({ status: 412, body: "" });
    // Both were stored in the same second, so the date says nothing.
    expect(await get({ "If-Range": "Thu, 01 Jan 2026 00:00:00 GMT" })).toMatchObject({ status: 200, body: "NEW VERSION" });
    expect(await get({})).toMatchObject({ status: 200, etag: etag("b"), body: "NEW VERSION" });
    expect(await get({}, false)).toMatchObject({ status: 206, body: "version" });
    // The first answer did not go to storage directly, so the second one does not either.
    const direct = vi.fn(async () => "https://storage.example.test/signed");
    ReplacedStorage.prototype.presignTemporaryFile = direct;
    expect(await get({ "If-Range": "Thu, 01 Jan 2026 00:00:00 GMT" })).toMatchObject({ status: 200, body: "NEW VERSION" });
    expect(direct).not.toHaveBeenCalled();
    ReplacedStorage.prototype.presignTemporaryFile = undefined;
    next = stored("NEW", "b");
    expect(await get({ "If-Range": etag("a") })).toMatchObject({ status: 200, etag: etag("b"), body: "NEW" });
    expect(await get({ "If-Match": etag("a") })).toMatchObject({ status: 412, body: "" });
    // Nothing was replaced, and the download is already complete.
    expect(await get({ "If-Range": etag("a"), Range: "bytes=11-" }, false)).toMatchObject({ status: 416, range: "bytes */11" });
  });

  it.each(["files", "f"])("retains HEAD and 304 representation headers through /%s without opening a stored body", async (prefix) => {
    const storage = new MemoryUploadStorage();
    const read = vi.spyOn(storage, "getTemporaryFile");
    const id = "a".repeat(32);
    storage.files.set(id, {
      body: Buffer.from("lecture"),
      metadata: { originalName: "lecture.mp4", contentType: "video/mp4", bytes: 7, sha256: "b".repeat(64) }
    });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject" });
    const url = `https://tools.example.test/${prefix}/${id}/lecture.mp4`;
    const etag = `"sha256-${"b".repeat(64)}"`;
    const head = await app(new Request(url, { method: "HEAD" }));
    const notModified = await app(new Request(url, { headers: { "If-None-Match": etag } }));

    expect(head.status).toBe(200);
    expect(notModified.status).toBe(304);
    for (const response of [head, notModified]) {
      expect(response.headers.get("content-length")).toBe("7");
      expect(response.headers.get("etag")).toBe(etag);
      expect(response.headers.get("last-modified")).toBe("Thu, 01 Jan 2026 00:00:00 GMT");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.text()).toBe("");
    }
    expect(read.mock.calls.every(([, options]) => options?.headOnly)).toBe(true);

    const full = await app(new Request(url));
    expect(full.status).toBe(200);
    expect(await full.text()).toBe("lecture");
    expect(read.mock.calls.some(([, options]) => !options?.headOnly)).toBe(true);
  });

  it("rejects an expired file before opening its stored body when signing is unavailable", async () => {
    const storage = new MemoryUploadStorage();
    const read = vi.spyOn(storage, "getTemporaryFile");
    const id = "a".repeat(32);
    const now = new Date("2026-09-15T12:00:00.000Z");
    storage.files.set(id, {
      body: Buffer.from("lecture"),
      metadata: {
        originalName: "lecture.mp4", contentType: "video/mp4", bytes: 7,
        sha256: "b".repeat(64), expiresAt: now
      }
    });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject", now: () => now });

    const response = await app(new Request(`https://tools.example.test/files/${id}/lecture.mp4`));

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(read).toHaveBeenCalled();
    expect(read.mock.calls.every(([, options]) => options?.headOnly)).toBe(true);
  });

  it("lets an HTTP client finish reading an empty failed-precondition response", async () => {
    const storage = new MemoryUploadStorage();
    const read = vi.spyOn(storage, "getTemporaryFile");
    const id = "a".repeat(32);
    storage.files.set(id, { body: Buffer.from("lecture"),
      metadata: { originalName: "lecture.mp4", contentType: "video/mp4", bytes: 7, sha256: "b".repeat(64) } });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject" });
    let origin = "";
    const server = createServer(async (incoming, outgoing) => {
      try {
        const response = await app(new Request(origin + incoming.url, { headers: { "If-Match": incoming.headers["if-match"] ?? "" } }));
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(await response.text());
      } catch (error) { outgoing.destroy(error instanceof Error ? error : new Error("Fixture request failed")); }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected an isolated loopback listener");
    origin = `http://127.0.0.1:${address.port}`;
    try {
      const response = await fetch(`${origin}/files/${id}/lecture.mp4`, { headers: { "If-Match": '"wrong"' }, signal: AbortSignal.timeout(1000) });
      expect(response.status).toBe(412);
      expect(response.headers.get("content-length")).toBe("0");
      expect(await response.text()).toBe("");
      expect(read.mock.calls.every(([, options]) => options?.headOnly)).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it("redirects attachments of every size after checking capability and expiry", async () => {
    class SignedStorage extends MemoryUploadStorage {
      readonly presignTemporaryFile = vi.fn(async () => "https://storage.example.test/signed-download");
      readonly revoked = new Set<string>();
      override async getTemporaryFile(id: string, options?: GetTemporaryFileOptions) {
        if (this.revoked.has(id)) return null;
        const stored = await super.getTemporaryFile(id, options);
        return stored ? { ...stored, bytes: this.files.get(id)!.metadata.bytes } : null;
      }
    }
    const now = new Date("2026-09-15T12:00:00.000Z");
    const storage = new SignedStorage();
    const largeId = "a".repeat(32);
    const smallId = "b".repeat(32);
    const expiredId = "c".repeat(32);
    const bytes = Buffer.from("file");
    const threshold = 8 * 1024 * 1024;
    const metadata = {
      originalName: "release.apk", contentType: "application/vnd.android.package-archive",
      bytes: threshold, sha256: "d".repeat(64)
    };
    storage.files.set(largeId, { body: bytes, metadata: { ...metadata, expiresAt: new Date(now.getTime() + 3_602_000) } });
    storage.files.set(smallId, {
      body: bytes, metadata: { ...metadata, bytes: threshold - 1 }
    });
    storage.files.set(expiredId, { body: bytes, metadata: { ...metadata, expiresAt: new Date(now.getTime()) } });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject", now: () => now });
    const url = `https://tools.example.test/files/${largeId}/release.apk`;

    const redirected = await app(new Request(url));
    expect(redirected.status).toBe(307);
    expect(redirected.headers.get("location")).toBe("https://storage.example.test/signed-download");
    expect(redirected.headers.get("cache-control")).toBe("private, no-store");
    expect(redirected.headers.get("referrer-policy")).toBe("no-referrer");
    expect(storage.presignTemporaryFile).toHaveBeenCalledWith(
      largeId, 3601, { kind: "attachment", filename: "release.apk" }
    );
    const ranged = await app(new Request(url, { headers: { Range: "bytes=0-1023" } }));
    expect(ranged.status).toBe(307);
    expect(ranged.headers.get("location")).toBe("https://storage.example.test/signed-download");
    expect((await app(new Request(url, { method: "HEAD" }))).status).toBe(200);
    expect((await app(new Request(url, { headers: { Range: "bytes=0-1", "If-Range": '"different"' } }))).status).toBe(200);
    expect((await app(new Request(`https://tools.example.test/files/${smallId}/small.txt`))).status).toBe(307);
    expect((await app(new Request(`https://tools.example.test/files/${expiredId}/release.apk`))).status).toBe(404);
    expect((await app(new Request(`https://tools.example.test/files/${"z".repeat(32)}/missing.bin`))).status).toBe(404);
    storage.revoked.add(largeId);
    expect((await app(new Request(url))).status).toBe(404);
    storage.revoked.delete(largeId);
    expect(storage.presignTemporaryFile).toHaveBeenCalledTimes(3);

    now.setTime(now.getTime() + 3_601_000);
    expect((await app(new Request(url))).status).toBe(200);
    now.setTime(now.getTime() + 1_000);
    expect((await app(new Request(url))).status).toBe(404);
  });

  it("streams an inline PDF when signing fails or is unavailable", async () => {
    class SignedStorage extends MemoryUploadStorage {
      readonly presignTemporaryFile = vi.fn()
        .mockRejectedValueOnce(new Error("signer unavailable"))
        .mockResolvedValueOnce(null);
    }
    const storage = new SignedStorage();
    const id = "a".repeat(32);
    storage.files.set(id, {
      body: Buffer.alloc(8 * 1024 * 1024),
      metadata: { originalName: "report.pdf", contentType: "application/pdf", bytes: 8 * 1024 * 1024, sha256: "b".repeat(64) }
    });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject" });
    const url = `https://tools.example.test/files/${id}/report.pdf`;

    for (const expectedCall of [1, 2]) {
      const response = await app(new Request(url));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toBe('inline; filename="report.pdf"');
      expect(response.headers.get("content-type")).toBe("application/pdf");
      await response.body?.cancel();
      expect(storage.presignTemporaryFile).toHaveBeenCalledTimes(expectedCall);
    }
  });

  it("signs covers inline and streams feeds inline only inside a sandbox", async () => {
    class SignedStorage extends MemoryUploadStorage {
      readonly presignTemporaryFile = vi.fn(async () => "https://storage.example.test/signed-cover");
    }
    const storage = new SignedStorage();
    const coverId = "a".repeat(32);
    const feedId = "b".repeat(32);
    storage.files.set(coverId, { body: Buffer.from("png"),
      metadata: { originalName: "cover.png", contentType: "image/png", bytes: 3, sha256: "c".repeat(64) } });
    storage.files.set(feedId, { body: Buffer.from("<rss/>"),
      metadata: { originalName: "feed.xml", contentType: "application/rss+xml", bytes: 6, sha256: "d".repeat(64) } });
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject" });

    expect((await app(new Request(`https://tools.example.test/files/${coverId}/cover.png`))).status).toBe(307);
    expect(storage.presignTemporaryFile).toHaveBeenCalledWith(coverId, 14_400,
      { kind: "inline", filename: "cover.png", contentType: "image/png" });
    const feed = await app(new Request(`https://tools.example.test/files/${feedId}/feed.xml`, { method: "HEAD" }));
    expect(feed.status).toBe(200);
    expect(feed.headers.get("content-type")).toBe("application/rss+xml");
    expect(feed.headers.get("content-disposition")).toBe('inline; filename="feed.xml"');
    expect(feed.headers.get("content-security-policy")).toBe("sandbox");
    expect(feed.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("creates an expiring guest upload link, serves its files to the owner, and revokes access", async () => {
    const storage = new MemoryUploadStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    const now = new Date("2026-09-15T12:00:00.000Z");
    const app = createFetchApp({
      storage,
      uploadLinks,
      externalUpload: true,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test",
      publisherFaviconUrl: "/assets/publisher-build-hash.png",
      now: () => now
    });

    const createResponse = await app(signedIn("https://tools.example.test/api/upload-links", {
      method: "POST",
      headers: { Origin: "https://tools.example.test", "Content-Type": "application/json" },
      body: JSON.stringify({ durationMs: 86_400_000 })
    }));
    expect(createResponse.status).toBe(201);
    expect(await createResponse.json()).toMatchObject({
      id: uploadLinks.id,
      url: `https://tools.example.test/drop/${uploadLinks.token}`,
      expiresAt: "2026-09-16T12:00:00.000Z"
    });
    const listResponse = await app(signedIn("https://tools.example.test/api/upload-links"));
    expect(listResponse.status).toBe(200);
    expect(listResponse.headers.get("cache-control")).toBe("private, no-store");

    const pageResponse = await app(new Request(`https://tools.example.test/drop/${uploadLinks.token}`));
    expect(pageResponse.status).toBe(200);
    const page = await pageResponse.text();
    expect(page).toContain("Choose as many files as you need");
    expect(page).toContain('<link rel="icon" href="/assets/publisher-build-hash.png"');
    expect(page).toContain('<img src="/assets/publisher-build-hash.png"');
    expect(page).toContain('class="picker">Choose files</span>');
    expect(page).toContain('id="submit" type="submit" disabled');
    expect(page).not.toContain('src="/assets/icons/publisher.png"');
    expect(page).toContain("button.disabled=uploading||files.length===0");
    expect(page).toContain("drop.addEventListener('drop',e=>{if(uploading)return;");
    expect(page).toContain("if(uploading||!files.length)return");
    expect(page).toContain("/sessions");
    expect(page).toContain("crypto.subtle.digest('SHA-256'");
    expect(page).toContain("credentials:'omit'");

    const multipartUpload = await app(new Request(`https://tools.example.test/api/drop/${uploadLinks.token}/uploads`, {
      method: "POST",
      headers: { Origin: "https://tools.example.test" },
      body: multipart("from-guest.txt", "hello", "text/plain")
    }));
    expect(multipartUpload.status).toBe(404);
    expect(storage.files.size).toBe(0);

    const received = "a".repeat(32);
    storage.files.set(received, { body: Buffer.from("hello"), metadata: { bytes: 5, originalName: "from-guest.txt",
      sha256: "a".repeat(64), contentType: "text/plain", expiresAt: new Date("2026-09-16T12:00:00.000Z") } });
    uploadLinks.files = [{ id: received, filename: "from-guest.txt", bytes: 5 }];

    const downloadResponse = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
    expect(downloadResponse.status).toBe(200);
    expect(downloadResponse.headers.get("content-type")).toBe("application/zip");
    const archiveBytes = new Uint8Array(await downloadResponse.arrayBuffer());
    expect(Buffer.from(archiveBytes).indexOf(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBeGreaterThanOrEqual(0);
    const archive = unzipSync(archiveBytes);
    expect(strFromU8(archive["from-guest.txt"]!)).toBe("hello");

    const revokeResponse = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}`, {
      method: "DELETE",
      headers: { Origin: "https://tools.example.test" }
    }));
    expect(revokeResponse.status).toBe(204);
    expect((await app(new Request(`https://tools.example.test/drop/${uploadLinks.token}`))).status).toBe(404);
    const downloadAfterRevoke = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
    expect(downloadAfterRevoke.status).toBe(200);
    expect(strFromU8(unzipSync(new Uint8Array(await downloadAfterRevoke.arrayBuffer()))["from-guest.txt"]!)).toBe("hello");
  });

  it("creates an upload link without forwarding a detached server-adapter signal", async () => {
    const uploadLinks = new MemoryUploadLinkRepository();
    const create = vi.spyOn(uploadLinks, "create");
    const app = createFetchApp({
      storage: new MemoryUploadStorage(),
      uploadLinks,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test"
    });
    const controller = new AbortController();
    controller.abort(new DOMException("Adapter request was already closed.", "AbortError"));

    const response = await app(signedIn("https://tools.example.test/api/upload-links", {
      method: "POST",
      headers: { Origin: "https://tools.example.test", "Content-Type": "application/json" },
      body: JSON.stringify({ durationMs: 86_400_000 }),
      signal: controller.signal
    }));

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledWith(expect.any(Date));
  });

  it("creates an upload link without reading a body that the server adapter may close", async () => {
    const uploadLinks = new MemoryUploadLinkRepository();
    const create = vi.spyOn(uploadLinks, "create");
    const app = createFetchApp({
      storage: new MemoryUploadStorage(),
      uploadLinks,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test"
    });
    const controller = new AbortController();
    const request = signedIn("https://tools.example.test/api/upload-links?durationMs=86400000", {
      method: "POST",
      headers: { Origin: "https://tools.example.test" },
      signal: controller.signal
    });
    const text = vi.spyOn(request, "text").mockImplementation(async () => {
      controller.abort(new DOMException("Adapter request was closed.", "AbortError"));
      throw controller.signal.reason;
    });

    const response = await app(request);

    expect(response.status).toBe(201);
    expect(text).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(expect.any(Date));
  });

  it("rejects duplicate or malformed upload-link duration query parameters", async () => {
    const app = createFetchApp({
      storage: new MemoryUploadStorage(),
      uploadLinks: new MemoryUploadLinkRepository(),
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test"
    });

    for (const query of ["durationMs=86400000&durationMs=86400000", "durationMs=1e6"]) {
      const response = await app(signedIn(`https://tools.example.test/api/upload-links?${query}`, {
        method: "POST",
        headers: { Origin: "https://tools.example.test" }
      }));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_upload_link_duration" });
    }
  });

  it("paginates upload-link history with opaque keyset cursors", async () => {
    class PagedUploadLinks extends MemoryUploadLinkRepository {
      readonly links = Array.from({ length: 25 }, (_, index): UploadLink => ({
        id: `123e4567-e89b-42d3-a456-${String(index + 1).padStart(12, "0")}`,
        ownerSubject: "admin-subject",
        createdAt: new Date(Date.UTC(2026, 8, 15, 12, 0, 25 - index)),
        expiresAt: new Date("2026-09-16T12:00:00.000Z"),
        fileCount: index
      }));

      override async list(options: UploadLinkListOptions) {
        const start = options.before
          ? this.links.findIndex((link) => link.id === options.before!.id) + 1
          : 0;
        return this.links.slice(start, start + options.limit);
      }
    }
    const app = createFetchApp({
      storage: new MemoryUploadStorage(),
      uploadLinks: new PagedUploadLinks(),
      uploadToken: "upload-token", adminSubject: "admin-subject"
    });

    const first = await app(signedIn("https://tools.example.test/api/upload-links"));
    const firstPage = await first.json() as { links: UploadLink[]; nextCursor: string };
    expect(firstPage.links).toHaveLength(20);
    expect(firstPage.nextCursor).toBeTypeOf("string");

    const second = await app(signedIn(`https://tools.example.test/api/upload-links?cursor=${encodeURIComponent(firstPage.nextCursor)}`));
    const secondPage = await second.json() as { links: UploadLink[]; nextCursor?: string };
    expect(secondPage.links).toHaveLength(5);
    expect(secondPage.nextCursor).toBeUndefined();
    expect(new Set([...firstPage.links, ...secondPage.links].map((link) => link.id)).size).toBe(25);

    const invalid = await app(signedIn("https://tools.example.test/api/upload-links?cursor=invalid"));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "invalid_pagination" });
  });

  it("fails a bulk-download stream when a later object cannot be fetched", async () => {
    class FailingStorage extends MemoryUploadStorage {
      override async getTemporaryFile(id: string, options?: GetTemporaryFileOptions) {
        if (id === "b".repeat(32)) throw new Error("storage unavailable");
        return super.getTemporaryFile(id, options);
      }
    }
    const storage = new FailingStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    await uploadLinks.create(new Date("2026-09-16T12:00:00.000Z"));
    const metadata = { bytes: 5, originalName: "first.txt", sha256: "a".repeat(64), contentType: "text/plain", expiresAt: new Date("2026-09-16T12:00:00.000Z") };
    storage.files.set("a".repeat(32), { body: Buffer.from("first"), metadata });
    uploadLinks.files = [
      { id: "a".repeat(32), filename: "first.txt", bytes: 5 },
      { id: "b".repeat(32), filename: "second.txt", bytes: 6 }
    ];
    const app = createFetchApp({ storage, uploadLinks, uploadToken: "upload-token", adminSubject: "admin-subject" });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
      await expect(response.arrayBuffer()).rejects.toThrow("storage unavailable");
    } finally {
      errorLog.mockRestore();
    }
  });

  it("fails a bulk-download stream when a selected object disappears", async () => {
    const storage = new MemoryUploadStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    await uploadLinks.create(new Date("2026-09-16T12:00:00.000Z"));
    uploadLinks.files = [{ id: "a".repeat(32), filename: "missing.txt", bytes: 5 }];
    const app = createFetchApp({ storage, uploadLinks, uploadToken: "upload-token", adminSubject: "admin-subject" });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
      await expect(response.arrayBuffer()).rejects.toThrow("disappeared during archive creation");
    } finally {
      errorLog.mockRestore();
    }
  });

  it("deduplicates case-insensitive filenames in bulk-download archives", async () => {
    const storage = new MemoryUploadStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    await uploadLinks.create(new Date("2026-09-16T12:00:00.000Z"));
    const metadata = { bytes: 5, originalName: "Report.pdf", sha256: "a".repeat(64), contentType: "application/pdf", expiresAt: new Date("2026-09-16T12:00:00.000Z") };
    storage.files.set("a".repeat(32), { body: Buffer.from("first"), metadata });
    storage.files.set("b".repeat(32), { body: Buffer.from("second"), metadata: { ...metadata, bytes: 6, originalName: "report.pdf", sha256: "b".repeat(64) } });
    uploadLinks.files = [
      { id: "a".repeat(32), filename: "Report.pdf", bytes: 5 },
      { id: "b".repeat(32), filename: "report.pdf", bytes: 6 }
    ];
    const app = createFetchApp({ storage, uploadLinks, uploadToken: "upload-token", adminSubject: "admin-subject" });

    const response = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));

    expect(Object.keys(archive)).toEqual(["Report.pdf", "report (2).pdf"]);
    expect(strFromU8(archive["Report.pdf"]!)).toBe("first");
    expect(strFromU8(archive["report (2).pdf"]!)).toBe("second");
  });

  it("uses Windows-portable filenames in bulk-download archives", async () => {
    const storage = new MemoryUploadStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    await uploadLinks.create(new Date("2026-09-16T12:00:00.000Z"));
    const filenames = ["CON.txt", "aux", "LPT¹.csv", "report?.pdf", "trailing. "];
    uploadLinks.files = filenames.map((filename, index) => {
      const id = String(index + 1).repeat(32);
      storage.files.set(id, {
        body: Buffer.from(filename),
        metadata: {
          bytes: Buffer.byteLength(filename),
          originalName: filename,
          sha256: String(index + 1).repeat(64),
          contentType: "application/octet-stream",
          expiresAt: new Date("2026-09-16T12:00:00.000Z")
        }
      });
      return { id, filename, bytes: Buffer.byteLength(filename) };
    });
    const app = createFetchApp({ storage, uploadLinks, uploadToken: "upload-token", adminSubject: "admin-subject" });

    const response = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));

    expect(Object.keys(archive)).toEqual(["_ON.txt", "_ux", "_PT¹.csv", "report_.pdf", "trailing__"]);
    expect(strFromU8(archive["_ON.txt"]!)).toBe("CON.txt");
    expect(strFromU8(archive["_ux"]!)).toBe("aux");
    expect(strFromU8(archive["_PT¹.csv"]!)).toBe("LPT¹.csv");
    expect(strFromU8(archive["report_.pdf"]!)).toBe("report?.pdf");
    expect(strFromU8(archive["trailing__"]!)).toBe("trailing. ");
  });

  it("keeps duplicate archive filenames within the component byte limit", async () => {
    const storage = new MemoryUploadStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    await uploadLinks.create(new Date("2026-09-16T12:00:00.000Z"));
    const filename = `${"a".repeat(236)}.txt`;
    for (const [index, id] of ["a".repeat(32), "b".repeat(32)].entries()) {
      storage.files.set(id, {
        body: Buffer.from(String(index)),
        metadata: { bytes: 1, originalName: filename, sha256: id[0]!.repeat(64), contentType: "text/plain", expiresAt: new Date("2026-09-16T12:00:00.000Z") }
      });
    }
    uploadLinks.files = [
      { id: "a".repeat(32), filename, bytes: 1 },
      { id: "b".repeat(32), filename, bytes: 1 }
    ];
    const app = createFetchApp({ storage, uploadLinks, uploadToken: "upload-token", adminSubject: "admin-subject" });

    const response = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
    const names = Object.keys(unzipSync(new Uint8Array(await response.arrayBuffer())));

    expect(names).toEqual([filename, `${"a".repeat(232)} (2).txt`]);
    expect(names.every((name) => Buffer.byteLength(name, "utf8") <= 240)).toBe(true);
  });

  it("tracks bulk-download archive production until storage reads finish", async () => {
    let releaseRead!: () => void;
    const readReleased = new Promise<void>((resolve) => { releaseRead = resolve; });
    class BlockingStorage extends MemoryUploadStorage {
      override async getTemporaryFile(id: string, options?: GetTemporaryFileOptions) {
        await readReleased;
        return super.getTemporaryFile(id, options);
      }
    }
    const storage = new BlockingStorage();
    const uploadLinks = new MemoryUploadLinkRepository();
    const activityTracker = new ActivityTracker();
    await uploadLinks.create(new Date("2026-09-16T12:00:00.000Z"));
    storage.files.set("a".repeat(32), {
      body: Buffer.from("first"),
      metadata: { bytes: 5, originalName: "first.txt", sha256: "a".repeat(64), contentType: "text/plain", expiresAt: new Date("2026-09-16T12:00:00.000Z") }
    });
    uploadLinks.files = [{ id: "a".repeat(32), filename: "first.txt", bytes: 5 }];
    const app = createFetchApp({ storage, uploadLinks, uploadToken: "upload-token", adminSubject: "admin-subject", activityTracker });

    const response = await app(signedIn(`https://tools.example.test/api/upload-links/${uploadLinks.id}/download`));
    const consumed = response.arrayBuffer();
    let idle = false;
    const waiting = activityTracker.waitForIdle().then(() => { idle = true; });
    await Promise.resolve();
    expect(idle).toBe(false);

    releaseRead();
    await consumed;
    await waiting;
    expect(idle).toBe(true);
  });

  it("rejects invalid upload-link durations and cross-origin creation", async () => {
    const app = createFetchApp({
      storage: new MemoryUploadStorage(),
      uploadLinks: new MemoryUploadLinkRepository(),
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test"
    });
    const invalid = await app(signedIn("https://tools.example.test/api/upload-links", {
      method: "POST",
      headers: { Origin: "https://tools.example.test", "Content-Type": "application/json" },
      body: JSON.stringify({ durationMs: 1000 })
    }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "invalid_upload_link_duration" });

    const crossOrigin = await app(signedIn("https://tools.example.test/api/upload-links", {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ durationMs: 86_400_000 })
    }));
    expect(crossOrigin.status).toBe(403);
  });

  it("streams a multipart HTML upload to storage without buffering the request", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({
      storage,
      activityTracker: new ActivityTracker(),
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test"
    });

    const response = await app(
      new Request("https://tools.example.test/api/uploads", {
        method: "POST",
        headers: { Authorization: "Bearer upload-token" },
        body: multipart("index.html", "<h1>ok</h1>", "text/html", "microservices")
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      kind: "html",
      filename: "index.html",
      bytes: 11,
      project: "microservices"
    });
    expect(storage.pages.size).toBe(1);
    expect([...storage.pages.values()][0]?.body.toString()).toBe("<h1>ok</h1>");
    expect([...storage.pages.values()][0]?.metadata.project).toBe("microservices");
  });

  it("serves transformed HTML with the correct byte length without changing its stored body", async () => {
    const storage = new MemoryUploadStorage();
    const source = "<!doctype html><html><head><title>Plan</title></head><body>Résumé</body></html>";
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publisherFaviconUrl: "/assets/publisher-build-hash.png"
    });
    const createdResponse = await app(new Request("https://tools.example.test/api/uploads", {
      method: "POST",
      headers: { Authorization: "Bearer upload-token" },
      body: multipart("index.html", source, "text/html")
    }));
    const created = await createdResponse.json() as { id: string };
    const response = await app(new Request(`https://tools.example.test/artifacts/${created.id}`));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).not.toBe(source);
    expect(Number(response.headers.get("content-length"))).toBe(Buffer.byteLength(html));
    expect(storage.pages.get(created.id)?.body.toString()).toBe(source);
    const sandbox = response.headers.get("content-security-policy")?.split(" ") ?? [];
    expect(sandbox).toContain("allow-pointer-lock");
    // Uploaded pages must never share the origin that holds the signed-in tools.
    expect(sandbox).not.toContain("allow-same-origin");
  });

  it("replaces icon links an artifact already declared", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publisherFaviconUrl: "/assets/publisher-build-hash.png"
    });
    const storedHtml = [
      "<!doctype html><html><head><title>Plan</title>",
      "<link rel=\"stylesheet\" title=\"a>b\" href=\"/ok.css\">",
      "<script>const sample = '<link rel=\"icon\" href=\"/from-script.svg\">';</script>",
      "<link rel=\"icon\" href=\"data:image/svg+xml;base64,TEAL\">",
      "<link rel=\"apple-touch-icon\" href=\"/teal-touch.png\">",
      "<link href=\"/teal-shortcut.svg\" rel=\"shortcut icon\">",
      "</head><body>ok</body></html>"
    ].join("");
    const createdResponse = await app(
      new Request("https://tools.example.test/api/uploads", {
        method: "POST",
        headers: { Authorization: "Bearer upload-token" },
        body: multipart("index.html", storedHtml, "text/html")
      })
    );
    const created = await createdResponse.json() as { id: string };
    const response = await app(new Request(`https://tools.example.test/artifacts/${created.id}`));
    const html = await response.text();
    const head = html.slice(0, html.toLowerCase().indexOf("</head>"));

    expect(response.status).toBe(200);
    expect(Number(response.headers.get("content-length"))).toBe(Buffer.byteLength(html));
    expect(head).toContain('<link rel="stylesheet" title="a>b" href="/ok.css">');
    expect(head).toContain('href="/from-script.svg"');
    expect(head).not.toContain("data:image/svg+xml");
    expect(head).not.toContain("/teal-touch.png");
    expect(head).not.toContain("/teal-shortcut.svg");
    expect(head).toContain(
      '<link rel="icon" href="/assets/publisher-build-hash.png" type="image/png" sizes="96x96">'
    );
    expect(storage.pages.get(created.id)?.body.toString()).toBe(storedHtml);
  });

  it("enforces the HTML limit while staging the multipart stream", async () => {
    const app = createFetchApp({
      storage: new MemoryUploadStorage(),
      uploadToken: "upload-token", adminSubject: "admin-subject",
      maxUploadBytes: 64,
      maxHtmlUploadBytes: 4
    });
    const response = await app(
      new Request("https://tools.example.test/api/uploads", {
        method: "POST",
        headers: { Authorization: "Bearer upload-token" },
        body: multipart("index.html", "<h1>too large</h1>", "text/html")
      })
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "html_payload_too_large" });
  });

  it("rejects invalid project metadata without storing the plan", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject" });

    const response = await app(
      new Request("https://tools.example.test/api/uploads", {
        method: "POST",
        headers: { Authorization: "Bearer upload-token" },
        body: multipart("index.html", "<h1>ok</h1>", "text/html", "   ")
      })
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_project" });
    expect(storage.pages.size).toBe(0);
  });

  it.each([
    ["POST", "/api/browser-html-uploads"],
    ["POST", "/api/external-uploads"],
    ["PUT", `/api/external-uploads/${"a".repeat(32)}`],
    ["POST", "/api/external-uploads/chunks"],
    ["PUT", `/api/external-uploads/chunks/${"a".repeat(32)}/0`],
    ["POST", `/api/drop/${"u".repeat(43)}/uploads/chunks`],
    ["PUT", `/api/drop/${"u".repeat(43)}/uploads/chunks/${"a".repeat(32)}/0`],
    ["DELETE", `/api/drop/${"u".repeat(43)}/uploads/chunks/${"a".repeat(32)}`],
    ["GET", "/publish"],
    ["GET", "/publish/app.js"]
  ])("rejects the retired %s %s upload route", async (method, pathname) => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject", externalUpload: true,
      browserPersistentUpload: true, publicBaseUrl: "https://tools.example.test" });
    const response = await app(new Request(`https://tools.example.test${pathname}`, {
      method, headers: { Origin: "https://tools.example.test" }
    }));
    expect(response.status).toBe(404);
    expect(storage.pages.size).toBe(0);
    expect(storage.files.size).toBe(0);
  });

  it("returns the saved project when a legacy replacement overlaps a project edit", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({ storage, uploadToken: "upload-token", adminSubject: "admin-subject", publicBaseUrl: "https://tools.example.test" });
    const created = await app(new Request("https://tools.example.test/api/uploads", {
      method: "POST", headers: { Authorization: "Bearer upload-token" },
      body: multipart("first.html", "<h1>first</h1>", "text/html", "first-project")
    }));
    const { id } = await created.json() as { id: string };
    const put = storage.putHtml.bind(storage);
    vi.spyOn(storage, "putHtml").mockImplementationOnce(async (...args) => {
      await storage.updateHtmlProject(id, "newer-project");
      return put(...args);
    });
    const response = await app(new Request(`https://tools.example.test/api/uploads/${id}`, {
      method: "PUT", headers: { Authorization: "Bearer upload-token" },
      body: multipart("replacement.html", "<h1>replacement</h1>", "text/html")
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id, project: "newer-project" });
    expect(storage.pages.get(id)?.metadata.project).toBe("newer-project");
    expect(storage.pages.get(id)?.body.toString()).toBe("<h1>replacement</h1>");
  });

  it("lets the authenticated browser reassign and revoke an HTML artifact", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test",
      externalUpload: true
    });
    const createdResponse = await app(
      new Request("https://tools.example.test/api/uploads", {
        method: "POST",
        headers: { Authorization: "Bearer upload-token" },
        body: multipart("first.html", "<h1>first</h1>", "text/html", "microservices")
      })
    );
    const created = await createdResponse.json() as { id: string; url: string };

    const projectResponse = await app(
      signedIn(`https://tools.example.test/api/external-uploads/${created.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://tools.example.test"
        },
        body: JSON.stringify({ project: "documentation" })
      })
    );
    expect(projectResponse.status).toBe(200);
    expect(await projectResponse.json()).toEqual({ id: created.id, project: "documentation" });
    expect(storage.pages.get(created.id)?.metadata.project).toBe("documentation");

    const revokedResponse = await app(
      signedIn(`https://tools.example.test/api/external-uploads/${created.id}`, {
        method: "DELETE",
        headers: { Origin: "https://tools.example.test" }
      })
    );
    expect(revokedResponse.status).toBe(204);
    expect((await app(new Request(created.url))).status).toBe(404);
  });

  it("lets the authenticated browser change a file expiry or make it permanent", async () => {
    const storage = new MemoryUploadStorage();
    const now = new Date("2026-08-14T12:00:00.000Z");
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test",
      externalUpload: true,
      now: () => now
    });
    const createdResponse = await app(
      new Request("https://tools.example.test/api/uploads", {
        method: "POST",
        headers: { Authorization: "Bearer upload-token" },
        body: multipart("report.pdf", "report", "application/pdf")
      })
    );
    const created = await createdResponse.json() as { id: string; url: string };
    const expiresAt = "2026-08-30T12:00:00.000Z";

    const expiryResponse = await app(
      signedIn(`https://tools.example.test/api/external-uploads/${created.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: "https://tools.example.test" },
        body: JSON.stringify({ expiresAt })
      })
    );
    expect(expiryResponse.status).toBe(200);
    expect(await expiryResponse.json()).toEqual({ id: created.id, expiresAt });
    expect(storage.files.get(created.id)?.metadata.expiresAt).toEqual(new Date(expiresAt));

    const permanentResponse = await app(
      signedIn(`https://tools.example.test/api/external-uploads/${created.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: "https://tools.example.test" },
        body: JSON.stringify({ expiresAt: null })
      })
    );
    expect(permanentResponse.status).toBe(200);
    expect(await permanentResponse.json()).toEqual({ id: created.id, expiresAt: null });
    expect(storage.files.get(created.id)?.metadata.expiresAt).toBeUndefined();
    expect((await app(new Request(created.url))).status).toBe(200);
  });

  it("lets a native bearer caller set file expiry without a browser session", async () => {
    const storage = new MemoryUploadStorage();
    const now = new Date("2026-08-14T12:00:00.000Z");
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test",
      now: () => now
    });
    const createdResponse = await app(new Request("https://tools.example.test/api/uploads", {
      method: "POST",
      headers: { Authorization: "Bearer upload-token" },
      body: multipart("report.pdf", "report", "application/pdf")
    }));
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { id: string };
    const url = `https://tools.example.test/api/uploads/${created.id}`;
    const expiresAt = "2026-08-30T12:00:00.000Z";
    const body = JSON.stringify({ expiresAt });

    const unauthorized = await app(new Request(url, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body
    }));
    expect(unauthorized.status).toBe(401);

    const updated = await app(new Request(url, {
      method: "PATCH",
      headers: { Authorization: "Bearer upload-token", "Content-Type": "application/json" },
      body
    }));
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ id: created.id, expiresAt });
    expect(storage.files.get(created.id)?.metadata.expiresAt).toEqual(new Date(expiresAt));

    const invalid = await app(new Request(url, {
      method: "PATCH",
      headers: { Authorization: "Bearer upload-token", "Content-Type": "application/json" },
      body: JSON.stringify({ expiresAt: "2026-08-14T11:59:59.000Z" })
    }));
    expect(invalid.status).toBe(400);
    expect(storage.files.get(created.id)?.metadata.expiresAt).toEqual(new Date(expiresAt));
  });

  it("rejects file expiry timestamps in the past", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      publicBaseUrl: "https://tools.example.test",
      externalUpload: true,
      now: () => new Date("2026-08-14T12:00:00.000Z")
    });

    const response = await app(
      signedIn(`https://tools.example.test/api/external-uploads/${"a".repeat(32)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: "https://tools.example.test" },
        body: JSON.stringify({ expiresAt: "2026-08-14T11:59:59.000Z" })
      })
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_expiry" });
  });

  it("rejects cross-origin browser lifecycle mutations", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      externalUpload: true
    });

    const response = await app(
      signedIn(`https://tools.example.test/api/external-uploads/${"a".repeat(32)}`, {
        method: "DELETE",
        headers: { Origin: "https://attacker.example" }
      })
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "invalid_origin" });
  });

  it("accepts the public origin when a TLS proxy forwards an HTTP request URL", async () => {
    const storage = new MemoryUploadStorage();
    const app = createFetchApp({
      storage,
      uploadToken: "upload-token", adminSubject: "admin-subject",
      externalUpload: true,
      publicBaseUrl: "https://tools.example.test"
    });
    storage.files.set("a".repeat(32), {
      body: Buffer.from("private"),
      metadata: { bytes: 7, originalName: "private.txt", contentType: "text/plain",
        expiresAt: new Date("2027-01-01T00:00:00.000Z"), sha256: "a".repeat(64) }
    });

    const response = await app(
      signedIn(`http://tools.example.test/api/external-uploads/${"a".repeat(32)}`, {
        method: "PATCH",
        headers: { Origin: "https://tools.example.test", "Content-Type": "application/json" },
        body: JSON.stringify({ expiresAt: null })
      })
    );

    expect(response.status).toBe(200);
  });
});
