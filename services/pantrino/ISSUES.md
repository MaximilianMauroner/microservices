# Pantrino issue inventory

19 December 2026 · Working tree at `554b64a8`, including the local weight and keyboard changes

## Fixes in the working tree

All 32 items have implementation changes. The tables below preserve the original symptoms and reproduction steps. Evidence labels describe the initial investigation. The verification notes distinguish tests from device checks.

| IDs | Changes |
|---|---|
| 01, 04, 32 | Sign-out checks account workouts. Refused uploads stay visible while independent workouts sync. Recovery backs up damaged data and keeps readable records. |
| 02, 29 | Undo subtracts the purchased quantity with unit and stock checks. Partial leftover undo checks the batch revision and undo token. |
| 03, 19, 20 | Validate incomplete lines and size limits, keep session drafts, confirm discard and check saved recipe contents before closing. |
| 05, 15–17 | Reconcile overlapping responses, follow diary rollover, preserve selected past dates, warn about stale data and recover from malformed cache JSON. |
| 06, 18, 22 | Reuse request IDs for retries, distinguish duplicate weights from explicit repeats, show reading times and correct manual weights in place. |
| 07–10 | Store independent weekly checkmarks, exclude planned purchases from suggestions, label the recipe ranking and distinguish finished plans from empty ones. |
| 11–14, 31 | Supply 180 days of weight data, align Insights windows and range labels, expose the destination date on food logs and allow day-by-day accessibility navigation. |
| 21, 27, 28 | Edit individual sets, check for conflicting corrections, include older workouts, reveal history in groups of 20 and localize loads. |
| 23–26, 30 | Separate loading, failure and empty results. Offer scanner recovery and manual input, remove the search cutoff and retain 48-point touch targets. |

## Local verification and release notes

- The iPhone simulator showed a sample correction from 106.5 to 106.3 kg. The daily average changed from 106.8 to 106.7 kg with two readings. This used an in-memory diary. The restored app also launched in German and opened Training history with the installed development client.
- A separate disposable PostgreSQL database verified stock subtraction and refusal, partial undo and conflict, legacy and independent weekly checks, weight retries, duplicate handling, date-preserving corrections and stale workout rejection.
- Automated checks include out-of-order saves, cache recovery, recipe validation, search, workout journal recovery and API corrections. No production data was used.
- Apply the additive `tools.kitchen_extras.bought_weeks` schema change before deploying Tools, then release the app. Older values fall back to `bought_week`. No deployment was performed.
- Recipe drafts last for the current session. The [second review](REVIEW-2.md) added on-demand workout history and paged search results.

## Original findings

## P1 · Lost work, inaccurate saves and blocked sync

| ID | Evidence | Original symptom and how to check | Expected behavior | Source |
|---|---|---|---|---|
| 01 | Reproduced | Sign out with an account workout draft and an unsent workout. Kitchen reported zero pending changes and the account journal disappeared. The warning only mentions kitchens. | Count both kinds of workout before wiping. Offer sync or cancellation and state exactly what will be lost. | [Profile](src/ui/kitchen/page.tsx), [journal](src/ui/train/journal.ts), [sign-out](src/kitchen-session.ts) |
| 02 | Reproduced | Buy 150 g of rice, apply a separate 25 g stock addition, then undo the purchase. Stock went from 175 g to zero. Undo writes the entire old balance. | Preserve the separate 25 g or flag a conflict. Test with two household members. | [Shopping actions](src/ui/shopping/view.ts), [stock reducer](src/sync/project.ts) |
| 03 | Reproduced | Put 401 characters in an ingredient note on a new recipe. Draft validation passed, but the action failed validation and no recipe appeared. The editor disables Save and Cancel while waiting for that ID. A local edit can also close with no change. | Validate line limits before creating ingredients, preserve the draft and make a failed save retryable. | [Editor](src/ui/recipes/recipe-page.tsx), [draft](src/ui/recipes/model.ts), [schema](../tools/products/kitchen/actions.ts), [projection](src/sync/project.ts) |
| 04 | Reproduced | Queue two completed workouts. Permanently refuse the first and tap Retry twice. Only the first ID was attempted. Later workouts cannot upload. | Keep the failed workout recoverable, identify it and let independent workouts sync. | [Upload loop](src/ui/train/journal.ts), [retry](src/ui/train/page.tsx) |
| 05 | Reproduced | Resolve two Bodyshop writes in reverse order with the older response carrying older data. The older snapshot replaced the newer one. This shows a stale screen and cache. Server loss was not observed. | Reconcile overlapping writes with a fresh read or a server revision. Retain the selected day. | [Store](src/body/store.ts), [response](../tools/products/bodyshop/app.ts) |
| 06 | Reproduced | Enter 106.5, 107.1, then 106.5 kg one minute apart. The service retained two readings. The last request returned the first ID, while the app reports “Saved 106.5 kg” and the latest reading remains 107.1. | Distinguish an intentional repeat from a retried request. Say when a duplicate was skipped and offer correction. | [Service](../tools/products/bodyshop/service.ts), [action](../tools/products/bodyshop/service.ts), [save](src/ui/body/weight.tsx) |

