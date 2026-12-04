# Data export and recovery

## Ownership map

| Data | Authority | Recovery source |
| --- | --- | --- |
| Product and monitor definitions | Typed repository code | Reviewed Git commit |
| People, grants, sessions, Status, Money, Forms, Document Share, Kitchen, and Bodyshop state | PostgreSQL `tools` schema | PostgreSQL backup |
| Artifact metadata and operation journal | PostgreSQL `artifacts` schema | PostgreSQL backup |
| Artifact file bodies | Private object-storage bucket | Bucket export |
| Public/private status snapshots | Object storage, derived | Regenerate from code and PostgreSQL |
| `FEEDBACK_ENCRYPTION_KEY` and `BODYSHOP_ENCRYPTION_KEY` | Deployment environment | Secret store. A backup without its key cannot be read. |

PostgreSQL and the artifact bucket must be backed up together. Artifact IDs and
object keys are stable, so preserve them exactly. Status snapshots are output
projections and must never be used as the recovery authority.

## Recovery

1. Stop Tools to prevent browser writes and scheduled work during restoration.
2. Export the damaged database and bucket before changing either one.
3. Restore PostgreSQL first, preserving the `tools` and `artifacts` schemas.
4. Restore artifact bodies with their original object keys. Do not invent
   replacement IDs or legacy URL aliases.
5. Run the `preDeployCommand` from `railway.json` against the restored
   database. It is idempotent, and artifact reconciliation repairs interrupted
   uploads after their leases expire.
6. Start one Tools replica and verify `/live`, `/health`, canonical artifact
   reads and one Status pass.
7. Restore normal replica count and traffic only after those checks pass.

Treat database URLs, bucket credentials, OAuth secrets, and bearer tokens as
secrets. Never store them in repository files, shell history, logs, artifacts,
or incident tickets.
