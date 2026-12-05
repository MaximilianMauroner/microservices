import { describe, expect, it } from "vitest";
import { ShareError } from "../../../products/documents/types.js";
import { classifySyncError } from "../../../products/documents/live-document-session.js";

describe("live document session", () => {
  it("uses safe retry guidance for all other errors", () => {
    expect(classifySyncError(new ShareError("DOCUMENT_UNAVAILABLE", "expired")).kind).toBe("document-unavailable");
    expect(classifySyncError(new ShareError("HISTORY_UNAVAILABLE", "lost")).kind).toBe("document-unavailable");
    expect(classifySyncError(new ShareError("DOCUMENT_TOO_LARGE", "oversized")).kind).toBe("retryable");
    const failure = classifySyncError(new Error("private server detail"));
    expect(failure.kind).toBe("retryable");
    expect(failure.message).not.toContain("private server detail");
  });
});
