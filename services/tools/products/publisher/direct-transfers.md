# Direct artifact transfers

`direct-uploads.ts`, `direct-upload-request.ts`, and
`test/products/publisher/direct-uploads.integration.test.ts` define the protocol,
limits, and recovery behavior. This file keeps the release rules that the code
cannot show.

## Integrity and recovery

A multipart ETag is not a whole-file SHA-256. User metadata does not prove
stored content either. Verify actual stored bytes until the provider
contract proves equivalent part-checksum validation. Production transfer
speed and savings remain unmeasured.

The legacy pages/files backfill must never adopt objects under `transfers/`.
Only successful byte verification and canonical commit may publish them.
Keep the JSON-string recovery decoder in `postgres-storage.ts` for retained
records from the old double-encoding path. These records include interrupted
legacy HTML replacements.

Do not add a separate keep-awake timer or a ZIP archive cache. The original
traffic audit showed no repeated guest-link ZIP downloads.

## Release constraints

The schema addition keeps existing rows and historical readers. Replacement
sessions add nullable `target_id`, `expected_object_key`, and `receipt` fields,
a target constraint, and a partial target index. Keep these declarations and
stored values because they bind retries and retain recovery evidence.

An exact pre-PR image is unsafe once replacement data exists. Its schema
omits these additions. Its normal noninteractive predeploy can exit 2 when
Drizzle proposes their removal. Do not force the push, drop the fields, or
bypass the schema guard.

A compatibility build must keep the current Publisher storage and transfer
subsystem together. This includes its schema declaration, immutable-key
writers, receipt-aware delete and cleanup, and recovery. Older writers can
overwrite retained version bodies. Older delete and cleanup code can lose
bodies or receipts. If this subsystem is faulty, fix forward.

Before an approved deployment, keep uploads quiet and run these read-only
checks. Both counts must be zero:

```sql
select count(*) from artifacts.operations;
select count(*) from artifacts.upload_sessions
where target_id is not null and state in ('creating', 'uploading', 'completing');
```

If either count is nonzero, wait for recovery or session expiry and cleanup.
Check again before the deployment. Prove the compatibility build against an
isolated database with populated replacement fields and retained receipts.
Its normal guarded predeploy, retained completion replay, reads, and cleanup
must pass before Max approves the deployment.

A database restore and a backend deployment do not roll back external clients.
Recover metadata together with its referenced bodies. Keep newer commits and
all retained versions when recovering from an older backup.

Max can abstain from uploads for a short server-first release. Keep the legacy
writers until every device and harness has verified the direct uploader and
unknown callers are accounted for. An offline target does not prove cutover.
Production bucket behavior and CORS require separate approved verification.
Local S3 evidence does not establish the production provider's behavior.

The concrete release procedure and per-target state belong in
`.agents/artifacts/`, with the paired backup and isolated recovery evidence.

## Isolated verification

Run the normal Publisher and Tools checks first. `pnpm run verify` runs the
real-resource suite with an owned PostgreSQL fixture and the S3 storage of an
owned local stack. To run it alone, use separately owned PostgreSQL and S3 on
`127.0.0.1` and local fixture credentials. Use PostgreSQL 15 or later. Use a
role that owns the database for the sentinel SQL, schema push, and suite. The
suite creates the `tools-transfer-test` bucket if it is missing.

The schema push and the suite run only on a database that holds the disposable
database sentinel. Create it in the new empty database before the push:

```sql
create table public.tools_runtime_test_sentinel (sentinel_key text primary key, sentinel_value text not null);
insert into public.tools_runtime_test_sentinel values ('database-purpose', 'tools-runtime-disposable-test-database');
```

The suite does not set bucket CORS, because the pinned MinIO build does not
support it. The S3 server must allow PUT preflight from the test origin, deny it
from unrelated origins, and allow reads from the `null` origin. For MinIO, start
the server with `MINIO_ROOT_USER=transfer-local`,
`MINIO_ROOT_PASSWORD=transfer-local-secret`, and
`MINIO_API_CORS_ALLOW_ORIGIN=http://127.0.0.1:43171,null`. This global CORS
setting applies to all methods of both origins. The test origin is
`http://127.0.0.1:43171` and the credentials are `transfer-local` and
`transfer-local-secret`. `PUBLISHER_TRANSFER_TEST_ORIGIN`,
`PUBLISHER_TRANSFER_TEST_S3_ACCESS_KEY_ID`, and
`PUBLISHER_TRANSFER_TEST_S3_SECRET_ACCESS_KEY` override them.

```sh
TEST_DATABASE_URL=postgres://transfer_test@127.0.0.1:45432/tools_runtime_test \
TOOLS_TEST_DATABASE_CONFIRM=tools-platform-test \
  pnpm --dir services/tools run db:push-postgres:test
PUBLISHER_TRANSFER_TEST_DATABASE_URL=postgres://transfer_test@127.0.0.1:45432/tools_runtime_test \
PUBLISHER_TRANSFER_TEST_S3_ENDPOINT=http://127.0.0.1:49000 \
  pnpm --dir services/tools exec vitest run \
    test/products/publisher/direct-uploads.integration.test.ts --maxWorkers=1 --fileParallelism=false
```
