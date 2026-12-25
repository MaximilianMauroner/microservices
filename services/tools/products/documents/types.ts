export type DocumentFormat = "markdown" | "latex";
export type PublicDocument = {
  token: string;
  filename: string;
  format: DocumentFormat;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  pinned: boolean;
};
export type EditorContent = { type: string; attrs?: Record<string, unknown>; text?: string; content?: EditorContent[] };
export type DocumentSnapshot = { document: PublicDocument; content: EditorContent; version: number };
export type PresenceEntry = { userId: string; online: boolean; lastDisconnected: number; name?: string };
export type PresenceIdentity = { sessionId: string; userId: string; name: string };
export type CheckpointSummary = { _id: string; createdAt: number; createdBy: string; charCount: number; version: number };
export type CheckpointBody = Omit<CheckpointSummary, "charCount"> & { markdown: string };
export type CheckpointComparison = { older: CheckpointBody; newer: CheckpointBody };
export type SyncUpdate = {
  document: PublicDocument;
  version: number;
  steps: unknown[];
  clientIds: string[];
  presence: PresenceEntry[];
  checkpoints: CheckpointSummary[];
  /** When the first online viewer shows as offline, unless another beat arrives. */
  nextLapse?: number;
};
/** A poll sends the last `state` back, so the server knows what this client already shows. */
export type PolledUpdate = SyncUpdate & { state: string };
export type SubmitSteps = { version: number; clientId: string; steps: unknown[] };
export type SubmitResult = SyncUpdate & { status: "synced" | "rebase" };
export type CreateDocument = { requestId: string; filename: string; format: DocumentFormat; markdown: string };
/** Owner of documents created while signed out. No account has this subject, so no one lists or manages them. */
export const ANONYMOUS_DOCUMENT_OWNER = "anonymous";

export type ShareErrorCode = "DOCUMENT_UNAVAILABLE" | "DOCUMENT_TOO_LARGE" | "INVALID_EDITOR_PAYLOAD" | "INVALID_FILENAME" | "INVALID_CHECKPOINT" | "CHECKPOINT_LIMIT_REACHED" | "INVALID_DISPLAY_NAME" | "HISTORY_UNAVAILABLE" | "RATE_LIMITED";
export class ShareError extends Error {
  readonly data: { code: ShareErrorCode; message: string };
  constructor(code: ShareErrorCode, message: string) {
    super(message);
    this.name = "ShareError";
    this.data = { code, message };
  }
}
