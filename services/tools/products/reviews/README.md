# Reviews

Reviews collects the questions agents have for the admin. An agent posts a
round of up to 30 items, the admin answers at `/reviews`, and the answers go
back to the T3 thread that asked. The Fleet skill `reviews` posts rounds and
delivers answers.

- An item is `approve`, `choice`, `rate`, `text`, `document` or `task`. Every
  round says what happens after an answer and without one.
- A `document` is a script, plan or draft in sections and lines. The admin puts
  notes on a line or on words in it, picks a version of a line, rewrites words,
  and reads the result in one piece. A picture takes notes on a spot.
- A note has a label such as "Sounds AI" or "Question", a comment, a rewrite, or
  a mix of them. The server reads the quoted words from the stored text.
- A `task` is a step only the admin can do.
- A round has a category: `go`, `decide`, `read`, `look` or `do`. It follows
  from the item types unless the agent sets it. The inbox filters by it.
- Answers are drafts until Send. The agent API never shows a draft.
- No answer, a dismissed round, and a comment without a pick are not approval.
- A round goes from `open` to `sent`, `delivered` and `done`, or ends as
  `cancelled`. The inbox marks a round that stays `sent` or `delivered` for
  more than 24 hours.
- The next round under the same key opens after the last one is finished. It
  shows the earlier answers. A line keeps its id between rounds, so its old
  notes and old wording appear beside it.

## Agent API

`/api/reviews` and `/api/reviews/:id` need `Authorization: Bearer` with
`REVIEWS_AGENT_TOKEN`, a separate secret of at least 32 characters. Without
that secret the API answers `503` and the pages still work.

## Data

PostgreSQL owns `tools.review_rounds` and `tools.review_items`. The normal
schema push creates them. Pictures (PNG, JPEG, WebP or GIF, up to 2 MB) are in
the item row, only the admin can open them, and they are removed 90 days after
the round ends.

Pictures return `404` under `vite dev`, because Nitro treats an image request
as a static file there. Use a production build to see them.

```bash
pnpm --dir services/tools exec vitest run test/products/reviews
TEST_DATABASE_URL=postgres://127.0.0.1:PORT/DB TOOLS_TEST_DATABASE_CONFIRM=tools-platform-test \
  pnpm --dir services/tools exec vitest run test/products/reviews   # also runs the repository suite on a disposable loopback database
```
