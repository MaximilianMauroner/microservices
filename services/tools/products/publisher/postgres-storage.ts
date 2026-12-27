import { commitTask, type CommitFence } from "../../platform/scheduler/leases.js";
import crypto from "node:crypto";
import { type Sql, type TransactionSql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import {
  type GetStoredObjectOptions,
  htmlKey,
  HtmlUpdateConflictError,
  RangeNotSatisfiableError,
  temporaryFileKey,
  type ListUploadsOptions,
  type S3UploadStorageConfig,
  type StoredUploadPage,
  type StoredUploadSummary,
  type StorageOperationOptions,
  type StoredTemporaryFile,
  type UploadListCursor,
  UploadLinkInactiveError,
  type UploadBodyStorage,
  type UploadStorage
} from "./storage.js";
import { createS3BodyStorage, summarizeUploads, matchesUploadProject } from "./storage.js";
import { createDirectUploads, DIRECT_PART_BYTES } from "./direct-uploads.js";
import { createMultipartStorage } from "./multipart-storage.js";
import { DirectUploadError } from "./multipart-storage.js";
import { commitArtifactVersion, replacementKey, type HtmlVersionReceipt } from "./html-versions.js";

import { classifyUpload, DEFAULT_UPLOAD_LIST_CRITERIA, serializeUploadListCriteria, type UploadListSort } from "./upload-list.js";

type ArtifactRow = {
  id: string;
  owner_subject: string;
  kind: "html" | "file";
  filename: string;
  content_type: string;
  bytes: string;
  object_key: string;
  project: string | null;
  created_at: Date;
  updated_at: Date;
  expires_at: Date | null;
  upload_link_id: string | null;
  sha256: string | null;
};

type PendingOperation = {
  operation_id: string;
  artifact_id: string;
  owner_id: string;
  owner_subject: string;
  operation_kind: "put_html" | "put_file" | "delete";
  payload: UpsertArtifact | string | null;
};

const EXPIRY_LEASE_MS = 5 * 60 * 1000;
const OPERATION_LEASE_MS = 6 * 60 * 60 * 1000;
/** After an attempt that failed, nobody works on the operation any more. */
const RETRY_LEASE_MS = 60 * 1000;

/** Keeps file bodies in S3 while making Postgres authoritative for metadata. */
export function createPostgresUploadStorage(
  s3Config: S3UploadStorageConfig,
  databaseUrl: string
): UploadStorage {
  const bodies = createS3BodyStorage(s3Config);
  const sql = connectPostgres(databaseUrl, { max: 5, idle_timeout: 120 });
  const storage = createMetadataBackedUploadStorage(bodies, sql);
  // Separate bounded lock connections keep long verification reads from
  // starving the durable writes that must happen before S3 completion.
  const locks = connectPostgres(databaseUrl, { max: 2, idle_timeout: 120 });
  storage.directUploads = createDirectUploads(sql, createMultipartStorage(s3Config), locks);
  const endpoint = new URL(s3Config.endpoint);
  storage.uploadOrigins = [endpoint.origin, ...(s3Config.forcePathStyle ? [] :
    [`${endpoint.protocol}//${s3Config.bucket}.${endpoint.host}`])];
  return storage;
}

export function createMetadataBackedUploadStorage(
  bodies: UploadBodyStorage,
  sql: Sql
): UploadStorage {
  async function readHtml(id: string, options: GetStoredObjectOptions | undefined, ownerSubject?: string) {
    await reconcileArtifactOperations(bodies, sql, options);
    const row = await find(sql, id, "html", ownerSubject);
    if (!row) return null;
    const object = await bodies.getHtml(id, { ...options, objectKey: row.object_key });
    if (!object) return null;
    const { project: _legacyProject, ...body } = object;
    return { ...body, version: row.object_key, bytes: Number(row.bytes), sha256: row.sha256 ?? body.sha256, lastModified: row.updated_at, ...(row.project ? { project: row.project } : {}) };
  }

  async function deleteArtifact(id: string, ownerSubject: string, options?: StorageOperationOptions) {
    const operation = await revoke(sql, id, ownerSubject);
    if (!operation) return;
    // Keep the durable intent on failure: a later read/list/cleanup retries the idempotent delete.
    await releaseOnFailure(sql, operation, () => deleteArtifactBodies(bodies, sql, id, options));
    await finishRevoke(sql, operation, id);
  }

  return {
    owner(ownerSubject) {
      return {
        async putHtml(id, filePath, metadata, options) {
          await reconcileArtifactOperations(bodies, sql, options);
          const current = await find(sql, id, "html");
          if (current && current.owner_subject !== ownerSubject) throw new HtmlUpdateConflictError();
          if (options?.expectedObjectKey && current?.object_key !== options.expectedObjectKey) throw new HtmlUpdateConflictError();
          if (options?.ifMatch) {
            if (!current) throw new HtmlUpdateConflictError();
            const previous = await bodies.getHtml(id, { ...options, headOnly: true, objectKey: current.object_key });
            previous?.body.destroy();
            if (previous?.etag !== options.ifMatch) throw new HtmlUpdateConflictError();
          }
          const stagingId = current ? crypto.randomBytes(24).toString("base64url") : undefined;
          const objectKey = stagingId ? replacementKey(id, stagingId) : htmlKey(id);
          const now = new Date();
          const intended: UpsertArtifact = {
            id, ownerSubject, kind: "html", filename: metadata.originalName,
            contentType: "text/html; charset=utf-8", bytes: metadata.bytes,
            objectKey, project: metadata.project, sha256: metadata.sha256, now,
            ...(current && stagingId ? { expectedObjectKey: current.object_key, stagingId } : {})
          };
          await runDurableMutation({
            prepare: () => prepare(sql, id, "put_html", intended, ownerSubject),
            mutate: async () => {
              await bodies.putHtml(id, filePath, metadata, { ...options, ifMatch: undefined, objectKey });
              if (!(await matchesStoredBody(bodies, intended, options))) throw new Error("Stored HTML does not match the staged upload");
            },
            reconcile: (operation) => releaseOnFailure(sql, operation, () => reconcileOperation(bodies, sql, { operation_id: operation.operationId, owner_id: operation.ownerId, owner_subject: ownerSubject, artifact_id: id, operation_kind: "put_html", payload: intended }, options)),
            finalize: async (operation) => {
              if (await finalizePut(sql, operation, intended) === "replace_conflict") throw new HtmlUpdateConflictError();
            }
          }).catch(async (error: unknown) => { if (!current) await removeUnpublished(bodies, sql, id, ownerSubject); throw error; });
        },
        getHtml: (id, options) => readHtml(id, options, ownerSubject),
        async putTemporaryFile(id, filePath, metadata, options) {
          await reconcileArtifactOperations(bodies, sql, options);
          const now = new Date();
          const intended: UpsertArtifact = {
            id, ownerSubject, kind: "file", filename: metadata.originalName,
            contentType: metadata.contentType, bytes: metadata.bytes,
            objectKey: temporaryFileKey(id), expiresAt: metadata.expiresAt,
            uploadLinkId: metadata.uploadLinkId, sha256: metadata.sha256, now
          };
          let finalized = false;
          let finalizationOperation: OperationOwner | undefined;
          await runDurableMutation({
            prepare: () => prepare(sql, id, "put_file", intended, ownerSubject),
            mutate: () => bodies.putTemporaryFile(id, filePath, metadata, options),
            reconcile: (operation) => releaseOnFailure(sql, operation, () => reconcileOperation(bodies, sql, { operation_id: operation.operationId, owner_id: operation.ownerId, owner_subject: ownerSubject, artifact_id: id, operation_kind: "put_file", payload: intended }, options)),
            finalize: async (operation) => {
              finalizationOperation = operation;
              finalized = await finalizePut(sql, operation, intended) === "committed";
            }
          }).catch(async (error: unknown) => { await removeUnpublished(bodies, sql, id, ownerSubject); throw error; });
          if (!finalized) {
            if (!finalizationOperation) throw new Error("Guest upload finalization lost its operation owner");
            await bodies.deleteUpload(id, options);
            await finalizeDelete(sql, finalizationOperation, id);
            throw new UploadLinkInactiveError();
          }
        },
        async listUploads(asOf, options) {
          await reconcileArtifactOperations(bodies, sql, options);
          const rows = await sql<ArtifactRow[]>`
            select id, owner_subject, kind, filename, content_type, bytes::text, object_key, project,
                   created_at, updated_at, expires_at
            from artifacts.objects where revoked_at is null and owner_subject = ${ownerSubject}
          `;
          return pageArtifactMetadata(rows.map(toSummary), asOf, options);
        },
        async updateHtmlProject(id, project) {
          await reconcileArtifactOperations(bodies, sql);
          const rows = await sql<{ id: string }[]>`
            update artifacts.objects set project = ${project}, updated_at = now()
            where id = ${id} and owner_subject = ${ownerSubject} and kind = 'html' and revoked_at is null returning id
          `;
          return rows.length === 1;
        },
        async updateFileExpiry(id, expiresAt, options) {
          await reconcileArtifactOperations(bodies, sql, options);
          const row = await find(sql, id, "file", ownerSubject);
          if (!row) return false;
          const bodyUpdated = await bodies.updateFileExpiry(id, expiresAt, { ...options, objectKey: row.object_key });
          if (!bodyUpdated) return false;
          const rows = await sql<{ id: string }[]>`
            update artifacts.objects set expires_at = ${expiresAt}, updated_at = now()
            where id = ${id} and owner_subject = ${ownerSubject} and kind = 'file' and revoked_at is null returning id
          `;
          if (rows.length === 0) await bodies.deleteUpload(id, options);
          return rows.length === 1;
        },
        async deleteUpload(id, options) {
          const [row] = await sql<{ owner_subject: string }[]>`select owner_subject from artifacts.objects where id = ${id}`;
          if (row && row.owner_subject !== ownerSubject) return;
          await deleteArtifact(id, ownerSubject, options);
        }
      };
    },
    getHtml: (id, options) => readHtml(id, options),
    async getTemporaryFile(id, options) {
      await reconcileArtifactOperations(bodies, sql, options);
      const row = await find(sql, id, "file");
      if (!row) return null;
      let object: StoredTemporaryFile | null;
      try {
        object = await bodies.getTemporaryFile(id, { ...options, objectKey: row.object_key });
      } catch (error) {
        if (error instanceof RangeNotSatisfiableError) {
          throw new RangeNotSatisfiableError(error.totalBytes, row.expires_at ?? undefined);
        }
        throw error;
      }
      if (!object) return null;
      const { expiresAt: _objectExpiry, ...body } = object;
      return {
        ...body,
        // A ranged read carries one slice. Its own length has to survive, or the
        // response states a Content-Length that contradicts its Content-Range.
        bytes: body.contentRange ? body.bytes : Number(row.bytes),
        contentType: row.content_type,
        originalName: row.filename,
        ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
        lastModified: row.updated_at,
        sha256: row.sha256 ?? body.sha256
      };
    },
    async presignTemporaryFile(id, expiresInSeconds, delivery) {
      await reconcileArtifactOperations(bodies, sql);
      const row = await find(sql, id, "file");
      if (!row) return null;
      return bodies.presignTemporaryFile?.(id, expiresInSeconds, delivery, { objectKey: row.object_key }) ?? null;
    },
    async oldestExpiredFile(cutoff) {
      const [row] = await sql`select least(
        (select min(expires_at) from artifacts.objects
          where kind = 'file' and revoked_at is null and expires_at <= ${cutoff}),
        (select min(created_at) from artifacts.operations where operation_kind = 'delete')
      ) oldest`;
      return row?.oldest ?? undefined;
    },
    async deleteExpiredTemporaryFiles(cutoff, options) {
      const fence = options?.fence;
      const failures: unknown[] = [];
      await this.directUploads?.cleanup(options?.signal, fence).catch(error => failures.push(error));
      let deleted = 0;
      for (let attempt = 0; attempt < 50; attempt++) {
        options?.signal?.throwIfAborted();
        const pending = await commitTask(sql, fence, async (tx) => {
          const ownerId = crypto.randomUUID();
          const [retry] = await tx`update artifacts.operations set owner_id = ${ownerId},
            lease_until = now() + ${EXPIRY_LEASE_MS} * interval '1 millisecond'
            where operation_id = (select operation_id from artifacts.operations
              where operation_kind = 'delete' and lease_until <= now() order by created_at limit 1 for update skip locked)
            returning operation_id, artifact_id`;
          if (retry) {
            await tx`update artifacts.objects set revoked_at = coalesce(revoked_at, now()) where id = ${retry.artifact_id}`;
            return { id: String(retry.artifact_id), operation: { operationId: String(retry.operation_id), ownerId } };
          }
          const [row] = await tx<{ id: string; owner_subject: string }[]>`select id, owner_subject from artifacts.objects
            where kind = 'file' and revoked_at is null and expires_at <= ${cutoff}
            and not exists (select 1 from artifacts.operations where artifact_id = objects.id)
            order by expires_at, id limit 1 for update skip locked`;
          if (!row) return;
          const operation = await prepare(tx, row.id, "delete", null, row.owner_subject, EXPIRY_LEASE_MS);
          await tx`update artifacts.objects set revoked_at = now() where id = ${row.id}`;
          return { id: row.id, operation };
        });
        if (!pending) break;
        try {
          await deleteArtifactBodies(bodies, sql, pending.id, options);
          await finalizeDelete(sql, pending.operation, pending.id, fence);
        } catch (error) {
          const mine = await commitTask(sql, fence, async tx => tx`update artifacts.operations
            set lease_until = now() + interval '1 minute'
            where operation_id = ${pending.operation.operationId} and owner_id = ${pending.operation.ownerId} returning operation_id`);
          // Otherwise its owner revoked the file meanwhile, and that finishes the rest.
          if (mine.length) failures.push(error);
          continue;
        }
        deleted++;
      }
      if (failures.length) throw new AggregateError(failures, "Upload cleanup failed");
      return deleted;
    },
    async close() {
      await this.directUploads?.close();
      await bodies.close?.();
      await sql.end();
    }
  };
}

type UpsertArtifact = {
  id: string; ownerSubject: string; kind: "html" | "file"; filename: string; contentType: string;
  bytes: number; objectKey: string; project?: string; expiresAt?: Date; uploadLinkId?: string; sha256: string; now: Date;
  expectedObjectKey?: string; stagingId?: string;
};

export async function runDurableMutation(options: {
  prepare: () => Promise<OperationOwner>;
  mutate: () => Promise<void>;
  reconcile: (operation: OperationOwner) => Promise<void>;
  finalize: (operation: OperationOwner) => Promise<void>;
}) {
  const operation = await options.prepare();
  try { await options.mutate(); }
  catch (error) { await options.reconcile(operation); throw error; }
  await options.finalize(operation);
}

export type OperationOwner = Readonly<{ operationId: string; ownerId: string }>;

async function prepare(sql: Sql | TransactionSql, artifactId: string, kind: PendingOperation["operation_kind"], payload: UpsertArtifact | null, ownerSubject: string, leaseMs = OPERATION_LEASE_MS) {
  const operationId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  await sql`insert into artifacts.operations (operation_id, artifact_id, owner_id, owner_subject, lease_until, operation_kind, payload)
    values (${operationId}, ${artifactId}, ${ownerId}, ${ownerSubject}, now() + ${leaseMs} * interval '1 millisecond', ${kind}, ${payload ? sql.json(payload) : null})`;
  return { operationId, ownerId };
}

/**
 * Hides an artifact right away. An interrupted upload to it can still hold the only operation that an artifact can have, so this
 * turns that one into the delete. Its writer no longer owns it then and cannot publish any more.
 */
async function revoke(sql: Sql, id: string, ownerSubject: string): Promise<OperationOwner | undefined> {
  const ownerId = crypto.randomUUID(), operationId = crypto.randomUUID();
  return sql.begin(async (tx) => {
    const [row] = await tx<{ operation_id: string; payload: UpsertArtifact | string | null }[]>`
      insert into artifacts.operations as pending (operation_id, artifact_id, owner_id, owner_subject, lease_until, operation_kind)
      values (${operationId}, ${id}, ${ownerId}, ${ownerSubject}, now() + ${OPERATION_LEASE_MS} * interval '1 millisecond', 'delete')
      on conflict (artifact_id) do update set owner_id = excluded.owner_id, lease_until = excluded.lease_until, operation_kind = 'delete'
        where pending.owner_subject = excluded.owner_subject
      returning operation_id, payload`;
    if (!row) return undefined;
    // The caller has checked the owner already, but someone's first upload can publish the page at any time. So without a page of
    // this owner, or an interrupted upload of theirs, there is nothing to revoke.
    const [page] = await tx<{ owner_subject: string }[]>`select owner_subject from artifacts.objects where id = ${id} for update`;
    if (page ? page.owner_subject !== ownerSubject : row.operation_id === operationId) {
      await tx`delete from artifacts.operations where operation_id = ${row.operation_id} and owner_id = ${ownerId}`;
      return undefined;
    }
    if (row.payload) {
      if (typeof row.payload === "object") await abandonReplacement(tx, row.operation_id, { ...row.payload, ownerSubject });
      // The file of a first upload can still arrive later. This hidden row keeps the metadata import of a deployment from listing it.
      if (!page) {
        const { kind, filename, contentType, bytes, objectKey, sha256 } = hydratePayload(row.payload);
        await tx`insert into artifacts.objects (id, owner_subject, kind, filename, content_type, bytes, object_key, created_at, updated_at, sha256, revoked_at)
          values (${id}, ${ownerSubject}, ${kind}, ${filename}, ${contentType}, ${bytes}, ${objectKey}, now(), now(), ${sha256 ?? null}, now()) on conflict (id) do nothing`;
      }
      await tx`update artifacts.operations set payload = null where operation_id = ${row.operation_id}`;
    }
    await tx`update artifacts.objects set revoked_at = coalesce(revoked_at, now()) where id = ${id}`;
    return { operationId: row.operation_id, ownerId };
  });
}

/**
 * A first upload that failed because it was revoked meanwhile can have stored its file after the revoke. Nothing else knows about
 * that file. This holds the operation of the page while it removes the file, so nobody can publish it at the same time. An upload
 * that is still pending keeps its operation and its file for the recovery.
 */
async function removeUnpublished(bodies: UploadBodyStorage, sql: Sql, id: string, ownerSubject: string) {
  const operationId = crypto.randomUUID(), ownerId = crypto.randomUUID();
  try {
    const remove = await sql.begin(async (tx) => {
      const [held] = await tx<{ operation_id: string }[]>`
        insert into artifacts.operations as pending (operation_id, artifact_id, owner_id, owner_subject, lease_until, operation_kind)
        values (${operationId}, ${id}, ${ownerId}, ${ownerSubject}, now() + ${OPERATION_LEASE_MS} * interval '1 millisecond', 'delete')
        on conflict (artifact_id) do update set owner_id = excluded.owner_id, lease_until = excluded.lease_until
          where pending.owner_subject = excluded.owner_subject and pending.operation_kind = 'delete'
        returning operation_id`;
      if (!held) return undefined;
      const [page] = await tx<{ revoked_at: Date | null }[]>`select revoked_at from artifacts.objects where id = ${id}`;
      // The recovery has published it after all. A revoke that was taken over goes on below.
      if (page && !page.revoked_at && held.operation_id === operationId) {
        await tx`delete from artifacts.operations where operation_id = ${operationId}`;
        return undefined;
      }
      // The server version before this one can have stopped between preparing a delete and hiding the page.
      if (page) await tx`update artifacts.objects set revoked_at = coalesce(revoked_at, now()) where id = ${id}`;
      return { operationId: held.operation_id, ownerId };
    });
    if (!remove) return;
    await releaseOnFailure(sql, remove, () => deleteArtifactBodies(bodies, sql, id));
    await finishRevoke(sql, remove, id);
  } catch (error) {
    // The upload has its own error to report, and the operation lets a later request try again.
    console.error(JSON.stringify({ event: "publisher.unpublished_cleanup_failed", artifactId: id, errorType: error instanceof Error ? error.name : "UnknownError" }));
  }
}

/**
 * Another revoke that took this over meanwhile finishes the rest. The metadata import of a deployment can have listed the page
 * while its file still existed, so this hides it again.
 */
async function finishRevoke(sql: Sql, operation: OperationOwner, id: string) {
  await sql.begin(async (tx) => {
    const mine = await tx`delete from artifacts.operations where operation_id = ${operation.operationId} and owner_id = ${operation.ownerId} returning 1`;
    if (mine.length) await tx`update artifacts.objects set revoked_at = coalesce(revoked_at, now()) where id = ${id}`;
  });
}

/** Leaves the unpublished body of a replacement to the cleanup of failed uploads. */
async function abandonReplacement(tx: TransactionSql, operationId: string, value: UpsertArtifact) {
  if (!value.expectedObjectKey || !value.stagingId) return;
  await tx`insert into artifacts.upload_sessions
    (session_id, owner_subject, artifact_id, target_id, expected_object_key, audience, description, state, sha256, expires_at)
    values (${operationId}::uuid, ${value.ownerSubject}, ${value.stagingId}, ${value.id}, ${value.expectedObjectKey},
      'native', ${tx.json(sessionDescription(value))}, 'failed', ${value.sha256}, now())`;
}

function sessionDescription(value: UpsertArtifact) {
  return { kind: value.kind, filename: value.filename, contentType: value.contentType,
    totalBytes: value.bytes, partBytes: DIRECT_PART_BYTES, ...(value.project ? { project: value.project } : {}) };
}

/** Lets the next request try again soon when an attempt fails, instead of after the whole lease. */
async function releaseOnFailure(sql: Sql, operation: OperationOwner, attempt: () => Promise<void>) {
  try { await attempt(); } catch (error) {
    await sql`update artifacts.operations set lease_until = now() + ${RETRY_LEASE_MS} * interval '1 millisecond'
      where operation_id = ${operation.operationId} and owner_id = ${operation.ownerId}`.catch(() => undefined);
    throw error;
  }
}

async function finalizePut(sql: Sql, operation: OperationOwner, value: UpsertArtifact): Promise<"committed" | "inactive_link" | "replace_conflict"> {
  const { expectedObjectKey, stagingId } = value;
  try { return await sql.begin(async (tx) => {
    await requireOwnership(tx, operation);
    const finalized = value.uploadLinkId
      ? await lockActiveUploadLink(tx, value.uploadLinkId, value.ownerSubject)
      : true;
    if (finalized) {
      if (value.kind === "html" && expectedObjectKey && stagingId) {
        const receipt = await commitArtifactVersion(tx, value.id, value.ownerSubject, expectedObjectKey, {
          kind: "html", objectKey: value.objectKey, filename: value.filename, contentType: value.contentType, bytes: value.bytes,
          sha256: value.sha256, project: value.project
        }, operation.operationId);
        await tx`insert into artifacts.upload_sessions
          (session_id, owner_subject, artifact_id, target_id, expected_object_key, audience, description, state, sha256, receipt, expires_at)
          values (${operation.operationId}::uuid, ${value.ownerSubject}, ${stagingId}, ${value.id}, ${expectedObjectKey},
            'native', ${tx.json(sessionDescription(value))}, 'completed', ${value.sha256}, ${tx.json(receipt)}, now())`;
      } else await upsert(tx, value);
      await tx`delete from artifacts.operations where operation_id = ${operation.operationId} and owner_id = ${operation.ownerId}`;
    } else {
      await tx`update artifacts.operations set operation_kind = 'delete', payload = null
        where operation_id = ${operation.operationId} and owner_id = ${operation.ownerId}`;
    }
    return finalized ? "committed" : "inactive_link";
  }); } catch (error) {
    if (value.kind === "html" && expectedObjectKey && stagingId
      && error instanceof DirectUploadError && ["replace_conflict", "upload_not_found"].includes(error.code)) {
      await sql.begin(async (tx) => {
        await requireOwnership(tx, operation);
        await abandonReplacement(tx, operation.operationId, value);
        await tx`delete from artifacts.operations where operation_id = ${operation.operationId} and owner_id = ${operation.ownerId}`;
      });
      return "replace_conflict";
    }
    throw error;
  }
}

async function lockActiveUploadLink(sql: TransactionSql, uploadLinkId: string, ownerSubject: string) {
  const rows = await sql<{ id: string }[]>`
    select id::text from artifacts.upload_links
    where id = ${uploadLinkId}::uuid and owner_subject = ${ownerSubject} and revoked_at is null and expires_at > now()
    for update`;
  return rows.length === 1;
}

async function finalizeDelete(sql: Sql, operation: OperationOwner, id: string, fence?: CommitFence) {
  await commitTask(sql, fence, async (tx) => {
    await requireOwnership(tx, operation);
    await tx`update artifacts.objects set revoked_at = coalesce(revoked_at, now()) where id = ${id}`;
    await tx`delete from artifacts.operations where operation_id = ${operation.operationId} and owner_id = ${operation.ownerId}`;
  });
}

export async function reconcileArtifactOperations(bodies: UploadBodyStorage, sql: Sql, options?: { signal?: AbortSignal }) {
  const expired = await sql<{ operation_id: string }[]>`select operation_id from artifacts.operations where lease_until <= now() order by created_at`;
  for (const { operation_id } of expired) {
    const ownerId = crypto.randomUUID();
    const [operation] = await sql<PendingOperation[]>`
      update artifacts.operations set owner_id = ${ownerId}, lease_until = now() + ${OPERATION_LEASE_MS} * interval '1 millisecond'
      where operation_id = ${operation_id} and lease_until <= now()
      returning operation_id, artifact_id, owner_id, owner_subject, operation_kind, payload`;
    if (!operation) continue;
    try { await releaseOnFailure(sql, owner(operation), () => reconcileOperation(bodies, sql, operation, options)); }
    catch (error) {
      options?.signal?.throwIfAborted();
      // This request can be about something else, and a later one tries again.
      console.error(JSON.stringify({ event: "publisher.artifact_recovery_failed", operationId: operation_id,
        artifactId: operation.artifact_id, errorType: error instanceof Error ? error.name : "UnknownError" }));
    }
  }
}

async function reconcileOperation(bodies: UploadBodyStorage, sql: Sql, operation: PendingOperation, request?: { signal?: AbortSignal }) {
  // The request can be about another page and name its file, so only the signal is taken over.
  const options = request?.signal ? { signal: request.signal } : {};
  if (operation.operation_kind === "delete") {
    await sql`update artifacts.objects set revoked_at = coalesce(revoked_at, now()) where id = ${operation.artifact_id}`;
    await deleteArtifactBodies(bodies, sql, operation.artifact_id, options);
    await finalizeDelete(sql, owner(operation), operation.artifact_id);
    return;
  }
  if (!operation.payload) throw new Error(`Artifact operation ${operation.operation_id} has no payload`);
  const payload = { ...hydratePayload(operation.payload), ownerSubject: operation.owner_subject };
  let unpublished = false;
  if (!payload.expectedObjectKey) {
    const [current] = await sql<{ object_key: string; revoked_at: Date | null }[]>`
      select object_key, revoked_at from artifacts.objects where id = ${payload.id}`;
    if (current && (current.revoked_at || current.object_key !== payload.objectKey)) {
      await sql`delete from artifacts.operations where operation_id = ${operation.operation_id} and owner_id = ${operation.owner_id}`;
      return;
    }
    if (!current && ![htmlKey(payload.id), temporaryFileKey(payload.id)].includes(payload.objectKey)) {
      console.error(JSON.stringify({ event: "publisher.artifact_recovery_needed",
        operationId: operation.operation_id, artifactId: operation.artifact_id, reason: "legacy_base_missing" }));
      return;
    }
    unpublished = !current;
  }
  if (await matchesStoredBody(bodies, payload, options)) {
    const operationOwner = owner(operation);
    const outcome = await finalizePut(sql, operationOwner, payload);
    if (outcome === "inactive_link") {
      await bodies.deleteUpload(operation.artifact_id, options);
      await finalizeDelete(sql, operationOwner, operation.artifact_id);
    }
  }
  else {
    if (unpublished) {
      // Nothing else knows about what a damaged first upload left behind. Once this is a delete, a writer that is still at work cannot publish the file any more.
      const claimed = await sql`update artifacts.operations set operation_kind = 'delete', payload = null
        where operation_id = ${operation.operation_id} and owner_id = ${operation.owner_id} returning operation_id`;
      if (!claimed.length) return;
      await bodies.deleteUpload(operation.artifact_id, options);
      await finalizeDelete(sql, owner(operation), operation.artifact_id);
      return;
    }
    await sql`delete from artifacts.operations where operation_id = ${operation.operation_id} and owner_id = ${operation.owner_id}`;
  }
}

async function deleteArtifactBodies(bodies: UploadBodyStorage, sql: Sql, id: string, options?: { signal?: AbortSignal }) {
  const rows = await sql<{ object_key: string }[]>`select object_key from artifacts.objects where id = ${id}`;
  const versions = await sql<{ receipt: HtmlVersionReceipt | null }[]>`select receipt from artifacts.upload_sessions where target_id = ${id}`;
  const keys = new Set(rows.map(row => row.object_key));
  for (const { receipt } of versions) {
    if (!receipt) continue;
    if (receipt.format !== 1 || receipt.before.id !== id || receipt.after.id !== id) throw new Error("Invalid HTML version receipt");
    keys.add(receipt.before.object_key);
    keys.add(receipt.after.object_key);
  }
  for (const objectKey of keys) await bodies.deleteUpload(id, { ...options, objectKey });
  await bodies.deleteUpload(id, options);
}

async function matchesStoredBody(bodies: UploadBodyStorage, value: UpsertArtifact, options?: { signal?: AbortSignal }) {
  const stored = value.kind === "html"
    ? await bodies.getHtml(value.id, { signal: options?.signal, objectKey: value.objectKey })
    : await bodies.getTemporaryFile(value.id, { signal: options?.signal, objectKey: value.objectKey });
  if (!stored) return false;
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  try {
    for await (const chunk of stored.body) {
      options?.signal?.throwIfAborted();
      bytes += chunk.length;
      if (bytes > value.bytes) return false;
      hash.update(chunk);
    }
    return bytes === value.bytes && hash.digest("hex") === value.sha256;
  } finally { stored.body.destroy(); }
}

function owner(operation: PendingOperation): OperationOwner { return { operationId: operation.operation_id, ownerId: operation.owner_id }; }

async function requireOwnership(sql: TransactionSql, operation: OperationOwner) {
  const rows = await sql<{ operation_id: string }[]>`select operation_id from artifacts.operations
    where operation_id = ${operation.operationId} and owner_id = ${operation.ownerId} for update`;
  assertOperationOwnership(rows.length === 1, operation.operationId);
}

export function assertOperationOwnership(owned: boolean, operationId: string) {
  if (!owned) throw new Error(`Artifact operation ${operationId} is no longer owned by this writer`);
}

function hydratePayload(payload: UpsertArtifact | string): Omit<UpsertArtifact, "ownerSubject"> {
  // Earlier writers encoded JSON twice. Retain reads for their pending recovery
  // records until those operations have been reconciled; new writes use sql.json.
  const value: unknown = typeof payload === "string" ? JSON.parse(payload) : payload;
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string"
    || !("kind" in value) || (value.kind !== "html" && value.kind !== "file")
    || !("filename" in value) || typeof value.filename !== "string"
    || !("contentType" in value) || typeof value.contentType !== "string"
    || !("bytes" in value) || typeof value.bytes !== "number"
    || !("objectKey" in value) || typeof value.objectKey !== "string"
    || !("sha256" in value) || typeof value.sha256 !== "string"
    || !("now" in value) || (typeof value.now !== "string" && !(value.now instanceof Date))
    || ("expectedObjectKey" in value && (typeof value.expectedObjectKey !== "string" || !("stagingId" in value) || typeof value.stagingId !== "string"))) {
    throw new Error("Invalid artifact recovery payload");
  }
  return { id: value.id, kind: value.kind, filename: value.filename, contentType: value.contentType,
    bytes: value.bytes, objectKey: value.objectKey, sha256: value.sha256, now: new Date(value.now),
    ...("expectedObjectKey" in value && typeof value.expectedObjectKey === "string" && "stagingId" in value && typeof value.stagingId === "string"
      ? { expectedObjectKey: value.expectedObjectKey, stagingId: value.stagingId } : {}),
    ...("project" in value && typeof value.project === "string" ? { project: value.project } : {}),
    ...("uploadLinkId" in value && typeof value.uploadLinkId === "string" ? { uploadLinkId: value.uploadLinkId } : {}),
    ...("expiresAt" in value && (typeof value.expiresAt === "string" || value.expiresAt instanceof Date) ? { expiresAt: new Date(value.expiresAt) } : {}) };
}

