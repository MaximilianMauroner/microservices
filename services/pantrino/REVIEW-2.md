# Pantrino · Second review

19 December 2026 · Current working tree after the [first 32 changes](ISSUES.md). All 12 findings have changes in the working tree. The original cases and recommendations below are retained for regression testing.

## Implementation and verification

| IDs | Changes |
|---|---|
| 33 | New Food shows the matching name and brand. Creation checks for conflicts again under the server lock. Editing by ID stays available. |
| 34 | The journal keeps the original pending sets across edits and restarts. The server accepts a retry if the original matches, or acknowledges a replay. For divergent copies, Training shows both versions and lets the user choose. |
| 35, 38 | Reject incomplete diary caches and invalid dates. Background reads follow an in-flight date selection. |
| 36, 37 | Leftover Undo uses consistent portion rounding and checks the latest local operation token. A newer removal invalidates an earlier Undo. |
| 39, 40 | Web purchases use the same guarded subtraction as mobile. Both clients restore all checked weeks in one insert. |
| 41, 42 | Set corrections wait for storage. Set and food sheets stay open while saving. Recipe and food inputs are locked during submission. |
| 43 | Sign-out includes the number of unsaved recipe drafts. Drafts remain session-only. |
| 44 | The editor starts with the stored numeric value and the reading display preserves additional decimals. Daily averages still display one decimal. |

Full snapshots include the latest 20 training days. Older pages load on demand, with all sessions from a given day together. Search and Foods render 20 results at a time per list, with a count and a button to reveal more.

- Repository checks passed with 258 Pantrino and 852 Tools Vitest tests, plus the script suites.
- Disposable PostgreSQL checks returned 366 distinct workouts across pages, preserved both weekly marks, rejected a duplicate food without changing the existing brand and exercised retry and conflict handling.
- An iPhone simulator with synthetic foods showed the duplicate warning and cleared it after renaming. The list advanced through 20, 40 and 55 items. The normal route was restored.
- Physical devices, signed-in cross-device sync, screen readers and storage failure during an actual device edit were not exercised. No deployment was performed. Apply the schema change from the first review and deploy Tools before releasing the app.

## Original review

## Reproduced in isolated tests

The probes ran the real projection, diary store and service functions with synthetic data, mocked API replies or in-memory records. They did not exercise a signed-in device. The numbers continue the first inventory.

### 33 · High · New Food can replace a different brand

Save Yogurt, brand A, 110 kcal. Use New Food for Yogurt, brand B, 230 kcal. The service retained one ID with B and 230 kcal. The form also submits blank notes and null nutrients, so existing details can be cleared. Retry IDs do not prevent two distinct submissions from updating the same record.

