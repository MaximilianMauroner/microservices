import { describe, expect, it } from "vitest";
import {
  contentDisposition,
  fileDelivery,
  normalizeMimeType,
  normalizeProjectName,
  originalNameMetadata,
  projectMetadata,
  readOriginalNameMetadata,
  readProjectMetadata,
  safeFileName
} from "../../../products/publisher/file-metadata.js";

describe("file metadata", () => {
  it("normalizes portable, bounded file names", () => {
    expect(safeFileName("C:\\Users\\test\\report.pdf", "download.bin")).toBe("report.pdf");
    expect(safeFileName("../..", "download.bin")).toBe("download.bin");

    const bounded = safeFileName("🧪".repeat(100), "download.bin");
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(240);
  });

  it("preserves Unicode names through ASCII-only S3 metadata", () => {
    const originalName = "résumé-计划.pdf";
    const metadata = originalNameMetadata(originalName);

    expect(Object.values(metadata).every((value) => /^[\x20-\x7E]+$/.test(value))).toBe(true);
    expect(readOriginalNameMetadata(metadata, "download.bin")).toBe(originalName);
  });

  it("adds an RFC 5987 filename for Unicode downloads without changing ASCII headers", () => {
    expect(contentDisposition("report.pdf")).toBe('attachment; filename="report.pdf"');
    expect(contentDisposition("résumé.pdf")).toBe(
      'attachment; filename="r_sum_.pdf"; filename*=UTF-8\'\'r%C3%A9sum%C3%A9.pdf'
    );
  });

  it("serves covers, audio, feeds, and PDFs inline and downloads everything else", () => {
    const deliver = (contentType: string, originalName = "file", download = false) =>
      fileDelivery({ contentType, originalName }, download);
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif", "audio/mpeg", "audio/mp4",
      "audio/aac", "audio/ogg", "audio/wav", "application/rss+xml", "application/xml", "text/xml"]) {
      expect(deliver(`${type.toUpperCase()}; charset=utf-8`)).toEqual({ kind: "inline", filename: "file", contentType: type });
      expect(deliver(type, "file", true)).toEqual({ kind: "attachment", filename: "file" });
    }
    expect(deliver("application/octet-stream", "report.pdf")).toEqual({ kind: "inline", filename: "report.pdf", contentType: "application/pdf" });
    for (const type of ["image/svg+xml", "text/html", "application/xhtml+xml", "text/javascript", "application/octet-stream"]) {
      expect(deliver(type, "cover.png")).toEqual({ kind: "attachment", filename: "cover.png" });
    }
    expect(deliver("video/mp4")).toBeUndefined();
  });

  it("normalizes valid MIME types and rejects unsafe values", () => {
    expect(normalizeMimeType("Text/Plain; charset=utf-8")).toBe("text/plain");
    expect(normalizeMimeType("text/plain\r\nx-test: injected")).toBe("application/octet-stream");
    expect(normalizeMimeType("")).toBe("application/octet-stream");
  });

  it("normalizes and round-trips bounded project names", () => {
    const project = "  Mauroner Téam / Microservices  ";

    expect(normalizeProjectName(project)).toBe("Mauroner Téam / Microservices");
    expect(readProjectMetadata(projectMetadata(project))).toBe(
      "Mauroner Téam / Microservices"
    );
    expect(normalizeProjectName("bad\nproject")).toBeUndefined();
    expect(normalizeProjectName("a".repeat(241))).toBeUndefined();
  });
});