async function upsert(sql: Sql | TransactionSql, value: UpsertArtifact) {
  await sql`
    insert into artifacts.objects
      (id, owner_subject, kind, filename, content_type, bytes, object_key, project, created_at, updated_at, expires_at, upload_link_id, sha256)
    values (${value.id}, ${value.ownerSubject}, ${value.kind}, ${value.filename}, ${value.contentType}, ${value.bytes},
      ${value.objectKey}, ${value.project ?? null}, ${value.now}, ${value.now}, ${value.expiresAt ?? null}, ${value.uploadLinkId ?? null}, ${value.sha256})
    on conflict (id) do update set
      filename = excluded.filename, content_type = excluded.content_type,
      bytes = excluded.bytes, sha256 = excluded.sha256,
      project = case when artifacts.objects.updated_at >= excluded.updated_at
        then artifacts.objects.project else excluded.project end,
      expires_at = case when artifacts.objects.updated_at >= excluded.updated_at
        then artifacts.objects.expires_at else excluded.expires_at end,
      updated_at = greatest(artifacts.objects.updated_at, excluded.updated_at)
    where artifacts.objects.revoked_at is null and artifacts.objects.object_key = excluded.object_key
      and artifacts.objects.kind = excluded.kind and artifacts.objects.owner_subject = excluded.owner_subject`;
}

