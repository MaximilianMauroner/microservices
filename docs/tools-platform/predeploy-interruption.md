# Failed schema push after a database interruption

Do not automatically retry a schema push or backfill after a lost connection.
Drizzle CLI progress output is not a structured guarantee that no mutation began.
An interrupted statement can have an unknown outcome. Keep the original child
logs and the configuration named in the failure. Before an authorized retry,
an operator must establish the failed stage and inspect any possible partial
changes through a separately authorized database procedure.

The [October 5 incident record](./incidents/2026-10-05-postgres-interruption.md) retains the unresolved platform investigation.
