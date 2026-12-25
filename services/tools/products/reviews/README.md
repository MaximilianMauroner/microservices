# Reviews

Reviews collects the questions agents have for the admin. An agent posts a
round of up to 30 items, the admin answers at `/reviews`, and the answers go
back to the T3 thread that asked. The Fleet skill `reviews` posts rounds and
delivers answers.

- Every round says what happens after an answer and without one. An item has one
  of these types:

  | Type | The admin |
  | --- | --- |
  | `document` | selects any words in a script, plan or draft and comments on them |
  | `compare` | picks one of several versions side by side, or takes each part from another one |
  | `order` | puts options in order and sets some aside for later |
  | `approve` | gives a go-ahead, with what changes, what can go wrong and how to undo it |
  | `rate` | keeps, changes or drops something, with a score |
  | `choice`, `text` | picks options, or answers in words |
  | `task` | does a step that no agent can do |

- A comment covers words, also across lines, or a spot on a picture. It has a
  label such as "Sounds AI" or "Question", a text, a suggested edit, or a mix of
  them. The server reads the quoted words from the stored text.
- The agent can reply to each comment when it closes the round. It must reply
  to a Question.
- The admin can add up to 10 screenshots to an answer and comment on them.
- A round of 4 or more items can be answered one at a time.
- A round has a category: `go`, `decide`, `read`, `look` or `do`. It follows
  from the item types unless the agent sets it. The inbox filters by it.
- A round names its project, the repository in lowercase, or `null` for no
  project. A round that leaves `project` out is refused. The inbox filters by
  it, and `GET /api/reviews?project=` finds the rounds without one.
- Answers are drafts until Send. The agent API never shows a draft.
- Later puts a round off with its drafts. It leaves the waiting list and the
  counts, but stays `open`. The agent sees `later: true`, not the drafts.
- The bar beside Send has one segment for each item. A segment jumps to its
  item. After Send, the top of the round says what the agent did. The page
  refreshes while the agent has the answers.
- The open inbox refreshes every 10 seconds, the counts elsewhere every minute.
- Send and Later open the next waiting round, if there is one.
- No answer, a dismissed round, and a comment without a pick are not approval.
- A round goes from `open` to `sent`, `delivered` and `done`, or ends as
  `cancelled`. The inbox marks a round that stays `sent` or `delivered` for
  more than 24 hours. It shows what waits for the
  admin and new results. "Later", "With the agent" and "Finished" are folded.
- A row says what to do, such as "Pick 1 of 3". Orange means that an agent
  waits, green that something is answered or done.
- A closed round is a new result until the admin opens it (`unread`).
- The next round under the same key opens after the last one is finished. It
  shows the earlier answers. A line keeps its id between rounds, so its old
  comments, their replies and its old wording appear beside it.

## Agent API

`/api/reviews` and `/api/reviews/:id` need `Authorization: Bearer` with
`REVIEWS_AGENT_TOKEN`, a separate secret of at least 32 characters. Without
that secret the API answers `503` and the pages still work.

## Data

PostgreSQL owns `tools.review_rounds`, `tools.review_items` and
`tools.review_images`. The normal schema push creates them. Pictures are PNG,
JPEG, WebP or GIF, up to 2 MB from an agent and 10 MB from the admin. Only the
admin can open them in the browser. The agent API returns the pictures of a
round after it was sent. They are removed 90 days after the round ends.

Pictures return `404` under `vite dev`, because Nitro treats an image request
as a static file there. Use a production build to see them.

```bash
pnpm --dir services/tools exec vitest run test/products/reviews
TEST_DATABASE_URL=postgres://127.0.0.1:PORT/DB TOOLS_TEST_DATABASE_CONFIRM=tools-platform-test \
  pnpm --dir services/tools exec vitest run test/products/reviews   # also runs the repository suite on a disposable loopback database
```
