export class UploadCancelledError extends Error {
  constructor() {
    super("Upload cancelled.");
    this.name = "UploadCancelledError";
  }
}

/** What went wrong, in terms a person can act on. Each kind has one plain message and next step. */
export type UploadFailureKind =
  | "network"
  | "too-large"
  | "expired"
  | "changed"
  | "busy"
  | "session"
  | "blocked"
  | "unsupported"
  | "rejected"
  | "unreadable"
  | "server";

const MESSAGES: Record<UploadFailureKind, string> = {
  network: "The connection was interrupted. Check your network, then retry to resume.",
  "too-large": "This file is over the upload size limit. Choose a smaller file.",
  expired: "This upload expired or was removed. Choose the file again to start a new upload.",
  changed: "The selected file changed during upload. Choose it again to start over.",
  busy: "Publisher is busy with other uploads. Wait a moment, then retry.",
  session: "Your session expired. Sign in again, then retry.",
  blocked: "This upload was not allowed. Reload Publish, then retry.",
  unsupported: "Publisher does not accept this type of file. Choose a different file.",
  rejected: "Publisher could not accept this upload. Check the file name and project, then retry.",
  unreadable: "The file could not be read. Choose it again, then retry.",
  server: "Publisher could not finish this upload. Retry in a moment."
};

/**
 * An upload failure whose `message` is safe to show. `detail` keeps the machine-readable cause
 * (status, error code, server or browser text) for the console, never for the page.
 */
export class UploadError extends Error {
  constructor(readonly kind: UploadFailureKind, message = MESSAGES[kind], readonly detail?: string) {
    super(message);
    this.name = "UploadError";
  }
}

/** The plain message for a failed upload request, chosen from its status and error code, never from server text. */
export function friendlyUploadError(status: number, code?: string) {
  return MESSAGES[uploadFailureKind(status, code)];
}

export function uploadFailureKind(status: number, code?: string): UploadFailureKind {
  if (code === "source_changed" || code === "replace_conflict") return "changed";
  if (code === "upload_busy" || code === "upload_capacity_reached") return "busy";
  if (code === "upload_not_found" || code === "not_found") return "expired";
  if (code === "payload_too_large" || code === "upload_link_quota_reached") return "too-large";
  if (code === "size_mismatch" || code === "checksum_mismatch" || code === "incomplete_upload") return "network";
  if (status === 0) return "network";
  if (status === 401) return "session";
  if (status === 403) return "blocked";
  if (status === 404 || status === 410) return "expired";
  if (status === 409) return "changed";
  if (status === 413) return "too-large";
  if (status === 415) return "unsupported";
  if (status === 429 || status === 503) return "busy";
  if (status >= 400 && status < 500) return "rejected";
  return "server";
}

/** The message to show when an error's own text is not fit for people. */
export function uploadErrorFallback(error: unknown): string {
  return MESSAGES[error instanceof UploadError ? error.kind : failureKindOf(error)];
}

/** Turns any failure inside the upload client into an `UploadError`, keeping the original text as `detail`. */
export function toUploadError(error: unknown): UploadError {
  if (error instanceof UploadError) return error;
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return new UploadError(failureKindOf(error), undefined, detail);
}

function failureKindOf(error: unknown): UploadFailureKind {
  const name = error instanceof Error || error instanceof DOMException ? error.name : "";
  if (name === "TypeError" || name === "TimeoutError" || name === "NetworkError") return "network";
  if (name === "NotReadableError" || name === "NotFoundError") return "unreadable";
  return "server";
}
