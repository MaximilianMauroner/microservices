import { describe, expect, it, vi } from "vitest";
import { handleDirectUpload } from "../../../products/publisher/direct-upload-request.js";
import type { DirectUploads } from "../../../products/publisher/direct-uploads.js";

const sessionId = "123e4567-e89b-42d3-a456-426614174002";
const owner = { audience: "native", subject: "admin-subject" } as const;
const options = { maxBytes: 100, maxHtmlBytes: 100, maxConcurrent: 1,
  retentionMs: 60_000, baseUrl: "https://tools.example.test", allowHtml: true };

function uploads(): DirectUploads {
  return { create: vi.fn(), status: vi.fn(), sign: vi.fn(), abort: vi.fn(), cleanup: vi.fn(), close: vi.fn(),
    complete: vi.fn<DirectUploads["complete"]>().mockResolvedValue({ id: "a".repeat(32),
      kind: "html", filename: "plan.html", contentType: "text/html", totalBytes: 4, partBytes: 20 * 1024 * 1024,
      sha256: "a".repeat(64), updatedAt: new Date("2026-10-16T12:00:00.000Z") }) };
}

describe("direct replacement request", () => {
  const replaceId = "r".repeat(32);
  const body = (kind: "file" | "html") => JSON.stringify({ requestId: sessionId, kind, replaceId, totalBytes: 4,
    filename: kind === "html" ? "plan.html" : "feed.xml", contentType: kind === "html" ? "text/html" : "application/rss+xml" });
  const post = (kind: "file" | "html") => new Request(options.baseUrl, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: body(kind) });

  it("replaces a file with its new content type and no new retention", async () => {
    const direct = uploads();
    expect((await handleDirectUpload(post("file"), "", direct, owner, options)).status).toBe(201);
    const [, , description, , , intent] = vi.mocked(direct.create).mock.calls[0]!;
    expect(description).toEqual({ kind: "file", filename: "feed.xml", contentType: "application/rss+xml",
      totalBytes: 4, partBytes: 20 * 1024 * 1024 });
    expect(intent).toEqual({ kind: "replace", targetId: replaceId });
  });

  it.each(["file", "html"] as const)("refuses a %s replacement through a drop link", async kind => {
    const direct = uploads();
    await expect(handleDirectUpload(post(kind), "", direct, { audience: "drop", subject: "owner", uploadLinkId: sessionId }, options))
      .rejects.toMatchObject({ status: 400, code: "invalid_upload" });
    expect(direct.create).not.toHaveBeenCalled();
  });
});

describe("direct completion request", () => {
  it("preserves the caller's expected digest through publication", async () => {
    const direct = uploads();
    const sha256 = "b".repeat(64);
    const request = new Request(options.baseUrl, { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sha256 }) });
    expect((await handleDirectUpload(request, `${sessionId}/complete`, direct, owner, options)).status).toBe(201);
    expect(vi.mocked(direct.complete).mock.calls[0]?.at(-1)).toBe(sha256);
  });

  it.each([null, "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)])("rejects an invalid expected SHA-256 %j", async sha256 => {
    const direct = uploads();
    const request = new Request(options.baseUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sha256 }) });
    await expect(handleDirectUpload(request, `${sessionId}/complete`, direct, owner, options))
      .rejects.toMatchObject({ status: 400, code: "invalid_upload" });
    expect(direct.complete).not.toHaveBeenCalled();
  });

  it.each(["", "{}"])("accepts legacy completion body %j", async body => {
    const direct = uploads();
    const request = new Request(options.baseUrl, { method: "POST", body,
      ...(body === "{}" ? { headers: { "Content-Type": "application/json" } } : {}) });
    expect((await handleDirectUpload(request, `${sessionId}/complete`, direct, owner, options)).status).toBe(201);
    expect(direct.complete).toHaveBeenCalledWith(sessionId, owner, 1, request.signal, undefined);
  });

  it.each([
    ["malformed JSON", '{"sha256":', "application/json"],
    ["wrong content type", JSON.stringify({ sha256: "a".repeat(64) }), "text/plain"],
    ["a null description", "null", "application/json"],
    ["an oversized description", JSON.stringify({ sha256: "a".repeat(5000) }), "application/json"]
  ])("rejects %s", async (_label, body, contentType) => {
    const direct = uploads();
    const request = new Request(options.baseUrl, { method: "POST", body, headers: { "Content-Type": contentType } });
    await expect(handleDirectUpload(request, `${sessionId}/complete`, direct, owner, options))
      .rejects.toMatchObject({ status: 400, code: "invalid_upload" });
    expect(direct.complete).not.toHaveBeenCalled();
  });
});
