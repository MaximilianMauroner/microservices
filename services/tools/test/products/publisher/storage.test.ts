import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createS3BodyStorage, HtmlUpdateConflictError } from "../../../products/publisher/storage.js";

const storageConfig = {
  bucket: "bucket",
  endpoint: "https://storage.example",
  region: "region",
  accessKeyId: "access-key",
  secretAccessKey: "secret-key"
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("S3 body storage", () => {
  it("signs a short-lived direct file read without requesting the object", async () => {
    const send = vi.spyOn(S3Client.prototype, "send");
    const storage = createS3BodyStorage(storageConfig);

    const signed = await storage.presignTemporaryFile?.("file-id", 10);
    const url = new URL(signed ?? "");
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toContain("storage.example");
    expect(url.pathname).toContain("files/file-id");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("10");
    expect(url.searchParams.has("X-Amz-Signature")).toBe(true);
    expect(send).not.toHaveBeenCalled();
    storage.close?.();
  });

  it("signs large attachments with a safe download filename, type, and cache policy", async () => {
    const send = vi.spyOn(S3Client.prototype, "send");
    const storage = createS3BodyStorage(storageConfig);

    const signed = await storage.presignTemporaryFile?.("file-id", 3600, {
      kind: "attachment", filename: 'folder/Quarterly “report”.pdf'
    });
    const url = new URL(signed ?? "");

    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("response-content-disposition")).toBe(
      "attachment; filename=\"Quarterly _report_.pdf\"; filename*=UTF-8''Quarterly%20%E2%80%9Creport%E2%80%9D.pdf"
    );
    expect(url.searchParams.get("response-content-type")).toBe("application/octet-stream");
    expect(url.searchParams.get("response-cache-control")).toBe("private, no-store");
    expect(url.searchParams.has("X-Amz-Signature")).toBe(true);
    expect(send).not.toHaveBeenCalled();
    storage.close?.();
  });

  it("signs an inline read with the stored content type", async () => {
    const storage = createS3BodyStorage(storageConfig);

    const signed = await storage.presignTemporaryFile?.("file-id", 60, {
      kind: "inline", filename: "cover.png", contentType: "image/png"
    });
    const url = new URL(signed ?? "");

    expect(url.searchParams.get("response-content-disposition")).toBe('inline; filename="cover.png"');
    expect(url.searchParams.get("response-content-type")).toBe("image/png");
    storage.close?.();
  });

  it("maps conditional S3 write failures to an HTML update conflict", async () => {
    vi.spyOn(S3Client.prototype, "send").mockRejectedValue(
      Object.assign(new Error("precondition failed"), {
        name: "PreconditionFailed",
        $metadata: { httpStatusCode: 412 }
      })
    );
    const storage = createS3BodyStorage(storageConfig);

    await expect(
      storage.putHtml(
        "stable-id",
        "/dev/null",
        {
          bytes: 0,
          originalName: "revised.html",
          sha256: "b".repeat(64)
        },
        { ifMatch: '"stale-etag"' }
      )
    ).rejects.toBeInstanceOf(HtmlUpdateConflictError);
    storage.close?.();
  });

  it("attempts both upload keys before reporting deletion failures", async () => {
    const attemptedKeys: string[] = [];
    vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command) => {
      if (!(command instanceof DeleteObjectCommand)) {
        throw new Error("Unexpected S3 command");
      }

      attemptedKeys.push(command.input.Key ?? "");
      if (command.input.Key === "files/upload-id") {
        throw new Error("Temporary object deletion failed");
      }
      return {} as never;
    });
    const storage = createS3BodyStorage(storageConfig);

    await expect(storage.deleteUpload("upload-id")).rejects.toBeInstanceOf(AggregateError);
    expect(attemptedKeys).toEqual(["files/upload-id", "pages/upload-id.html", "transfers/upload-id"]);
    storage.close?.();
  });

  it("recovers expiry and length when S3 rejects a byte range", async () => {
    vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command) => {
      if (command instanceof GetObjectCommand) {
        throw Object.assign(new Error("Invalid range"), {
          name: "InvalidRange",
          $metadata: { httpStatusCode: 416 }
        });
      }
      if (command instanceof HeadObjectCommand) {
        return {
          ContentLength: 5,
          ContentType: "text/plain",
          Metadata: {
            "expires-at": "2026-07-13T12:00:00.000Z",
            "original-name": "note.txt"
          }
        } as never;
      }
      throw new Error("Unexpected S3 command");
    });
    const storage = createS3BodyStorage(storageConfig);

    await expect(storage.getTemporaryFile("file-id", { range: "bytes=100-" })).rejects.toMatchObject(
      {
        name: "RangeNotSatisfiableError",
        totalBytes: 5,
        expiresAt: new Date("2026-07-13T12:00:00.000Z")
      }
    );
    storage.close?.();
  });
});
