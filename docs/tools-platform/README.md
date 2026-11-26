# Tools operations

Tools is one TanStack Start monolith deployed as a single Railway service. Its
products live under `services/tools/products`: Dashboard, Status, Publisher,
Money, Forms, Document Share, and Kitchen. They share authentication,
configuration, lifecycle, health checks, and deployment.

Status work runs in a dedicated bounded Railway cron process. The main Tools
service can sleep between real traffic and the cron's 30-minute probes.
PostgreSQL arbitrates repeated schedule slots. Dashboard and monitor definitions
are typed code. PostgreSQL stores runtime state; object storage holds artifact
bodies and derived status snapshots.

Document Share belongs to Tools because its public document links and private
inventory share one product lifecycle. PostgreSQL owns document content, edit
versions, checkpoints, presence, and retention. This keeps document recovery with
the canonical Tools state and avoids a second state service.

The web process closes idle PostgreSQL connections after two minutes. Keep that
timeout below Railway's ten-minute inactivity window. Hourly artifact cleanup
and daily market-data work may wake the service, but neither should keep it
awake between runs.

- [runtime-boundaries.md](./runtime-boundaries.md): service and product ownership.
- [ui.md](./ui.md): where shadcn components live, how to import them, and when a product composes its own.
- [people-and-access.md](./people-and-access.md): the admin, invited people, product grants, and per-person data.
- [kitchen-and-bodyshop.md](./kitchen-and-bodyshop.md): how Kitchen and Bodyshop share food, cooked batches, coaching, and training.
- [access-incident.md](./access-incident.md): authentication containment and recovery.
- [direct-transfers.md](./direct-transfers.md): durable direct uploads, signed downloads, and reviewed rollout.
- [bucket-recovery.md](./bucket-recovery.md): PostgreSQL and object-storage recovery.
- [predeploy-interruption.md](./predeploy-interruption.md): failed schema push handling and the October 5 database interruption.

## Operational checks

- `/live` proves that the process is running.
- `/health` proves that required dependencies are ready.
- Public pages and canonical artifact URLs do not require a browser session.
- Expiring `/drop/:token` capabilities accept guest uploads until revoked or expired;
  their management routes require the browser session.
- Document Share creation (`/share`) and capability document pages do not require a browser session. Existing `/markdown` links remain public aliases.
- Private browser routes use one Better Auth Google session. A person opens only
  the products that the admin granted.
- The MCP endpoint accepts only OAuth bearer tokens, issued after sign-in and consent.
- Upload, agent, and heartbeat APIs retain dedicated bearer credentials.

Before Tools starts, each deployment runs the `preDeployCommand` in
`railway.json`. It applies the Tools database schemas and reconciles artifact
metadata. The schema push needs `AUTH_ALLOWED_GOOGLE_SUBJECT`, because rows
from before per-person data go to the admin.
Never point a local or preview process at production data.
