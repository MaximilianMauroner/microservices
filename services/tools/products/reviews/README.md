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
- Any item except `compare` can show a change with two pictures, `before` and
  `after`. An `approve` item can have them in its `brief` instead.
- Every picture can also be an MP4 or WebM video of up to 8 MB. The versions of a
  comparison, and before and after, play, stop and jump together (`videos.tsx`).
  A video takes no comment on a spot.
- The admin can add up to 10 screenshots or videos of up to 10 MB to an answer,
  and comment on a spot of a screenshot.
- `/reviews` shows one question at a time, and Send is the last step of each
  round. The keys are always for what is on the screen, so nothing has to guess
  which question a key is for. Numbers and arrows only show or mark something
  (`marks` in `round.tsx`) until Enter decides. Several picks, a score and moves in
  an order save at once, because they have to add up first. `↑` and
  `↓` go to another question without an answer, also into the next round. A key
  that does nothing says so.
- In a step the pictures get all the height between their place and the bar with
  Enter. `fitPictures` in `round.tsx` measures it, and takes off what is marked
  with `data-below`: every answer, and the parts to mix. So all answers are in
  sight with the picture. In a low window the parts to mix give way first.
  The answers of a comparison also switch its versions.
  On a wide window the bar has "Comment", because that field can be out of sight.
- A click on an answer decides at once, because it is aimed at that answer. Only
  a version that is not on the screen is shown first, and the next click picks it.
- `L` changes to the list with every waiting round in full on one page, and back.
  The browser remembers the choice (`mode.tsx`). The page of one round follows it
  while the round is open.
- Send, Snooze and Dismiss go on to the next round. In the list they turn a round
  into one line, and after the last one the page goes back to the top. A round that
  arrives meanwhile goes to the end, so nothing moves while the admin answers.
- The keyboard works everywhere on the page. `?` lists the shortcuts
  (`keys.tsx`). In the list they apply to the current round, which is the one
  being read, and to its current question, which has a line beside it. A question
  out of sight is never answered there: the first press only shows it.
- An answer goes on to the next question without one, by key or click. The list
  comes back to what was left out, and the steps leave that to Send. Change,
  "I can't" and "I need more context" go to the comment instead. In the list,
  questions with several picks, a text or an order have a Next question button.
- Versions, and before and after, take turns on one spot of the page. `B` puts them
  side by side. The list starts side by side, and `X` switches there.
- `V` or "Compare large" shows the pictures over the whole window (`viewer.tsx`):
  one at a time on the same spot, or side by side with the same scroll position.
  Narrow screenshots start side by side. When it closes, the page goes on with
  the version that was on the screen.
- On a phone a tap on a picture opens it there, over the whole screen, with the
  controls at the bottom. Two fingers or two taps zoom, a swipe goes to the next
  version, and Comment puts a comment on a spot.
- Pictures come in every size, and `zoom.ts` decides how large each one starts.
  All of it is in sight, except for a long page (over 3 times as high as wide).
  That one fills the width and scrolls. On the page of a phone only its top shows.
- A round has a category: `go`, `decide`, `read`, `look` or `do`. It follows
  from the item types unless the agent sets it. The inbox filters by it.
- A round names its project, the repository in lowercase, or `null` for no
  project. A round that leaves `project` out is refused. The inbox filters by
  it, and `GET /api/reviews?project=` finds the rounds without one.
- Answers are drafts until Send. The agent API never shows a draft.
- Snooze puts a round off with its drafts until a time (`snoozed_until`), and
  then it is back by itself. Until then it leaves the waiting list and the
  counts, but stays `open`. The agent sees `later: true` and `snoozedUntil`, not
  the drafts. Rounds put off before there were times stay away until the admin
  brings them back.
- The admin can undo Send and Dismiss for 10 seconds. The agent API shows a sent
  or dismissed round as `open` for the first 15 seconds and refuses actions on it with 409, so
  an agent never acts on answers that were taken back. The database decides both,
  with its own clock.
- The note about the whole round is a draft like the answers.
- Every save has an id, and the last one of each draft is kept in
  `review_rounds.revisions`, also for a draft that was cleared. A page names the
  revision that it replaces. When another tab or device has saved since, the
  server keeps that version, also when it says the same as an older one, and the
  page shows both until the admin picks one. When both say the same, there is
  nothing to pick.
- When the reply to a save is lost, the next save names it. So the server knows
  that it replaces a save of the same page and not one from elsewhere. A draft
  that cannot be saved holds up no other one.
- Send, Snooze, Dismiss, Bring back and Undo work the same way with the whole
  round (`:round` in the same column). Each follows the last one that the page
  has seen. So a Send that arrives late does nothing after it was taken back,
  and Undo takes back only the action that it belongs to.
- These actions freeze the review. Send names the answers and the note on the
  screen, and exactly those are sent or none. When the reply is lost, the page
  says that it does not know yet and asks the server (`act.ts`). If the action
  had not arrived, the server makes sure that it never will.
- `sameDraft` in `domain.ts` is the only place that decides whether two drafts
  are the same.
- A page from before revisions changes nothing. It gets an error that asks to
  copy the text and reload.
- What could not be saved, and an upload that still runs, stay in the tab and
  are there again when the round is opened (`drafts.ts`). When the round was
  sent elsewhere meanwhile, its page shows what was not sent. A reload or a crash
  before the save loses them.
- `U` takes back a snooze for as long as a Send.
- Dismiss works only on an open round, and Mark finished only on a sent one. A
  round that was sent in another tab stays sent.
- Shortcuts do nothing in a text field, except Esc and Ctrl or ⌘ with Enter.
  In the comment of a question that goes to the next question without an answer.
  When there is none, it goes to the step with Send, and in the list it sends.
- In the list, the bar beside Send has one segment for each item. A segment jumps to its
  item. After Send, the top of the round says what the agent did. The page
  refreshes while the agent has the answers.
- The open inbox refreshes every 10 seconds, the counts elsewhere every minute.
- A dismissal goes to the thread like an answer, with the note about the whole
  review but without drafts. `dismissal` is `pending` until the agent API gets
  `delivered` for the round. `GET /api/reviews?dismissal=pending` finds these. A
  round that the agent cancelled has no `dismissal`.
- An agent can give a round a `callback`, a secret https address that starts its
  thread. The server calls it when Send or Dismiss can no longer be taken back
  (`delivery.ts`). The call holds no answer. Only T3's relay is called, and it
  can hold a call for a machine that is offline. Short failures are tried again
  for about 13 minutes, and a server start calls every round that its thread has
  not read. T3 ignores a repeat. A read-only server calls nothing. The agent API
  returns it, the pages never do, and it is erased once the round is delivered,
  closed or cancelled.
- No answer, a dismissed round, and a comment without a pick are not approval.
- A round goes from `open` to `sent`, `delivered` and `done`, or ends as
  `cancelled`. The inbox marks a round that stays `sent` or `delivered` for
  more than 24 hours. Below the waiting rounds it lists these.
  "Snoozed", "With agents" and "Done" are folders of their own.
- A closed round is new until the admin opens it (`unread`). "Done" shows how many
  are new and lists them first. The inbox does not repeat them.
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
