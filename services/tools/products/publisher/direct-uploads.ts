import { commitTask, type CommitFence } from "../../platform/scheduler/leases.js";
import crypto from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import { commitArtifactVersion, lockArtifactVersion, replacementKey, type HtmlVersionReceipt } from "./html-versions.js";
import {
  createMultipartStorage, DirectUploadError, partCount, partSize,
  type DirectUploadDescription, type UploadPartDigest, type VerifiedPart
} from "./multipart-storage.js";

export const DIRECT_PART_BYTES = 20 * 1024 * 1024;
export const DIRECT_SESSION_MS = 2 * 60 * 60 * 1000;
const SIGNED_PART_SECONDS = 300;
const COMPLETION_TIMEOUT_MS = 15 * 60 * 1000;
const DROP_LINK_MAX_PENDING_UPLOADS = 3;
export const DROP_LINK_MAX_FILES = 200;
export const DROP_LINK_MAX_BYTES = 20_000_000_000;

/** `subject` is the person the upload belongs to. A drop upload belongs to the owner of its link. */
export type DirectUploadOwner = { audience: "browser" | "native" | "drop"; subject: string; uploadLinkId?: string };
type Session = {
  session_id: string;
  owner_subject: string;
  artifact_id: string;
  target_id: string | null;
  expected_object_key: string | null;
  receipt: HtmlVersionReceipt | null;
  audience: DirectUploadOwner["audience"];
  upload_link_id: string | null;
  description: DirectUploadDescription;
  upload_id: string | null;
  state: "creating" | "uploading" | "completing" | "completed" | "aborted" | "failed";
  parts: UploadPartDigest[];
  manifest: VerifiedPart[] | null;
  sha256: string | null;
  expires_at: Date;
};

export type DirectUploadResult = DirectUploadDescription & { id: string; sha256: string; updatedAt: Date };
export type DirectUploadIntent = { kind: "create" } | { kind: "replace"; targetId: string };
export type DirectUploadSession = { sessionId: string; partBytes: number; totalParts: number;
  expiresAt: string; state: Session["state"]; uploaded: number[]; replaceId?: string };
export type DirectUploads = ReturnType<typeof createDirectUploads>;

/** Postgres owns sessions and canonical commits. Session advisory locks serialize
 * all writers across web processes and disappear on restart. Durable manifests
 * precede S3 completion, so its ambiguous outcome can always be verified again. */
