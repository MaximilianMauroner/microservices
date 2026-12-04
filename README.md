# Microservices

Each direct child of `services/` is one deployment.

| Service | Path | Runtime | Purpose |
| --- | --- | --- | --- |
| Tools | `services/tools` | Railway, Node.js | Authenticated product monolith: Dashboard, Status, Publisher, Money, Forms, Document Share, Kitchen, and Bodyshop. |
| Pantrino | `services/pantrino` | iOS and Android, Expo EAS | App for Kitchen and Bodyshop. It syncs with Tools through its own bearer-token API. |
| Network Console | `services/network-console` | Local VM, Node.js | Private network and listening-port dashboard. |

## Commands

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm run check    # tracked files, typecheck, and tests; no Docker
pnpm run verify   # check plus PostgreSQL contracts and built-app journeys; needs the local Docker socket
pnpm run local:stack /absolute/private/run-dir [seconds]
```

The scripts print BLOCKED and name the fix when a prerequisite is missing.

Run `pnpm run verify` for changes across service, authentication, storage,
or runtime boundaries.

## Local stack data

`pnpm run local:stack` keeps a Feedback encryption key in the run directory and
derives the Bodyshop key from it. Do not delete the key while you keep encrypted
Feedback responses or Bodyshop records. Delete stack volumes only with separate
authorization. The `pnpm run docker:reset` command deletes the default stack
volumes and requires explicit authorization.

If a run leaves an `active.lock`, check that its recorded process and stack
have stopped before removing the lock. Retain the run directory for recovery.

The stack checks storage and Document Share over HTTP. It does not prove
browser journeys. Publisher browser uploads and private browser routes still
need a real browser and a real local Google OAuth client.
