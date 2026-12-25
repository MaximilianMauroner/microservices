# Microservices

Each direct child of `services/` is one deployment.

| Service | Path | Runtime | Purpose |
| --- | --- | --- | --- |
| Tools | `services/tools` | Railway, Node.js | Authenticated product monolith: Dashboard, Status, Publisher, Money, Forms, Document Share, Kitchen, Bodyshop, Short links, Reviews, and Watch Together. |
| Pantrino | `services/pantrino` | iOS and Android, Expo EAS | App for Kitchen and Bodyshop. It syncs with Tools through its own bearer-token API. |

## Commands

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm run check    # tracked files, typecheck, and tests; no Docker
pnpm run verify   # the same, under the name the push gate runs
```

## Local stack data

`pnpm run docker:up` runs the app with local PostgreSQL and MinIO. The
`pnpm run docker:reset` command deletes the default stack volumes and requires
explicit authorization.

The stack checks storage and Document Share over HTTP. Automated verification
needs no Google login. Publisher browser diagnostics are optional.
