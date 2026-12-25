# Short links

Short links is a Tools product. Anyone with the address follows
`/s/:slug` to the address it points to, without an account. Only the admin
creates, edits, pauses and deletes links, at `/links`. The page is also in the
sidebar footer.

- A slug has 1 to 63 lowercase letters, digits, hyphens or underscores and
  starts with a letter or digit. Lookups ignore case.
- A link opens only `http` or `https` addresses without credentials. A bare
  host such as `example.com` gets `https://` added. A link cannot point at
  another `/s/` link on the same site.
- A redirect is a `302` with `Cache-Control: no-store`, so an edit or pause
  takes effect at once. An unknown or paused slug returns a `404` page.
- A link can have a publish time. Until then it returns the same `404` page as
  a paused link. Each request compares the time with the clock, so no scheduled
  job is involved and the link opens on time even if the service was asleep.
  A link that is off stays closed when its publish time comes.
- A `GET` adds one to the visit count and to that day's count, and sets the
  last visit time. Opening a paused or not yet published link counts too. `HEAD` requests,
  read-only mode, and chat preview or search robots, recognized by user agent,
  do not count.
- `/links` charts each link's last 30 days. A day is a Vienna calendar day.
  Daily counts start when this feature shipped, so a link's total can be
  higher than the sum of its days. Nothing about the visitor is stored.

PostgreSQL owns links in `tools.short_links` and daily counts in
`tools.short_link_days`. The daily counts follow a renamed slug and go with a
deleted link. The normal schema push creates both tables.

```bash
pnpm --dir services/tools exec vitest run test/products/links
TEST_DATABASE_URL=postgres://127.0.0.1:PORT/DB TOOLS_TEST_DATABASE_CONFIRM=tools-platform-test \
  pnpm --dir services/tools exec vitest run test/products/links   # also runs the repository suite on a disposable loopback database
```
