# Direct artifact transfers

File bytes go from the client to private object storage, so large bodies stay
out of application requests. Tools stays the one authority for permission and
publication. `services/tools/test/products/publisher/direct-uploads.integration.test.ts`
checks verification, replacement, and stale-writer behavior.

Keep the browser session, native upload credential, and guest capability
boundaries separate. Clients receive short-lived signed transfer URLs and
never receive bucket credentials. The browser never receives the native upload token.

## Release and recovery

- Keep each database backup paired with every body and retained version it
  references. Prove a restore in an isolated target. Do not replace newer
  database state with an older backup.
- A backend deployment does not update or roll back external clients. Keep
  legacy writers while callers, offline devices, or local chunk sessions still
  use them. Keep historical readers for retained recovery data.
- A quiet upload window is enough to coordinate a release. Do not add a global
  pause service.

The [Publisher transfer reference](../../services/tools/products/publisher/direct-transfers.md)
holds the release constraints for the current protocol.
