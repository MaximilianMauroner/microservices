# People and access

Tools has one admin and a small number of invited people. The integration tests
in `test/platform/auth` and `test/platform/access` check sessions, grants,
per-person rows, and the MCP token boundary.

## Decisions

**The environment defines the admin.** The admin is the Google account named in
the deployment environment, not a database row, so the admin can repair a
broken people table.

**A product is grantable only when its data belongs to each person.** A grant
must never show the admin's data to someone else. Move a product to per-person
data before you make it grantable.

**Shared data is limited to facts.** Market prices, exchange rates, inflation
indices, and the Kitchen product catalog are shared. A kitchen is shared by its
members. Money holdings, Bodyshop records, form responses, and documents belong
to one person.

**Removing a person keeps their data.** Removal ends their sessions and MCP
tokens. If the admin invites the same Google account again, that person gets
their data back.

If a person can reach data that is not theirs, remove the person in Settings
and follow [access-incident.md](./access-incident.md).