async function find(sql: Sql, id: string, kind: "html" | "file", ownerSubject?: string) {
  const [row] = await sql<ArtifactRow[]>`
    select id, owner_subject, kind, filename, content_type, bytes::text, object_key, project,
           created_at, updated_at, expires_at, sha256
    from artifacts.objects where id = ${id} and kind = ${kind} and revoked_at is null
    ${ownerSubject === undefined ? sql`` : sql`and owner_subject = ${ownerSubject}`}
  `;
  return row;
}

function toSummary(row: ArtifactRow): StoredUploadSummary & { key: string } {
  return {
    id: row.id, kind: row.kind, originalName: row.filename, contentType: row.content_type,
    bytes: Number(row.bytes), updatedAt: row.updated_at, key: row.object_key,
    ...(row.project ? { project: row.project } : {}),
    ...(row.expires_at ? { expiresAt: row.expires_at } : {})
  };
}

export function pageArtifactMetadata(
  uploads: Array<StoredUploadSummary & { key: string }>,
  asOf: Date,
  options: ListUploadsOptions
): StoredUploadPage {
  const criteria = options.criteria ?? DEFAULT_UPLOAD_LIST_CRITERIA;
  const active = uploads.filter((item) => !item.expiresAt || item.expiresAt > asOf)
    .map((item) => ({ ...item, category: classifyUpload(item.contentType, item.originalName) }));
  const query = criteria.q.trim().normalize("NFKC").toLowerCase();
  const expiry = criteria.expiry;
  const sort = criteria.sort;
  const ordered = active
    .filter((item) => criteria.kind === "all" || item.kind === criteria.kind)
    .filter((item) => matchesUploadProject(item.project, criteria.project))
    .filter((item) => criteria.category === "all" || item.category === criteria.category)
    .filter((item) => !query || `${item.originalName} ${item.id} ${item.project ?? ""}`.normalize("NFKC").toLowerCase().includes(query))
    .filter((item) => expiry === "all" || expiry === "persistent" ? expiry === "all" || !item.expiresAt : Boolean(item.expiresAt && item.expiresAt <= new Date(asOf.getTime() + (expiry === "24h" ? 86_400_000 : 604_800_000))))
    .sort(comparator(sort));
  const after = options.cursor ? ordered.filter((item) => comparator(sort)(item, cursorSummary(options.cursor!)) > 0) : ordered;
  const selected = after.slice(0, options.limit + 1);
  const visible = selected.slice(0, options.limit);
  const last = visible.at(-1);
  return {
    uploads: visible.map(({ key: _key, ...item }) => item),
    ...(options.includeSummary ? { summary: summarizeUploads(active, asOf) } : {}),
    ...(last && selected.length > options.limit ? { nextCursor: {
      version: 1, criteria: serializeUploadListCriteria(criteria), updatedAt: last.updatedAt,
      key: last.key, originalName: last.originalName, bytes: last.bytes, ...(last.expiresAt ? { expiresAt: last.expiresAt } : {})
    } } : {})
  };
}

function comparator(sort: UploadListSort) {
  return (a: StoredUploadSummary & { key: string }, b: StoredUploadSummary & { key: string }) => {
    if (sort === "size") return b.bytes - a.bytes || a.key.localeCompare(b.key);
    if (sort === "filename") return a.originalName.localeCompare(b.originalName) || a.key.localeCompare(b.key);
    if (sort === "expiry") return (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity) || a.key.localeCompare(b.key);
    const delta = a.updatedAt.getTime() - b.updatedAt.getTime();
    return (sort === "oldest" ? delta : -delta) || a.key.localeCompare(b.key);
  };
}

function cursorSummary(cursor: UploadListCursor): StoredUploadSummary & { key: string } {
  return { id: "", kind: "html", originalName: cursor.originalName ?? cursor.key,
    contentType: "", bytes: cursor.bytes ?? 0, updatedAt: cursor.updatedAt, key: cursor.key,
    ...(cursor.expiresAt ? { expiresAt: cursor.expiresAt } : {}) };
}