export function createDirectUploads(sql: Sql, bucket: ReturnType<typeof createMultipartStorage>, locks: Sql) {
  // Keep new bodies outside the legacy metadata backfill prefixes. Only a
  // verified Postgres commit can make these objects publicly retrievable.
  const key = (session: Session) => session.target_id
    ? replacementKey(session.target_id, session.artifact_id) : `transfers/${session.artifact_id}`;
  const canonicalId = (session: Session) => session.target_id ?? session.artifact_id;

  async function load(id: string, owner: DirectUploadOwner) {
    const [session] = await sql<Session[]>`select * from artifacts.upload_sessions where session_id = ${id}::uuid`;
    if (!session || session.audience !== owner.audience || session.owner_subject !== owner.subject
      || session.upload_link_id !== (owner.uploadLinkId ?? null)) {
      throw unavailable();
    }
    return session;
  }

  async function active(session: Session, tx: Sql | TransactionSql = sql) {
    if ((session.expires_at <= new Date() && !(session.target_id && session.state === "completed"))
      || ["aborted", "failed"].includes(session.state)) throw unavailable();
    if (session.target_id) {
      const rows = await tx`select id from artifacts.objects where id = ${session.target_id}
        and owner_subject = ${session.owner_subject} and kind = ${session.description.kind} and revoked_at is null
        and (expires_at is null or expires_at > clock_timestamp())`;
      if (!rows.length) throw unavailable();
    }
    if (!session.upload_link_id) return;
    const rows = await tx`select id from artifacts.upload_links where id = ${session.upload_link_id}::uuid
      and owner_subject = ${session.owner_subject} and revoked_at is null and expires_at > clock_timestamp()`;
    if (rows.length === 0) throw unavailable();
  }

  async function locked<T>(id: string, work: (tx: TransactionSql) => Promise<T>): Promise<T> {
    const result = await locks.begin(async tx => {
      const [row] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(hashtextextended('publisher:session:' || ${id}::uuid::text, 0)) locked`;
      if (!row?.locked) throw new DirectUploadError(409, "upload_busy", "The upload is processing another request. Retry shortly.");
      return { value: await work(tx) };
    });
    return result.value;
  }

  async function sessionView(session: Session, signal: AbortSignal): Promise<DirectUploadSession> {
    const parts = session.state === "uploading" && session.upload_id
      ? await bucket.parts(key(session), session.upload_id, signal) : [];
    return { sessionId: session.session_id, partBytes: session.description.partBytes,
      ...(session.target_id ? { replaceId: session.target_id } : {}),
      totalParts: partCount(session.description), expiresAt: session.expires_at.toISOString(),
      state: session.state, uploaded: parts.filter(part => part.bytes === partSize(session.description, part.number)
        && session.parts.some(digest => digest.number === part.number)).map(part => part.number) };
  }

  return {
    async create(id: string, owner: DirectUploadOwner, description: DirectUploadDescription, maxSessions: number,
      signal: AbortSignal, intent: DirectUploadIntent = { kind: "create" }) {
      // Commit the reservation before touching S3. Lost create responses remain
      // discoverable by this unique key and are removed by bounded cleanup.
      await sql.begin(async tx => {
        await tx`select pg_advisory_xact_lock(hashtextextended('publisher:session-capacity', 0))`;
        const existing = await tx`select session_id from artifacts.upload_sessions where session_id = ${id}::uuid`;
        if (existing.length) return;
        const [count] = await tx<{ count: number }[]>`select count(*)::int count from artifacts.upload_sessions
          where expires_at > now() and state in ('creating', 'uploading', 'completing')`;
        if ((count?.count ?? 0) >= maxSessions) throw new DirectUploadError(503, "upload_capacity_reached", "Too many uploads are pending. Retry shortly.");
        if (owner.uploadLinkId) await reserveDropLinkQuota(tx, owner.uploadLinkId, description.totalBytes);
        const target = intent.kind === "replace" ? await lockArtifactVersion(tx, intent.targetId, owner.subject, description.kind) : undefined;
        await tx`insert into artifacts.upload_sessions
          (session_id, owner_subject, artifact_id, target_id, expected_object_key, audience, upload_link_id, description, state, expires_at)
          values (${id}::uuid, ${owner.subject}, ${crypto.randomBytes(24).toString("base64url")},
            ${target?.id ?? null}, ${target?.object_key ?? null}, ${owner.audience}, ${owner.uploadLinkId ?? null}::uuid, ${tx.json(description)}, 'creating',
            now() + ${DIRECT_SESSION_MS} * interval '1 millisecond')`;
      });
      return locked(id, async () => {
        const session = await load(id, owner);
        if (session.target_id !== (intent.kind === "replace" ? intent.targetId : null)) {
          throw new DirectUploadError(409, "upload_conflict", "The upload request ID was already used for another operation.");
        }
        await active(session);
        for (const name of ["kind", "filename", "contentType", "totalBytes", "partBytes", "project"] as const) {
          if (session.description[name] !== description[name]) throw new DirectUploadError(409, "upload_conflict", "The upload request ID was already used for another file.");
        }
        if (session.state === "creating") {
          await bucket.remove(key(session), signal);
          const uploadId = await bucket.create(key(session), session.description, signal);
          await sql`update artifacts.upload_sessions set upload_id = ${uploadId}, state = 'uploading' where session_id = ${id}::uuid`;
          session.upload_id = uploadId;
          session.state = "uploading";
        }
        return sessionView(session, signal);
      });
    },

    async status(id: string, owner: DirectUploadOwner, signal: AbortSignal) {
      return locked(id, async () => {
        const session = await load(id, owner);
        await active(session);
        return sessionView(session, signal);
      });
    },

    async sign(id: string, owner: DirectUploadOwner, number: number, sha256: string, signal: AbortSignal) {
      return locked(id, async () => {
        const session = await load(id, owner);
        await active(session);
        if (session.state !== "uploading" || !session.upload_id) throw new DirectUploadError(409, "upload_conflict", "The upload no longer accepts parts.");
        if (!Number.isInteger(number) || number < 1 || number > partCount(session.description) || !/^[a-f0-9]{64}$/.test(sha256)) {
          throw new DirectUploadError(400, "invalid_part", "Part number or SHA-256 is invalid.");
        }
        const previous = session.parts.find(part => part.number === number);
        if (previous && previous.sha256 !== sha256) throw new DirectUploadError(409, "upload_conflict", "A resumed part must contain the same bytes.");
        if (!previous) await sql`update artifacts.upload_sessions set parts = ${sql.json([...session.parts, { number, sha256 }])} where session_id = ${id}::uuid`;
        const seconds = Math.min(SIGNED_PART_SECONDS, Math.floor((session.expires_at.getTime() - Date.now()) / 1000));
        if (seconds < 1) throw unavailable();
        return { url: await bucket.sign(key(session), session.upload_id, number, partSize(session.description, number), seconds), expiresIn: seconds };
      });
    },

    async complete(id: string, owner: DirectUploadOwner, maxConcurrent: number, signal: AbortSignal, expectedSha256?: string): Promise<DirectUploadResult> {
      return locked(id, async tx => {
        const session = await load(id, owner);
        await active(session);
        if (session.state === "completed") {
          const [object] = await tx<{ created_at: Date }[]>`select created_at from artifacts.objects where id = ${canonicalId(session)}
            and revoked_at is null and (expires_at is null or expires_at > clock_timestamp())`;
          if (!object || !session.sha256 || (session.target_id && !session.receipt)) throw unavailable();
          if (expectedSha256 !== undefined && session.sha256 !== expectedSha256) {
            throw new DirectUploadError(409, "source_changed", "The source file does not match the stored upload.");
          }
          return { ...withReceipt(session.description, session.receipt),
            id: canonicalId(session), sha256: session.sha256,
            updatedAt: session.receipt ? new Date(session.receipt.after.updated_at) : object.created_at };
        }
        await completionSlot(tx, maxConcurrent);
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(COMPLETION_TIMEOUT_MS)]);
        try {
          if (!session.upload_id) throw new DirectUploadError(409, "upload_not_ready", "Upload initialization must finish first.");
          if (session.state === "uploading") {
            const stored = await bucket.parts(key(session), session.upload_id, deadline);
            session.manifest = validateParts(session.description, session.parts, stored);
            await sql`update artifacts.upload_sessions set state = 'completing', manifest = ${sql.json(session.manifest)} where session_id = ${id}::uuid`;
          }
          if (!session.manifest) throw new Error("Completing upload has no durable manifest");
          if (await bucket.exists(key(session), deadline) === undefined) {
            await bucket.complete(key(session), session.upload_id, session.manifest, deadline);
          }
          const sha256 = await bucket.verify(key(session), session.description, session.manifest, deadline);
          deadline.throwIfAborted();
          if (expectedSha256 !== undefined && sha256 !== expectedSha256) {
            throw new DirectUploadError(409, "source_changed", "The source file does not match the stored upload.");
          }
          await active(session, tx);
          if (session.upload_link_id) {
            const links = await tx`select id from artifacts.upload_links where id = ${session.upload_link_id}::uuid
              and revoked_at is null and expires_at > clock_timestamp() for update`;
            if (!links.length) throw unavailable();
            // A session that expired while waiting no longer holds quota, so a new upload may already use it.
            const live = await tx`select 1 from artifacts.upload_sessions where session_id = ${id}::uuid and expires_at > clock_timestamp()`;
            if (!live.length) throw unavailable();
          }
          let description = session.description;
          let receipt: HtmlVersionReceipt | null = null;
          let updatedAt: Date;
          if (session.target_id && session.expected_object_key) {
            // A replaced file keeps its filename, URL, and expiry.
            receipt = await commitArtifactVersion(tx, session.target_id, session.owner_subject, session.expected_object_key, {
              kind: description.kind, objectKey: key(session), contentType: description.contentType,
              ...(description.kind === "html" ? { filename: description.filename } : {}),
              bytes: description.totalBytes, sha256, project: description.project
            });
            updatedAt = new Date(receipt.after.updated_at);
            description = withReceipt(description, receipt);
          } else {
            if (description.kind === "file") description = { ...description, fileExpiresAt: new Date(Math.max(
              Date.now() + (description.retentionMs ?? 0),
              Date.parse(description.fileExpiresAt ?? "")
            )).toISOString() };
            const [created] = await tx<{ updated_at: Date }[]>`insert into artifacts.objects
              (id, owner_subject, kind, filename, content_type, bytes, object_key, project, created_at, updated_at, expires_at, upload_link_id, sha256)
              values (${session.artifact_id}, ${session.owner_subject}, ${description.kind}, ${description.filename}, ${description.contentType},
                ${description.totalBytes}, ${key(session)}, ${description.project ?? null}, now(), now(),
                ${description.fileExpiresAt ?? null}, ${session.upload_link_id}::uuid, ${sha256})
              returning updated_at`;
            updatedAt = created!.updated_at;
          }
          await tx`update artifacts.upload_sessions set state = 'completed', sha256 = ${sha256}, receipt = ${receipt ? tx.json(receipt) : null},
            description = ${tx.json(session.target_id ? session.description : description)} where session_id = ${id}::uuid`;
          return { ...description, id: canonicalId(session), sha256, updatedAt };
        } catch (error) {
          if (error instanceof DirectUploadError && ([404, 422].includes(error.status) || error.code === "replace_conflict")) {
            await sql`update artifacts.upload_sessions set state = 'failed' where session_id = ${id}::uuid`;
          }
          // Keep storage and manifest after network/process failures. A retry
          // checks HEAD, verifies actual bytes, and performs the one canonical commit.
          throw error;
        }
      });
    },

    async abort(id: string, owner: DirectUploadOwner, signal: AbortSignal) {
      await locked(id, async () => {
        const session = await load(id, owner);
        if (session.state === "completed") return;
        await sql`update artifacts.upload_sessions set state = 'aborted' where session_id = ${id}::uuid`;
        await removeUnpublished(session, signal);
        await sql`update artifacts.upload_sessions set cleaned_at = now() where session_id = ${id}::uuid`;
      });
    },

    async cleanup(signal: AbortSignal = AbortSignal.timeout(60_000), fence?: CommitFence) {
      const sessions = await sql<Session[]>`select s.* from artifacts.upload_sessions s
        left join artifacts.upload_links l on l.id = s.upload_link_id
        left join artifacts.objects o on o.id = s.target_id
        where s.state <> 'completed' and (s.cleaned_at is null or (s.target_id is not null and s.expires_at > now() - interval '1 day'))
          and (s.expires_at <= now() or s.state in ('aborted', 'failed')
          or (s.target_id is not null and (o.id is null or o.revoked_at is not null))
          or (s.upload_link_id is not null and (l.revoked_at is not null or l.expires_at <= now())))
        order by s.cleaned_at is not null, s.expires_at limit 20`;
      const failures: unknown[] = [];
      for (const candidate of sessions) {
        try {
          await locked(candidate.session_id, async () => {
            const session = await load(candidate.session_id, { audience: candidate.audience,
              subject: candidate.owner_subject, uploadLinkId: candidate.upload_link_id ?? undefined });
            if (session.state !== "completed") {
              await commitTask(sql, fence, async (tx) => tx`update artifacts.upload_sessions set state = 'aborted' where session_id = ${session.session_id}::uuid`);
              await removeUnpublished(session, signal);
            }
            await commitTask(sql, fence, async (tx) => tx`update artifacts.upload_sessions set cleaned_at = now() where session_id = ${session.session_id}::uuid`);
          });
        } catch (error) {
          if (error instanceof DirectUploadError && error.code === "upload_busy") continue;
          signal.throwIfAborted();
          if (fence) failures.push(error);
          // Keep the reservation for the next sweep and continue other cleanup,
          // including the existing published-file retention work.
          console.error(JSON.stringify({ event: "publisher.upload_cleanup_failed",
            errorType: error instanceof Error ? error.name : "UnknownError" }));
        }
      }
      await commitTask(sql, fence, async (tx) => tx`delete from artifacts.upload_sessions where session_id in (
        select session_id from artifacts.upload_sessions where (cleaned_at is not null or state = 'completed')
        and target_id is null and expires_at < now() - interval '1 day' order by expires_at limit 500)`);
      if (failures.length) throw new AggregateError(failures, "Upload session cleanup failed");
    },
    async close() { bucket.close(); await locks.end(); }
  };

  async function removeUnpublished(session: Session, signal: AbortSignal) {
    const published = await sql`select id from artifacts.objects where object_key = ${key(session)}`;
    if (!published.length) await bucket.remove(key(session), signal);
  }
}

function withReceipt(description: DirectUploadDescription, receipt: HtmlVersionReceipt | null): DirectUploadDescription {
  if (!receipt) return description;
  const { after } = receipt;
  return { ...description, ...(after.project ? { project: after.project } : {}),
    ...(description.kind === "file" ? { filename: after.filename, ...(after.expires_at ? { fileExpiresAt: after.expires_at } : {}) } : {}) };
}

function unavailable() { return new DirectUploadError(404, "upload_not_found", "The upload was not found, expired, or revoked."); }

/** Completion locks the same link row while it turns a pending session into a stored file,
 * so one usage read here never misses or double-counts that file. */
async function reserveDropLinkQuota(tx: TransactionSql, uploadLinkId: string, totalBytes: number) {
  const links = await tx`select id from artifacts.upload_links where id = ${uploadLinkId}::uuid
    and revoked_at is null and expires_at > clock_timestamp() for update`;
  if (!links.length) throw unavailable();
  const [usage] = await tx<{ pending: number; files: number; bytes: number }[]>`
    select count(*) filter (where pending)::int pending, count(*)::int files, coalesce(sum(bytes), 0)::float8 bytes from (
      select false pending, bytes from artifacts.objects where upload_link_id = ${uploadLinkId}::uuid and revoked_at is null
      union all
      select true, (description->>'totalBytes')::bigint from artifacts.upload_sessions
        where upload_link_id = ${uploadLinkId}::uuid and expires_at > now() and state in ('creating', 'uploading', 'completing')
    ) link_usage`;
  if (usage!.pending >= DROP_LINK_MAX_PENDING_UPLOADS) {
    throw new DirectUploadError(429, "upload_capacity_reached", `This link already has ${DROP_LINK_MAX_PENDING_UPLOADS} pending uploads.`);
  }
  if (usage!.files >= DROP_LINK_MAX_FILES || usage!.bytes + totalBytes > DROP_LINK_MAX_BYTES) {
    throw new DirectUploadError(413, "upload_link_quota_reached", `This link takes at most ${DROP_LINK_MAX_FILES} files `
      + `and ${DROP_LINK_MAX_BYTES / 1e9} GB in total. Ask the link owner for a new link.`);
  }
}

async function completionSlot(tx: TransactionSql, maximum: number) {
  for (let slot = 0; slot < maximum; slot += 1) {
    const [row] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(hashtextextended(${'publisher:completion:' + slot}, 0)) locked`;
    if (row?.locked) return;
  }
  throw new DirectUploadError(503, "upload_capacity_reached", "The service is processing its maximum number of uploads.");
}

function validateParts(description: DirectUploadDescription, digests: UploadPartDigest[], stored: Array<{ number: number; bytes: number; etag: string }>): VerifiedPart[] {
  const manifest: VerifiedPart[] = [];
  for (let number = 1; number <= partCount(description); number += 1) {
    const part = stored.find(part => part.number === number);
    const digest = digests.find(part => part.number === number);
    if (!part || !digest) throw new DirectUploadError(409, "incomplete_upload", "Some upload parts are missing. Resume the upload.");
    if (part.bytes !== partSize(description, number)) throw new DirectUploadError(422, "size_mismatch", "Stored part size does not match the upload.");
    manifest.push({ ...part, sha256: digest.sha256 });
  }
  if (stored.length !== manifest.length) throw new DirectUploadError(422, "size_mismatch", "The upload has unexpected parts.");
  return manifest;
}