Make creation explicit. On a name clash, show the existing food and offer to rename or deliberately edit it. Keep edits by ID. [Form](src/ui/body/foods.tsx#L109) · [Matching](../tools/products/bodyshop/service.ts#L262)

### 34 · High · A pending workout correction can get stuck

Save eight reps on the server, simulate losing the acknowledgement, then change the pending set to nine reps. Resending the same ID with nine reps failed twice with “This workout was already saved with different sets.” The client prefers the pending copy and keeps retrying a create. Later workouts can still upload.

Keep the originally submitted workout until acknowledged. Compare it with the server and send a correction when the server holds that original. Show both versions on a real conflict. [Pending edits](src/ui/train/page.tsx#L192) · [Queue](src/ui/train/journal.ts) · [Service](../tools/products/bodyshop/service.ts#L609)

### 35 · High · A damaged cache can prevent recovery

A cached object containing only day “bad”, entries [] and foods [] passed the cache check. The next request asked for “bad” and the offline state retained the incomplete object. The endpoint validates dates, so retrying the same request cannot repair the invalid day. The Foods screen also expects templates.

Validate the date and required snapshot fields before publishing cached data. Fetch the default day when validation fails. [Cache](src/body/store.ts#L65) · [API](../tools/products/bodyshop/app.ts#L86) · [Foods](src/ui/body/foods.tsx#L47)

### 36 · Medium · Undo fails for fractional leftovers

Start with 1.1 portions, eat one and undo. The local projection stayed at 0.1. Starting with 1.2 left 0.2. Controls with 1.5, 2 and 3 portions restored correctly. The remaining quantity is rounded, but the comparison uses raw subtraction. Local mode persists that projection. The signed-in server uses a separate undo token.

Use the same rounding function in both paths and test fractional amounts. [Projection](src/sync/project.ts#L244) · [Rounding](../tools/products/kitchen/domain.ts#L132)

### 37 · Medium · A stale Undo can bring back a removed batch

Start with three portions, eat one, remove the rest, then replay the first Undo. The projection recreated all three. This sequence was exercised directly in the reducer. Whether the old snackbar remains reachable depends on navigation and sync timing. The server already checks the token.

Track the last undoable operation locally, including removals. A stale token should leave the batch absent. [Projection](src/sync/project.ts#L244) · [Server](../tools/products/kitchen/repository.ts#L715)

### 38 · Medium · A background refresh can cancel a day selection

Start on 7 November. Request 6 November, hold its reply, then run a default refresh and release the held reply. The diary ended on 7 November. Foregrounding and reconnecting both trigger default refreshes. This can leave the user logging on the wrong day if they miss the date change.

Preserve a pending explicit selection when refreshing. Test foreground, reconnect and day rollover while navigation is in flight. [Store](src/body/store.ts#L73) · [Refresh triggers](src/state.tsx#L100)

## Additional findings from code review

These paths were traced in source. Their user-facing effects have not been independently reproduced on a device.

| ID | Priority | What to check | Suggested change |
|---|---|---|---|
| 39 | High | [Web shopping](../tools/products/kitchen/ui/shopping.tsx#L172) still undoes a purchase by setting the entire previous balance. A web Undo can erase a later phone addition in the same kitchen. | Use the guarded subtraction action on web too. Repeat the 150 g plus 25 g test across clients. |
| 40 | Medium | Both [web removal](../tools/products/kitchen/ui/shopping.tsx#L144) and [weekly management](../tools/products/kitchen/ui/shopping.tsx#L309) restore only one bought week. Removing and restoring tea can discard earlier checks made on the phone. | Restore all checked weeks atomically and test two weeks across clients. |
| 41 | Medium | The [draft editor](src/ui/train/session.tsx#L66) calls a [void update](src/ui/train/page.tsx#L142). The [sheet](src/ui/train/set-editor.tsx#L24) closes before storage confirms the change. A write failure can discard the typed correction and leave only a page error. | Await the journal write and keep the sheet open with the typed values on failure. |
| 42 | Medium | [New Food](src/ui/body/foods.tsx#L126) and [recipe editing](src/ui/recipes/recipe-page.tsx#L247) leave inputs editable during a save. Changes typed after submission can disappear when the earlier request closes the form. | Freeze edits while saving or close only if the submitted draft still matches. Test with delayed storage. |
| 43 | Medium | [Recipe drafts](src/state.tsx#L78) are held in memory per session. [Sign-out](src/ui/kitchen/page.tsx#L45) checks queued kitchen changes and workouts but does not include those drafts. | Include unsaved recipe drafts in the warning. Decide whether drafts should survive process termination. |
| 44 | Low | [Reading precision](src/body/weight.ts#L28) accepts more than three decimal places but displays at most three. A saved 75.1234 opens as 75.123 and [Save](src/ui/body/weight.tsx#L274) can become enabled without a user edit. | Set an explicit precision limit or preserve the exact value until the user edits it. |

## Original performance observations

- [Workout history](../tools/products/bodyshop/app.ts#L39) is fetched in full even though [History](src/ui/train/history.tsx) displays 20 at a time. Measure snapshot size and refresh latency with several years of workouts.
- [Search](src/ui/search/model.ts#L40) now returns every match. [Foods](src/ui/body/foods.tsx#L59) and [Log](src/ui/body/log-sheet.tsx#L96) render matching rows eagerly. Measure common one-letter searches on a large library and consider a virtualized list.

No production data, live accounts or infrastructure were used. This review does not establish frequency, actual device performance, camera behavior, screen-reader behavior or cross-device delivery.
