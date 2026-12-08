# Tools decisions and runbooks

These files record owner decisions and operator procedures that the code and
tests cannot show.

Decisions:

- [runtime-boundaries.md](./runtime-boundaries.md): service and product ownership.
- [people-and-access.md](./people-and-access.md): who can see what.
- [ui.md](./ui.md): when to use a shadcn primitive.
- [pantrino-design.md](./pantrino-design.md): one design across Kitchen, Bodyshop, and Train in the app.
- [direct-transfers.md](./direct-transfers.md): upload release and recovery rules.
- [kitchen-and-bodyshop.md](./kitchen-and-bodyshop.md): Kitchen and Bodyshop product decisions.
- [kitchen-catalog.md](./kitchen-catalog.md): product catalog sources and licenses.

Document Share is part of Tools so that document recovery stays with the
canonical Tools state. Do not move it into a second state service.

Runbooks for people:

- [verification journeys](./verification/README.md): live product checks and cleanup.

- [manual-acceptance.md](./manual-acceptance.md): browser acceptance and historical comparison.
- [access-incident.md](./access-incident.md): authentication containment and recovery.
- [bucket-recovery.md](./bucket-recovery.md): PostgreSQL and object-storage recovery.
- [predeploy-interruption.md](./predeploy-interruption.md): a failed schema push.