## P2 · Everyday correctness and recovery

| ID | Evidence | Original symptom and how to check | Expected behavior | Source |
|---|---|---|---|---|
| 07 | Reproduced | Mark weekly tea bought this week, then next week. This week becomes unchecked because each item stores one bought week. | Retain independent checkmarks for navigable weeks. | [Week state](src/sync/project.ts), [shopping](src/ui/shopping/view.ts), [storage](../tools/products/kitchen/repository.ts) |
| 08 | Reproduced | With rice already required by a meal and missing from stock, Add still suggests Rice. Adding it creates an extra alongside the planned line. | Exclude planned purchases from quick picks or ask whether to add more. | [Suggestions](src/ui/shopping/view.ts), [Add](src/ui/shopping/sheet.tsx) |
| 09 | Reproduced | Select “Ready to cook” with no rice in stock. A recipe missing rice still appears. The filter sorts by shortage and only removes recipes with zero ingredients. | Show fully stocked recipes or rename the option to “Fewest missing ingredients”. | [Filter](src/ui/recipes/model.ts), [label](src/ui/recipes/page.tsx) |
| 10 | Reproduced | Plan breakfast and dinner, leave both uncooked. The “Tonight” card selects breakfast. After cooking all meals it says nothing was planned. | Use “Next meal” with the correct meal name and distinguish completed from empty plans. | [Selection](src/ui/today/model.ts), [card](src/ui/today/page.tsx) |
| 11 | Reproduced | Give Insights 180 daily weights, then restrict the input to the 90 days sent by the API. The previous 90-day mean changes from 80 kg to unavailable even with full history. | Supply enough prior data or calculate the comparison on the server. Avoid blaming sparse logging. | [History limit](../tools/products/bodyshop/app.ts), [comparison](src/body/insights.ts) |
| 12 | Reproduced | Seven complete days of steps produce “7 of 7” in the overview but six filled cells and today unfinished in the calendar. Calories use the same offset. | Align the date windows or label both ranges explicitly. | [Windows](src/body/insights.ts), [calendar](src/ui/body/insights.tsx) |
| 13 | Code | Select 90 days in Insights. Device health charts get 30 days. Weekday comparisons use 90 days but the explanatory text says 30. | Give each section a visible, accurate date range. | [Range mapping](src/ui/body/insights.tsx), [patterns](src/ui/body/insights.tsx) |
| 14 | Code | Select yesterday in Day, then log from Foods or global Search. The sheet inherits the selected day but shows the food origin and meal without the date. | Display the destination date and let the user change it before submitting. | [Log sheet](src/ui/body/log-sheet.tsx), [Foods](src/ui/body/foods.tsx), [Search](src/ui/search/page.tsx) |
| 15 | Risk | Leave Weight open over the configured diary day boundary with no refresh. It submits the snapshot’s cached “today”. A foreground refresh also defaults to the previously viewed day. | Advance a view following today at rollover, preserve deliberate historical views and recheck the date at save. | [Weight](src/ui/body/weight.tsx), [refresh](src/body/store.ts), [app state](src/state.tsx) |
| 16 | Code | Load cached Weight, Foods or Insights and fail a refresh. The shared screen still renders the cache. Only Day explicitly explains stale or saved-but-unrefreshed data. | Keep the cache visible with a consistent freshness warning and Retry. | [Body screen](src/ui/body/screen.tsx), [Day warning](src/ui/body/today.tsx) |
| 17 | Reproduced | Supply malformed cached Bodyshop JSON and call load. A SyntaxError left status unknown with zero requests to the server. Another refresh trigger may later recover. | Isolate invalid cached data, fetch a fresh copy and provide a failure state if offline. | [Cache](src/body/store.ts), [startup](src/state.tsx) |
| 18 | Code | Save multiple manual weights in one day. Their time field is null even though loggedAt exists. The detail sheet only offers Remove. Historical mistakes cannot be re-entered for the original day from Weight. | Show a localized time and offer date-preserving correction for manual readings. Explain imported readings separately. | [History and removal](src/ui/body/weight.tsx), [stored time](../tools/products/bodyshop/service.ts) |
| 19 | Code | In a recipe, type an amount or note but leave its ingredient name blank. Both validation and line resolution skip the row, so saving discards the partial line. | Ignore only entirely empty rows. Point to the missing ingredient name. | [Validation](src/ui/recipes/model.ts), [resolution](src/ui/lines.tsx) |
| 20 | Code | Edit recipe instructions or ingredient quantities and go Back. The editor exits without saving a draft or checking for unsaved changes. | Preserve edits or confirm discard on every exit path. | [Recipe editor](src/ui/recipes/recipe-page.tsx) |
| 21 | Code | In Train, log several sets and spot a typo in the first. Only the last set can be undone. Finished history can only expand or collapse. | Allow a selected set to be corrected without losing later sets and support corrections after finishing. | [Session](src/ui/train/session.tsx), [history](src/ui/train/history.tsx) |
| 22 | Risk | In New Food, tap Save twice on a slow connection. There is no pending guard and this form bypasses the retry identity used in the log sheet. Duplicate records depend on the service. | Send once, show progress and reuse the request ID for an unchanged retry. | [Food form](src/ui/body/foods.tsx), [retry sender](src/body/store.ts) |
| 23 | Code | Fail a product search while signed in. Catalog errors become an empty result, indistinguishable from no matches. While waiting, the section returns nothing. | Show searching, no results and unavailable states separately. Keep local results available. | [Catalog](src/ui/ingredients/catalog-products.tsx) |
| 24 | Code | Fail camera capture. The shutter silently returns to the same state. A recognition failure is treated like a label containing no readable values. | Explain the failure and offer retake or manual entry. Disable repeat capture while the camera is busy. | [Scanner](src/ui/scan/scanner.tsx) |

