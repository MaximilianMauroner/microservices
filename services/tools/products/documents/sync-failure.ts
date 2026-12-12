type SyncFailureKind = "document-unavailable" | "history-gap" | "retryable";

export type SyncFailure = {
  kind: SyncFailureKind;
  message: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function structuredErrorCode(error: Error): string | null {
  if (!("data" in error) || !isRecord(error.data)) {
    return null;
  }
  return typeof error.data.code === "string" ? error.data.code : null;
}

export function classifySyncError(error: Error): SyncFailure {
  const code = structuredErrorCode(error);
  if (code === "HISTORY_UNAVAILABLE") {
    return { kind: "history-gap", message: "This tab fell behind. Copy your text before reloading or leaving this tab. Compare and reapply edits in a new tab." };
  }
  if (code === "DOCUMENT_UNAVAILABLE") {
    return {
      kind: "document-unavailable",
      message:
        "This document is no longer available. Editing and new checkpoints are disabled. Copy any unsaved text before leaving this page.",
    };
  }

  if (code === "DOCUMENT_TOO_LARGE") {
    return {
      kind: "retryable",
      message: "The document exceeds the save size limit. Undo or shorten your latest edit. Copy your source before leaving this page.",
    };
  }

  return {
    kind: "retryable",
    message:
      "Changes could not be synchronized. Your latest edits may not be saved. Keep this page open and copy your source before leaving. Reconnection is automatic.",
  };
}
