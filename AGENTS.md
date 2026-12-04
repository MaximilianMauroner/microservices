# Agent instructions

`pnpm run check` enforces the repository layout, Tools product boundaries,
server-function authentication, PostgreSQL pool limits, UI primitive imports,
and tracked secrets. Run it before you finish. Also run `pnpm run verify` when
a change crosses a service, authentication, storage, or runtime boundary.

## Safety

- Never point a local or preview process at production data.
- Do not change Railway, Cloudflare, PostgreSQL, object storage, production
  authentication, or secrets without explicit direction.
- Do not run `pnpm run docker:reset` or delete local stack volumes unless the
  user authorizes deleting that data.
- Check for a running development server or local stack before you start
  another one.

## Design rules that checks cannot see

- Add `services/<name>` only for an independent deployment. Otherwise add a
  Tools product in `services/tools/products/<name>`.
- Keep scheduled work with the product that owns its state.
- Do not weaken browser-session or bearer-token authentication to simplify a
  call site.
- `docs/tools-platform/` records owner decisions per product. Read the matching
  file before you change that product's behavior.
