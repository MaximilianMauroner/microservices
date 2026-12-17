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
- A `GET` adds one to the visit count and sets the last visit time. `HEAD`
  requests and read-only mode do not count.

PostgreSQL owns links in `tools.short_links`. The normal schema push creates
the table.

```bash
pnpm --dir services/tools exec vitest run test/products/links
TEST_DATABASE_URL=postgres://127.0.0.1:PORT/DB TOOLS_TEST_DATABASE_CONFIRM=tools-platform-test \
  pnpm --dir services/tools exec vitest run test/products/links   # also runs the repository suite on a disposable loopback database
```
