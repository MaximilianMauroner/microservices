# Scheduled work in Tools

Run `pnpm --dir services/tools run jobs:run` with the writable Tools environment.
The command checks each task once, closes its connections and exits nonzero if
any task failed. It does not start the web server or run Status probes. Status
keeps its separate 30-minute schedule.

Apply the additive `scheduled_task_runs` columns before starting the new code.
To run without web traffic, invoke the command every minute from an external
scheduler. Once you see successful runs, set `TOOLS_EXTERNAL_JOBS=true` on the
web process to disable its fallback timers. Unset it to restore those timers.
Both entry points claim the same slots. Stop older, unfenced web versions before
relying on the new safeguards.

## Inspect run history

```sql
with runs as (
  select *, case when jsonb_typeof(result) = 'string'
    then (result #>> '{}')::jsonb else result end as details
  from tools.scheduled_task_runs
)
select distinct on (task_id) task_id, slot as due, attempts, owner_id,
  lease_until, completed_at, retry_at, oldest_backlog, details,
  max(completed_at) filter (where details->>'outcome' = 'complete')
    over (partition by task_id) as last_success
from runs order by task_id, slot desc;
```

A missing task has no recorded claim. A null completion with an expired lease
means the next invocation can take over. Transient failures allow three retries
in the same slot, after 1, 5 and 15 minutes. A task that a shutdown interrupts
counts as one of them. The web process looks again at a task that another
process holds, after 5 minutes and once more after its lease. A newer slot supersedes older work.
The runner checks ownership in each write transaction. Publisher commits a
delete intent before removing bytes, so recovery can repeat an idempotent object
delete. It cannot retract a request already sent to storage.

`oldest_backlog` starts at the first outstanding due time. After a successful
pass it shows the oldest remaining expired document or published file,
pending delete intent, or the start of an unfinished catalog refresh. Null means no such backlog was found.
The timestamp does not count unpublished upload sessions or exchange holidays.

- Catalog runs at minute 40 UTC. It resumes the saved page once, not once per
  missed hour. A page and its cursor commit together.
- Market data runs at 03:15 UTC. The scheduled sync requests the required
  history and upserts provider dates, including gaps before the latest price.
  Interactive sync keeps its seven-day overlap.
- Document expiry runs hourly, up to 10 batches of 200 documents. Publisher
  uses `TEMPORARY_FILE_CLEANUP_INTERVAL_MS` (one hour by default) and handles
  up to 50 deletes and 20 upload cleanup candidates per pass.

Check Publisher's component health separately. A Publisher outage logs
`publisher.unavailable` but does not fail overall readiness. Access tables,
the dashboard bucket and core product databases must still be readable.