## P3 · Discoverability, accessibility and consistency

| ID | Evidence | Original symptom and how to check | Expected behavior | Source |
|---|---|---|---|---|
| 25 | Reproduced | Search 45 matching items. Only 40 return, with no truncation notice. Foods also filters Kitchen hits after applying that cap. | Filter before limiting and offer more results or a visible count. | [Search](src/ui/search/model.ts), [Foods](src/ui/body/foods.tsx) |
| 26 | Code | Search Foods for an unmatched term. With no catalog matches, the list can be blank because the empty-library message only appears for an empty query. | Show “No matches” with clear search and add-food actions. | [Foods](src/ui/body/foods.tsx) |
| 27 | Code | Open a signed-in Train history with workouts only older than 90 days. The account snapshot excludes them and the empty state says “No workouts yet”. | Explain the time limit and provide access to older workouts. | [Snapshot](../tools/products/bodyshop/app.ts), [history](src/ui/train/history.tsx), [copy](src/ui/train/text.ts) |
| 28 | Code | Enter a decimal load in German. Set summaries and suggested loads use raw JavaScript number strings, unlike weight logging. | Format decimal values consistently in German and English. | [Summary](src/ui/train/history.tsx), [form](src/ui/train/session.tsx) |
| 29 | Code | Eat one of several leftover servings. Undo is only offered when the final serving disappears. | Support reversing a partial serving change without overwriting subsequent household edits. | [Leftovers](src/ui/home/leftover-row.tsx) |
| 30 | Code | Shared Press defaults to 48 pt, but later styles override it with 44 pt on Weight ranges and Train tabs. | Maintain the documented 48 pt minimum and check actual hit areas at large text sizes. | [Press](src/ui/kit.tsx), [Weight](src/ui/body/weight.tsx), [Train](src/ui/train/page.tsx), [design](../../docs/tools-platform/pantrino-design.md) |
| 31 | Risk | With a screen reader, each 90-day coverage row exposes all 90 dates and statuses as one accessibility label. | Announce a concise summary and allow individual day navigation. Verify with VoiceOver and TalkBack. | [Calendar](src/ui/body/insights.tsx) |
| 32 | Code | When Train cannot parse a saved journal, Retry reads the same data again. The error does not distinguish an invalid draft from an unavailable device store. | Preserve the original journal, recover readable workouts and offer a distinct recovery path. | [Parser](src/ui/train/model.ts), [error handling](src/ui/train/page.tsx) |

## Verification still needed

- **Native builds.** The scanner now loads recognition on demand. Check recognition in a fresh native build with RNMLKitTextRecognition installed. Exercise camera permissions, barcode lookup, label reading and Reminders on actual devices.
- **Sync and health.** Repeat 01–06 against a disposable nonproduction account on two devices. Check Apple Health and Health Connect permission revocation, deletion, reconnect, midnight rollover and time-zone changes.
- **Interaction.** Check compact Android and iPhone layouts, tablets, German text, dark mode, keyboard navigation, large text, screen readers and long lists. Measure scrolling with a populated local journal before making performance claims.
- **Scope.** This is a source review and targeted local reproduction pass. It cannot establish production frequency, account-specific failures or exhaustive defect coverage. Local-only storage, separate kitchens and online-only diary writes are documented product choices and were not counted as bugs.
